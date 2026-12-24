import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ProjectMemoryFeedbackSummary } from "./projectMemoryRecall";
import { ProjectMemoryJournalCache } from "./projectMemoryJournalCache";
import {
  appendDurableProjectMemoryFile,
  fsyncExistingProjectMemoryFile,
} from "./projectMemoryDurability";

/**
 * Agent-submitted positive feedback (`applied`/`confirmed` on /api/project-memory/feedback) is refused, permanently:
 * the caller is the agent whose work would be graded, and this ledger sits in the project folder it can write.
 * Existing positive rows remain readable and syncable for audit only.
 *
 * Positive promotion (feedback v2, 2026-11-22) comes from task outcome receipts instead — the host's own delivery
 * receipt plus a person's attestation on this Mac (src/projectMemoryTaskOutcome.ts). Only version-bound corrections
 * from this ledger withdraw claims.
 */
export const PROJECT_MEMORY_AGENT_POSITIVE_FEEDBACK_ACCEPTED = false;

/** A correction withdraws a claim; it never promotes the agent's own assessment. */
export function isProjectMemoryCorrection(kind:unknown):kind is 'corrected'|'contradicted'{return kind==='corrected'||kind==='contradicted';}

export type ProjectMemoryFeedbackKind = "applied" | "confirmed" | "corrected" | "contradicted";

export interface ProjectMemoryFeedbackEvent {
  id: string;
  /**
   * Identity of the original immutable event before any lineage copy. Copies
   * retain this value so A -> B -> C and a later direct A -> C forward derive
   * the same target ID. Legacy events omit it and use their own ID as origin.
   */
  originEventId?: string | null;
  memoryId: string;
  /** Stable logical entry identity. */
  entryKey: string;
  /**
   * Exact durable body version this evidence evaluated. Legacy v1 events have
   * no value and remain audit history only; Recall never applies them to a
   * current body implicitly.
   */
  contentVersionHash?: string | null;
  kind: ProjectMemoryFeedbackKind;
  recordedAt: string;
  evidence?: string | null;
  deviceId?: string | null;
}

const FEEDBACK_REL = ".agent-memory/feedback/events.jsonl";
const KINDS = new Set<ProjectMemoryFeedbackKind>(["applied", "confirmed", "corrected", "contradicted"]);
const ENTRY_KEY_PATTERN = /^[0-9a-f]{24}$/;
const CONTENT_VERSION_PATTERN = /^[0-9a-f]{32}$/;

/** Version-scoped applicability key used by Recall and by remote storage. */
export function projectMemoryFeedbackScopeKey(entryKey: string, contentVersionHash: string): string {
  if (!ENTRY_KEY_PATTERN.test(entryKey) || !CONTENT_VERSION_PATTERN.test(contentVersionHash)) {
    throw new Error("유효한 기억 항목·본문 버전 키가 필요합니다.");
  }
  return `${entryKey}:${contentVersionHash}`;
}

/**
 * Old remote rows contain only a 24-hex entry ID. New rows encode the body
 * version in the existing text column so upgrades remain append-only and do
 * not require rewriting historical evidence.
 */
export function parseProjectMemoryFeedbackStorageKey(value: unknown): {
  entryKey: string;
  contentVersionHash: string | null;
} | null {
  if (typeof value !== "string") return null;
  if (ENTRY_KEY_PATTERN.test(value)) return { entryKey: value, contentVersionHash: null };
  const match = value.match(/^([0-9a-f]{24}):([0-9a-f]{32})$/);
  return match ? { entryKey: match[1]!, contentVersionHash: match[2]! } : null;
}

export function projectMemoryFeedbackStorageKey(event: Pick<ProjectMemoryFeedbackEvent, "entryKey" | "contentVersionHash">): string {
  return event.contentVersionHash
    ? projectMemoryFeedbackScopeKey(event.entryKey, event.contentVersionHash)
    : event.entryKey;
}

/** Must stay byte-for-byte equivalent to the Supabase lineage-ID helper. */
export function projectMemoryFeedbackLineageId(targetMemoryId: string, originEventId: string): string {
  if (!targetMemoryId.trim() || !originEventId) {
    throw new Error("피드백 계보 대상과 원본 이벤트 ID가 필요합니다.");
  }
  return createHash("sha256")
    .update(`${targetMemoryId}\n${originEventId}`, "utf8")
    .digest("hex")
    .slice(0, 32);
}

function cleanEvidence(value?: string | null): string | null {
  const text = value?.replace(/\s+/g, " ").trim() ?? "";
  return text ? text.slice(0, 500) : null;
}

function validEvent(value: unknown): value is ProjectMemoryFeedbackEvent {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<ProjectMemoryFeedbackEvent>;
  return typeof item.id === "string" && item.id.length > 0
    && (item.originEventId == null
      || (typeof item.originEventId === "string"
        && item.originEventId.length > 0
        && Buffer.byteLength(item.originEventId, "utf8") <= 512))
    && typeof item.memoryId === "string" && item.memoryId.length > 0
    && typeof item.entryKey === "string" && ENTRY_KEY_PATTERN.test(item.entryKey)
    && (item.contentVersionHash == null
      || (typeof item.contentVersionHash === "string" && CONTENT_VERSION_PATTERN.test(item.contentVersionHash)))
    && typeof item.kind === "string" && KINDS.has(item.kind as ProjectMemoryFeedbackKind)
    && typeof item.recordedAt === "string" && !Number.isNaN(Date.parse(item.recordedAt));
}

export function feedbackFile(root: string): string {
  return safeFeedbackPath(root, FEEDBACK_REL);
}

interface ProjectMemoryFeedbackSnapshot {
  stamp: string;
  events: ProjectMemoryFeedbackEvent[];
  ids: Set<string>;
  estimatedBytes: number;
  complete: boolean;
}

const projectMemoryFeedbackCache = new ProjectMemoryJournalCache<ProjectMemoryFeedbackSnapshot>();

function feedbackEventBytes(event: ProjectMemoryFeedbackEvent): number {
  // Charge UTF-16 strings, the object and its ID-set entry; no history limit.
  return 384 + 2 * Object.values(event).reduce((bytes, value) => bytes + (typeof value === 'string' ? value.length : 0), 0);
}

function cacheFeedbackSnapshot(root: string, snapshot: ProjectMemoryFeedbackSnapshot): void {
  projectMemoryFeedbackCache.set(root, snapshot, snapshot.estimatedBytes + 256 + 2 * (root.length + snapshot.stamp.length));
}

export function projectMemoryFeedbackCacheUsage() {
  return { roots: projectMemoryFeedbackCache.size, estimatedBytes: projectMemoryFeedbackCache.estimatedBytes,
    maxBytes: projectMemoryFeedbackCache.maxBytes, maxRoots: projectMemoryFeedbackCache.maxRoots };
}

/** Feedback is repository-adjacent input consumed by Recall and uploaded under
 * the current lineage. Never let a committed symlink make it read or append a
 * different project's ledger. */
function safeFeedbackPath(root: string, relativePath: string): string {
  const requestedRoot = resolve(root);
  if (lstatSync(requestedRoot).isSymbolicLink()) {
    throw new Error(`프로젝트 기억 피드백 루트에는 심볼릭 링크를 사용할 수 없습니다: ${requestedRoot}`);
  }
  const canonicalRoot = realpathSync(requestedRoot);
  const candidate = resolve(canonicalRoot, relativePath);
  const rel = relative(canonicalRoot, candidate);
  if (!rel || rel === ".") return candidate;
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) {
    throw new Error(`프로젝트 밖 피드백 경로는 사용할 수 없습니다: ${relativePath}`);
  }
  let current = canonicalRoot;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) {
        throw new Error(`프로젝트 기억 피드백 경로에 심볼릭 링크가 있습니다: ${current}`);
      }
    } catch (error: any) {
      if (error?.code === "ENOENT") continue;
      throw error;
    }
  }
  return candidate;
}

function canonicalFeedbackRoot(root: string): string {
  const requestedRoot = resolve(root);
  if (lstatSync(requestedRoot).isSymbolicLink()) {
    throw new Error(`프로젝트 기억 피드백 루트에는 심볼릭 링크를 사용할 수 없습니다: ${requestedRoot}`);
  }
  return realpathSync(requestedRoot);
}

function feedbackStamp(root: string): string {
  const path = feedbackFile(root);
  if (!existsSync(path)) return "missing";
  const stats = statSync(path);
  return `${stats.size}:${stats.mtimeMs}`;
}

function appendFeedbackLines(path: string, lines: string): void {
  let recoveryBoundary = "";
  if (existsSync(path)) {
    const size = statSync(path).size;
    if (size > 0) {
      const descriptor = openSync(path, "r");
      try {
        const last = Buffer.allocUnsafe(1);
        if (readSync(descriptor, last, 0, 1, size - 1) !== 1 || last[0] !== 0x0a) {
          recoveryBoundary = "\n";
        }
      } finally {
        closeSync(descriptor);
      }
    }
  }
  appendDurableProjectMemoryFile(path, `${recoveryBoundary}${lines}`);
}

/** Pure parser shared by bounded curated readers; malformed lines never hide earlier evidence. */
function parseFeedback(text: string, rejectInvalid = false) {
  const events: ProjectMemoryFeedbackEvent[] = [];
  const seen = new Set<string>();
  let complete = true;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const event: unknown = JSON.parse(line);
      if (!validEvent(event)) throw new SyntaxError("Invalid feedback event");
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      events.push(event);
    } catch {
      if (rejectInvalid) throw new SyntaxError("Invalid feedback event");
      // Keep valid evidence while marking the ledger unsafe for unverified recall.
      complete = false;
    }
  }
  events.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id));
  return { events, complete };
}

export function parseProjectMemoryFeedbackText(text: string, options: {rejectInvalid?: boolean} = {}): ProjectMemoryFeedbackEvent[] {
  return parseFeedback(text, options.rejectInvalid).events;
}

function feedbackSnapshot(root: string): ProjectMemoryFeedbackSnapshot {
  const canonicalRoot = canonicalFeedbackRoot(root);
  const stamp = feedbackStamp(canonicalRoot);
  const cached = projectMemoryFeedbackCache.get(canonicalRoot);
  if (cached?.stamp === stamp) return cached;
  projectMemoryFeedbackCache.delete(canonicalRoot);
  const path = feedbackFile(canonicalRoot);
  const { events, complete } = parseFeedback(existsSync(path) ? readFileSync(path, "utf8") : "");
  const snapshot = { stamp, events, complete, ids: new Set(events.map(event => event.id)),
    estimatedBytes: events.reduce((bytes, event) => bytes + feedbackEventBytes(event), 0) };
  cacheFeedbackSnapshot(canonicalRoot, snapshot);
  return snapshot;
}

export function resetProjectMemoryFeedbackCache(root?: string): void {
  if (!root) projectMemoryFeedbackCache.clear();
  else {
    try { projectMemoryFeedbackCache.delete(realpathSync(root)); } catch {}
  }
}

export function readProjectMemoryFeedback(root: string): ProjectMemoryFeedbackEvent[] {
  return feedbackSnapshot(root).events.map(event => ({ ...event }));
}

/** A corrupt or unreadable ledger cannot certify a current rule for reuse. */
export function readProjectMemoryFeedbackForRecall(root: string) {
  let events: ProjectMemoryFeedbackEvent[] = [];
  let complete = false;
  try {
    const snapshot = feedbackSnapshot(root);
    events = snapshot.events.map(event => ({ ...event }));
    complete = snapshot.complete;
  } catch {
    // Report uncertainty without echoing filesystem paths or raw ledger data.
  }
  return {
    events,
    correctionSearch: {
      complete,
      ...(!complete ? { warning: '교정 기록을 모두 확인하지 못해 현재 기억 지침의 재사용을 보류했습니다. 기록을 복구한 뒤 다시 검색하세요.' } : {}),
    },
  };
}

export interface ProjectMemoryFeedbackInput {
  memoryId: string;
  entryKey: string;
  contentVersionHash?: string | null;
  kind: ProjectMemoryFeedbackKind;
  evidence?: string | null;
  deviceId?: string | null;
  originEventId?: string | null;
  id?: string;
  recordedAt?: string;
}

/** Validate independently of storage so malformed remote rows and I/O failures stay distinct. */
export function buildProjectMemoryFeedbackEvent(input: ProjectMemoryFeedbackInput): ProjectMemoryFeedbackEvent {
  if (!input.memoryId.trim()) throw new Error("memoryId가 필요합니다.");
  if (!ENTRY_KEY_PATTERN.test(input.entryKey)) throw new Error("유효한 기억 항목 키가 필요합니다.");
  if (input.contentVersionHash != null && !CONTENT_VERSION_PATTERN.test(input.contentVersionHash)) {
    throw new Error("유효한 기억 본문 버전 키가 필요합니다.");
  }
  if (input.originEventId != null
    && (!input.originEventId || Buffer.byteLength(input.originEventId, "utf8") > 512)) {
    throw new Error("유효한 피드백 원본 이벤트 ID가 필요합니다.");
  }
  if (!KINDS.has(input.kind)) throw new Error("알 수 없는 기억 피드백 종류입니다.");
  if (input.id != null && (typeof input.id !== 'string' || !input.id || Buffer.byteLength(input.id, 'utf8') > 512)) {
    throw new Error("유효한 피드백 이벤트 ID가 필요합니다.");
  }
  const recordedAt = input.recordedAt ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(recordedAt))) throw new Error("유효한 피드백 시각이 필요합니다.");
  const evidence = cleanEvidence(input.evidence);
  const id = input.id ?? createHash("sha256").update([
    input.memoryId, input.entryKey, input.contentVersionHash ?? "legacy", input.kind, evidence ?? "", input.deviceId ?? "", recordedAt,
    randomUUID(),
  ].join("\n")).digest("hex").slice(0, 32);
  return {
    id,
    originEventId: input.originEventId ?? id,
    memoryId: input.memoryId,
    entryKey: input.entryKey,
    contentVersionHash: input.contentVersionHash ?? null,
    kind: input.kind,
    recordedAt,
    evidence,
    deviceId: input.deviceId ?? null,
  };
}

export function appendProjectMemoryFeedback(root: string, input: ProjectMemoryFeedbackInput): {
  event: ProjectMemoryFeedbackEvent; appended: boolean; path: string;
} {
  const event = buildProjectMemoryFeedbackEvent(input);
  const result = appendFeedbackEvents(root, [event]);
  return { event: { ...event }, appended: result.appended === 1, path: result.path };
}

/** One verified snapshot, append and fsync per catch-up page, including duplicate retries. */
export function appendProjectMemoryFeedbackBatch(root: string, inputs: readonly ProjectMemoryFeedbackInput[]) {
  return appendFeedbackEvents(root, inputs.map(buildProjectMemoryFeedbackEvent));
}

function appendFeedbackEvents(root: string, events: readonly ProjectMemoryFeedbackEvent[]): {
  appended: number; duplicate: number; path: string;
} {
  const canonicalRoot = canonicalFeedbackRoot(root);
  const path = feedbackFile(canonicalRoot);
  if (!events.length) return { appended: 0, duplicate: 0, path };
  const snapshot = feedbackSnapshot(canonicalRoot);
  const pending: ProjectMemoryFeedbackEvent[] = [];
  const seen = new Set<string>();
  for (const event of events) {
    if (snapshot.ids.has(event.id) || seen.has(event.id)) continue;
    seen.add(event.id);
    pending.push(event);
  }
  if (!pending.length) {
    fsyncExistingProjectMemoryFile(path);
    return { appended: 0, duplicate: events.length, path };
  }
  mkdirSync(dirname(path), { recursive: true });
  // Re-check after mkdir to narrow the window in which a repository-controlled
  // path could be swapped before the append.
  const checkedPath = feedbackFile(canonicalRoot);
  const ignore = safeFeedbackPath(canonicalRoot, ".agent-memory/feedback/.gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n!.gitignore\n", "utf8");
  try {
    appendFeedbackLines(checkedPath, pending.map(event => JSON.stringify(event)).join('\n') + '\n');
  } catch (error) {
    projectMemoryFeedbackCache.delete(canonicalRoot);
    throw error;
  }
  for (const event of pending) {
    snapshot.ids.add(event.id);
    snapshot.events.push(event);
    snapshot.estimatedBytes += feedbackEventBytes(event);
  }
  snapshot.events.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id));
  snapshot.stamp = feedbackStamp(canonicalRoot);
  cacheFeedbackSnapshot(canonicalRoot, snapshot);
  return { appended: pending.length, duplicate: events.length - pending.length, path: checkedPath };
}

/**
 * Preserves device-local feedback when a repository claim or lineage merge
 * adopts a different canonical memory ID. The deterministic ID is identical to
 * the database merge migration, so an offline device and Supabase can replay
 * the same evidence without double counting it.
 */
export function copyProjectMemoryFeedbackLineage(
  root: string,
  sourceMemoryId: string | null | undefined,
  targetMemoryId: string,
): { copied: number; duplicate: number } {
  if (!sourceMemoryId || sourceMemoryId === targetMemoryId) return { copied: 0, duplicate: 0 };
  if (!targetMemoryId.trim()) throw new Error("target memoryId가 필요합니다.");
  const canonicalRoot = canonicalFeedbackRoot(root);
  const snapshot = feedbackSnapshot(canonicalRoot);
  const candidates = snapshot.events
    .filter(event => event.memoryId === sourceMemoryId)
    .map(event => ({
      ...event,
      id: projectMemoryFeedbackLineageId(targetMemoryId, event.originEventId ?? event.id),
      originEventId: event.originEventId ?? event.id,
      memoryId: targetMemoryId,
    }));
  const pending = candidates.filter(event => !snapshot.ids.has(event.id));
  const duplicate = candidates.length - pending.length;
  if (!pending.length) {
    if (candidates.length) fsyncExistingProjectMemoryFile(feedbackFile(canonicalRoot));
    return { copied: 0, duplicate };
  }

  const path = feedbackFile(canonicalRoot);
  mkdirSync(dirname(path), { recursive: true });
  const checkedPath = feedbackFile(canonicalRoot);
  const ignore = safeFeedbackPath(canonicalRoot, ".agent-memory/feedback/.gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n!.gitignore\n", "utf8");
  try {
    appendFeedbackLines(checkedPath, pending.map(event => JSON.stringify(event)).join("\n") + "\n");
  } catch (error) {
    projectMemoryFeedbackCache.delete(canonicalRoot);
    throw error;
  }
  for (const event of pending) {
    snapshot.ids.add(event.id);
    snapshot.events.push(event);
    snapshot.estimatedBytes += feedbackEventBytes(event);
  }
  snapshot.events.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id));
  snapshot.stamp = feedbackStamp(canonicalRoot);
  cacheFeedbackSnapshot(canonicalRoot, snapshot);
  return { copied: pending.length, duplicate };
}

export function summarizeProjectMemoryFeedback(
  events: ProjectMemoryFeedbackEvent[],
): Record<string, ProjectMemoryFeedbackSummary> {
  const result: Record<string, ProjectMemoryFeedbackSummary> = {};
  const seen = new Set<string>();
  for (const event of events) {
    if (!validEvent(event)) continue;
    // A database upgraded after an older merge may temporarily retain both an
    // old derived row and its provenance-aware replacement. Origin identity
    // prevents that migration history from counting as two user outcomes.
    const evidenceIdentity = `${event.memoryId}\n${event.originEventId ?? event.id}`;
    if (seen.has(evidenceIdentity)) continue;
    seen.add(evidenceIdentity);
    const scope = projectMemoryFeedbackStorageKey(event);
    const summary = result[scope] ?? { applied: 0, confirmed: 0, corrected: 0, contradicted: 0 };
    summary[event.kind] += 1;
    result[scope] = summary;
  }
  return result;
}

export function projectMemoryPromotionState(summary: ProjectMemoryFeedbackSummary):
  | "candidate" | "active" | "contested" | "superseded" {
  if (summary.contradicted > 0 && summary.corrected > 0) return "superseded";
  if (summary.contradicted > 0 || summary.corrected > summary.confirmed) return "contested";
  if (summary.confirmed >= 2 && summary.applied >= 2) return "active";
  return "candidate";
}
