import { createHash } from 'node:crypto';
import { lstatSync, readSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { withLocalRegularFile } from './localMetadataFile';
import { agyUserPrompt, readAgyRecoverySource, resolveAgyTranscript } from './preCompactionSources';
import { saveDigest, saveInteger, type MemorySaveSource } from './memorySaveContract';
import type { MemorySaveStore } from './memorySaveStore';
import type { AutomaticMemoryTarget } from './memorySaveAutomaticHost';
import type { MemoryInputSource } from './memorySaveInputMaterializer';
import type { AgyCompletionWitness } from './preCompactionBridge';
import type { ClaudeCompaction } from './contextCommandEvidence';

const MAX_RANGE = 32_000;
const MAX_COMPACTION_APPEND = 256 * 1024;
const TURN_ID = /^agy_(\d{1,16})_(\d{1,16})_([a-f0-9]{64})$/;
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

type Message = { role: 'user' | 'assistant'; content: string[] };
type Turn = { start: number; end: number; completedAt: number; messages: Message[] };

function lastCompletedTurn(bytes: Buffer, promptDigest?: string): Turn | null {
  let offset = 0;
  let start = -1;
  let end = -1;
  let finishedAt = -1;
  let messages: Message[] = [];
  while (offset < bytes.length) {
    const next = bytes.indexOf(10, offset) + 1;
    if (next === 0) return null;
    const line = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset, next));
    if (!line.trim()) { offset = next; continue; }
    const row = JSON.parse(line) as Record<string, unknown> | null;
    if (!row || Array.isArray(row) || typeof row !== 'object') return null;
    if (row.type === 'USER_INPUT' && row.source === 'USER_EXPLICIT') {
      const prompt = typeof row.content === 'string' ? agyUserPrompt(row.content) : '';
      // The compact export may truncate the appended workspace context. A closed user request
      // envelope still contains the whole submitted prompt and is checked against the Stop digest.
      const intact = !Array.isArray(row.truncated_fields) || typeof row.content === 'string'
        && /^\s*<USER_REQUEST>[\s\S]*?<\/USER_REQUEST>/.test(row.content);
      messages = [];
      start = intact && row.status === 'DONE' && prompt
        && !/^\/(?:compact|clear|new|resume|fork|rewind)(?:\s|$)/i.test(prompt)
        && (promptDigest === undefined || hash(prompt) === promptDigest) ? offset : -1;
      end = -1;
      finishedAt = -1;
      if (start >= 0) messages.push({ role: 'user', content: [prompt] });
    } else if (start >= 0 && row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL') {
      if (!Array.isArray(row.truncated_fields) && row.status === 'DONE' && typeof row.content === 'string' && row.content.trim()) {
        const at = typeof row.created_at === 'string' ? Date.parse(row.created_at) : NaN;
        if (!saveInteger(at) || at < finishedAt) return null;
        messages.push({ role: 'assistant', content: [row.content] });
        finishedAt = at;
        end = next;
      } else {
        end = -1;
      }
    }
    offset = next;
  }
  return start >= 0 && end === bytes.length && finishedAt >= 0 ? { start, end, completedAt: finishedAt, messages } : null;
}

const projection = (turn: Turn) => Buffer.from(JSON.stringify({ messages: turn.messages, omitted: { providerMetadata: true } }));
const bindingDigest = (path: string, cwd: string, bytes: Buffer) => saveDigest([dirname(path), cwd, hash(bytes)]);

function readRange(path: string, start: number, end: number): Buffer | null {
  return withLocalRegularFile<Buffer | null>(path, (fd, before) => {
    if (before.nlink !== 1 || end > before.size) return null;
    const bytes = Buffer.alloc(end - start);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, start + offset);
      if (!count) { bytes.fill(0); return null; }
      offset += count;
    }
    const current = lstatSync(path);
    if (current.dev !== before.dev || current.ino !== before.ino || current.ctimeMs !== before.ctimeMs
      || current.size !== before.size || realpathSync(dirname(path)) !== dirname(path)) {
      bytes.fill(0);
      return null;
    }
    return bytes;
  });
}

function agyCompactionReceipt(bytes: Buffer, previousStep: number, sentAt: number, now: number): ClaudeCompaction | null {
  const end = bytes.lastIndexOf(10);
  if (end < 0) return null;
  let step: number | undefined;
  try {
    for (const line of new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(0, end)).split('\n')) {
      const row = JSON.parse(line);
      const at = typeof row?.created_at === 'string' ? Date.parse(row.created_at) : NaN;
      // Antigravity timestamps its JSONL rows to whole seconds.
      if (!(at >= Math.floor(sentAt / 1000) * 1000 && at <= now && at - sentAt <= 5 * 60_000)
        || !saveInteger(row.step_index) || row.status !== 'DONE') return null;
      if (step === undefined) {
        if (row.step_index !== previousStep + 1 || row.type !== 'USER_INPUT' || row.source !== 'USER_EXPLICIT' || typeof row.content !== 'string'
          || agyUserPrompt(row.content) !== '/compact') return null;
      } else {
        if (row.source !== 'SYSTEM' || row.step_index !== step + 1) return null;
        if (row.type === 'CHECKPOINT') return {at: row.created_at, trigger: null, preTokens: null, postTokens: null};
        if (row.type !== 'SYSTEM_MESSAGE') return null;
      }
      step = row.step_index;
    }
  } catch { /* Incomplete or damaged provider history supplies no receipt. */ }
  return null;
}

/** The exact saved turn must still be the end of the same provider log at the write fence. */
export function savedAgyCompactionEvidence(source:MemorySaveSource,cwd:string,transcriptDirDigest:string,
  roots:readonly string[],now:()=>number=Date.now) {
  const turn = TURN_ID.exec(source.turnId);
  if (source.agent !== 'agy' || source.coverageKind !== 'complete-turn' || !turn) return null;
  const start = Number(turn[1]), end = Number(turn[2]);
  if (!saveInteger(start) || !saveInteger(end) || end <= start || end - start > MAX_RANGE) return null;
  const { path } = resolveAgyTranscript({sessionId: source.sessionId, roots, transcriptDirDigest});
  const before = lstatSync(path);
  if (before.size !== end || !before.isFile() || before.nlink !== 1) return null;
  const stamp = () => {
    const info = lstatSync(path);
    return info.isFile() && info.nlink === 1 && info.dev === before.dev && info.ino === before.ino ? info : null;
  };
  const savedStep = (): number | null => {
    const raw = readRange(path, start, end);
    if (!raw) return null;
    try {
      if (bindingDigest(path, cwd, raw) !== turn[3] || raw.at(-1) !== 10) return null;
      const row = JSON.parse(raw.toString('utf8', raw.lastIndexOf(10, raw.length - 2) + 1, raw.length - 1));
      return row?.type === 'PLANNER_RESPONSE' && row.source === 'MODEL' && row.status === 'DONE' && saveInteger(row.step_index)
        ? row.step_index : null;
    } finally { raw.fill(0); }
  };
  const stillCurrent = () => {
    try {
      const info = stamp();
      if (!info || info.size !== end || info.ctimeMs !== before.ctimeMs || info.mtimeMs !== before.mtimeMs) return false;
      return savedStep() !== null;
    } catch { return false; }
  };
  if (!stillCurrent()) return null;
  const readResult = (sentAt: number) => {
    try {
      const info = stamp();
      if (!info || info.size <= end || info.size - end > MAX_COMPACTION_APPEND) return null;
      const previousStep = savedStep();
      if (previousStep === null) return null;
      const bytes = readRange(path, end, info.size);
      if (!bytes) return null;
      try { return agyCompactionReceipt(bytes, previousStep, sentAt, now()); }
      finally { bytes.fill(0); }
    } catch { return null; }
  };
  return { stillCurrent, readResult };
}

export class AgyMemoryBridge {
  constructor(private readonly deps: {
    roots: () => readonly string[];
    desktopRoot?: string;
    saves: Pick<MemorySaveStore, 'observe'>;
    now?: () => number;
  }) {}

  async observe(target: AutomaticMemoryTarget, instanceId: string, sessionId: string, proof: AgyCompletionWitness,
    enabled: () => boolean, enabledAt: number, onObserved?: (source: MemorySaveSource) => void): Promise<boolean> {
    if (!enabled() || !await target.validate()) return false;
    const cwd = realpathSync(target.cwd);
    const options = { sessionId, cwd, hookWorkspace: cwd, roots: this.deps.roots(), transcriptDirDigest: proof.transcriptDirDigest };
    const { path, providerRoot } = resolveAgyTranscript(options);
    if (proof.completedRange && providerRoot !== realpathSync(this.deps.desktopRoot ?? join(homedir(), '.gemini', 'antigravity', 'brain')))
      return false;
    const fragment = readAgyRecoverySource(options);
    try {
      if (proof.completedRange && (proof.completedRange.startByte !== fragment.start || proof.completedRange.endByte !== fragment.end
        || fragment.sourceDigest !== proof.completedRange.digest)) return false;
      const turn = lastCompletedTurn(fragment.bytes, proof.promptDigest);
      if (!turn || turn.completedAt <= enabledAt || turn.completedAt > (this.deps.now ?? Date.now)()) return false;
      const start = fragment.start + turn.start, end = fragment.start + turn.end;
      const turnBytes = fragment.bytes.subarray(turn.start, turn.end);
      const bytes = projection(turn);
      try {
        if (!await target.validate() || !enabled()) return false;
        const source: MemorySaveSource = {
          agent: 'agy', instanceId, sessionId, memoryId: target.memoryId, policyEpoch: 1,
          turnId: `agy_${start}_${end}_${bindingDigest(path, cwd, turnBytes)}`,
          startByte: 0, endByte: bytes.length, sourceDigest: hash(bytes), completedAt: turn.completedAt, coverageKind: 'complete-turn',
        };
        this.deps.saves.observe(source);
        onObserved?.(source);
        return true;
      } finally { bytes.fill(0); }
    } finally { fragment.bytes.fill(0); }
  }

  compaction(source:MemorySaveSource,cwd:string,transcriptDirDigest:string){
    return savedAgyCompactionEvidence(source,cwd,transcriptDirDigest,this.deps.roots(),this.deps.now);
  }

  source(target: AutomaticMemoryTarget, instanceId: string, source: MemorySaveSource): MemoryInputSource {
    const ref = TURN_ID.exec(source.turnId);
    if (source.agent !== 'agy' || source.instanceId !== instanceId || source.memoryId !== target.memoryId || !ref)
      throw Error('Antigravity 기억 원본을 확인하지 못했습니다.');
    const start = Number(ref[1]), end = Number(ref[2]);
    if (!saveInteger(start) || !saveInteger(end) || end <= start || end - start > MAX_RANGE) throw Error('Antigravity 기억 범위가 올바르지 않습니다.');
    return {
      source, path: target.cwd, transcriptRoot: target.cwd,
      binding: { agent: 'agy', instanceId, sessionId: source.sessionId, cwd: target.cwd, memoryId: source.memoryId, policyEpoch: source.policyEpoch },
      readAgy: async () => {
        if (!await target.validate()) throw Error('Antigravity 기억 대상이 바뀌었습니다.');
        const cwd = realpathSync(target.cwd);
        const { path } = resolveAgyTranscript({ sessionId: source.sessionId, roots: this.deps.roots() });
        const raw = readRange(path, start, end);
        if (!raw) throw Error('Antigravity 기억 원본을 확인하지 못했습니다.');
        try {
          if (bindingDigest(path, cwd, raw) !== ref[3]) throw Error('Antigravity 기억 원본이 바뀌었습니다.');
          const turn = lastCompletedTurn(raw);
          if (!turn || turn.start !== 0 || turn.completedAt !== source.completedAt || !await target.validate())
            throw Error('Antigravity 기억 원본을 다시 확인하지 못했습니다.');
          return projection(turn);
        } finally { raw.fill(0); }
      },
    };
  }
}
