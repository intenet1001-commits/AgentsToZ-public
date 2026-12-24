/**
 * Which uncommitted changes in a team's base checkout AgentsToZ itself wrote, so 팀 작전 does not refuse a leader for
 * files the app keeps rewriting (CLAUDE.md blocks, generated skills, hook rows, the tester runner). A change counts as
 * the app's only when this module can prove it from the bytes; everything else still refuses (fail closed).
 *
 * Pure: no git, no file system. The host reads HEAD and the working copy and passes the bytes in.
 * The exemption table is mirrored in docs/claude/mcp-ops.md (팀 작전 — 앱이 쓴 변경).
 */
import {AGENTSTOZ_OUTPUT_STYLE_START, cutManagedBlock, withSharedOutputStyle} from './agentOutputStyle';
import {ACTIVITY_HOOK_COMMAND_MARKER} from './projectMemoryActivityHook';
import {isAgentsToZRecoveryHookCommand, RECOVERY_HOOK_MARKER} from './projectMemoryRecoveryHook';

/**
 * Files project memory writes whole (ensureAdapters, through generatedProjectAdapterFiles in project-memory-server.ts).
 * A test keeps this list and that map's keys in step. Exempt only when the bytes equal what this build writes now.
 */
export const FULL_FILE_PATHS = ['.agents/skills/project-memory/SKILL.md', '.claude/skills/project-memory/SKILL.md',
  '.agents/skills/remember-session/SKILL.md', '.claude/skills/remember-session/SKILL.md', '.agents/rules/agentstoz-output-style.md',
  '.agents/skills/agentstoz-mentions/SKILL.md', '.claude/skills/agentstoz-mentions/SKILL.md',
  '.agent-memory/activity-hook.sh', '.agent-memory/activity-hook.ps1', '.agent-memory/recovery-hook.py'] as const;
/** The tester runner, written whole by the bundled runner's `setup apply`. Exempt only against the app bundle's copy. */
export const APP_RUNNER_PATH = 'scripts/agentstoz-maintainer.py';
/** Tester metadata: the runner rewrites these keys on every refresh; any other key is the project's. */
export const TESTER_METADATA_PATH = '.agentstoz/tester-agent.json';
export const TESTER_MANAGED_KEYS = ['templateVersion', 'instructionVersion', 'minimumRunnerVersion', 'managedRunnerHash', 'scenarioPack', 'personaPack'] as const;
/** Files that mix a person's text with AgentsToZ marker blocks. */
export const MARKER_FILES = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '.agentstoz/MAINTAINER.md', '.agent/rules/agentstoz-test.md',
  '.agents/skills/agentstoz-test/SKILL.md', '.claude/skills/agentstoz-test/SKILL.md'] as const;
export const MARKER_FAMILIES = ['shared-output-style', 'project-memory', 'tester', 'mentions', 'common-memory'] as const;
/** Files whose shared-output-style block project memory moves to the top on every save (ensureSharedOutputStyle). */
const STYLE_MOVED_FILES: readonly string[] = ['CLAUDE.md', 'AGENTS.md'];
/** Hook settings the project-memory installers merge their own rows into. */
export const HOOK_JSON_FILES = {'.claude/settings.json': 'claude', '.codex/hooks.json': 'codex', '.agents/hooks.json': 'agy'} as const;

/** Size bounds; a larger file is never read whole and never exempt. The runner is ~300 KB. */
export const APP_GENERATED_TEXT_MAX_BYTES = 1_000_000;
export const APP_GENERATED_JSON_MAX_BYTES = 512_000;
export const APP_RUNNER_MAX_BYTES = 1_000_000;

export type AppGeneratedKind = 'full-file' | 'runner' | 'tester-metadata' | 'marker-file' | 'hook-json';
export type AppGeneratedReason = 'outside-marker-blocks' | 'marker-malformed' | 'differs-from-app-output' | 'app-output-unavailable'
  | 'not-a-plain-modification' | 'unreadable-or-too-large' | 'json-invalid' | 'other-keys-changed';
/** What this app build writes for the project now: whole files (project-relative path → bytes) and its hook commands. */
export interface AppGeneratedOutput {
  files: ReadonlyMap<string, Buffer>;
  activityHookCommands: Readonly<Partial<Record<'claude' | 'codex', string>>>;
}

/** One `git status --porcelain=v1 -z` record. `from` is a rename or copy's source. */
export interface PorcelainRecord { xy: string; path: string; from?: string }

/** Parses `git status --porcelain=v1 -z`: exact, unquoted paths (spaces, Korean), a rename's source in its own field. */
export function parsePorcelainZ(output: string): PorcelainRecord[] {
  const fields = output.split('\0'), records: PorcelainRecord[] = [];
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index]!;
    if (field.length < 4 || field[2] !== ' ') continue;
    const xy = field.slice(0, 2), record: PorcelainRecord = {xy, path: field.slice(3)};
    if (/[RC]/.test(xy)) record.from = fields[++index];
    records.push(record);
  }
  return records;
}

/** The kind of a project-relative path the app may write, or null when it is never the app's. Exact paths, no globs. */
export function appGeneratedKind(projectPath: string): AppGeneratedKind | null {
  if (projectPath === APP_RUNNER_PATH) return 'runner';
  if (projectPath === TESTER_METADATA_PATH) return 'tester-metadata';
  if ((MARKER_FILES as readonly string[]).includes(projectPath)) return 'marker-file';
  if (Object.hasOwn(HOOK_JSON_FILES, projectPath)) return 'hook-json';
  if ((FULL_FILE_PATHS as readonly string[]).includes(projectPath)) return 'full-file';
  return null;
}

export type AppGeneratedVerdict = {owned: true; kind: AppGeneratedKind} | {owned: false; kind: AppGeneratedKind; reason: AppGeneratedReason};

/**
 * Whether one change is the app's (null: not a path the app writes). `xy` is its porcelain status; only ' M'
 * (unstaged, index == HEAD) qualifies.
 * `head` and `working` are the bytes (null when unreadable, a symlink, or over the bound — the host decides that).
 * `expected` is required for full files and the runner and for the activity rows of hook JSON.
 */
export function classifyAppGeneratedChange(input: {projectPath: string; xy: string; head: Buffer | null; working: Buffer | null; expected: AppGeneratedOutput | null}): AppGeneratedVerdict | null {
  const kind = appGeneratedKind(input.projectPath);
  if (!kind) return null;
  const refuse = (reason: AppGeneratedReason): AppGeneratedVerdict => ({owned: false, kind, reason});
  if (input.xy !== ' M') return refuse('not-a-plain-modification');
  if (!input.head || !input.working || input.working.length > maxBytes(kind) || input.head.length > maxBytes(kind)) return refuse('unreadable-or-too-large');
  switch (kind) {
    case 'full-file':
    case 'runner': {
      // A dev sidecar supplies no runner: its 「expected」 copy would be this checkout's own file.
      const expected = input.expected?.files.get(input.projectPath);
      if (!expected) return refuse('app-output-unavailable');
      return expected.equals(input.working) ? {owned: true, kind} : refuse('differs-from-app-output');
    }
    case 'tester-metadata': {
      const head = parseObject(input.head), working = parseObject(input.working);
      if (!head || !working || head.schemaVersion !== 1 || working.schemaVersion !== 1) return refuse('json-invalid');
      for (const key of TESTER_MANAGED_KEYS) { delete head[key]; delete working[key]; }
      return sameJson(head, working) ? {owned: true, kind} : refuse('other-keys-changed');
    }
    case 'marker-file': {
      const head = utf8(input.head), working = utf8(input.working);
      if (head === null || working === null) return refuse('unreadable-or-too-large');
      if (!wellFormedMarkers(head) || !wellFormedMarkers(working)) return refuse('marker-malformed');
      const rest = withoutBlocks(working);
      if (withoutBlocks(head) === rest) return {owned: true, kind};
      return STYLE_MOVED_FILES.includes(input.projectPath) && isStyleBlockMove(head, working, rest)
        ? {owned: true, kind} : refuse('outside-marker-blocks');
    }
    case 'hook-json': {
      const agent = HOOK_JSON_FILES[input.projectPath as keyof typeof HOOK_JSON_FILES];
      const head = parseObject(input.head), working = parseObject(input.working);
      if (!head || !working) return refuse('json-invalid');
      const activity = agent === 'agy' ? undefined : input.expected?.activityHookCommands[agent];
      if (sameJson(withoutAppHooks(head, agent, 'head'), withoutAppHooks(working, agent, 'working', activity))) return {owned: true, kind};
      // Rows of an older generator still in the working copy: a memory save rewrites them. Anything else is a person's.
      return sameJson(withoutAppHooks(head, agent, 'head'), withoutAppHooks(working, agent, 'head')) ? refuse('differs-from-app-output') : refuse('other-keys-changed');
    }
  }
}

const maxBytes = (kind: AppGeneratedKind) => kind === 'runner' ? APP_RUNNER_MAX_BYTES : kind === 'tester-metadata' || kind === 'hook-json' ? APP_GENERATED_JSON_MAX_BYTES : APP_GENERATED_TEXT_MAX_BYTES;
const utf8 = (bytes: Buffer) => { try { return new TextDecoder('utf-8', {fatal: true}).decode(bytes); } catch { return null; } };
function parseObject(bytes: Buffer): Record<string, any> | null {
  const text = utf8(bytes);
  if (text === null) return null;
  try { const value = JSON.parse(text); return value && typeof value === 'object' && !Array.isArray(value) ? value : null; } catch { return null; }
}
/** Deep equality with object key order ignored (array order counts). */
function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => sameJson(value, b[index]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameJson((a as any)[key], (b as any)[key]));
  }
  return Object.is(a, b);
}

const marker = (family: string, edge: 'start' | 'end') => `<!-- AgentsToZ ${family}:${edge} -->`;
const count = (text: string, needle: string) => text.split(needle).length - 1;
/** Per family at most one start and one end, both or neither, start first. Anything else cannot be cut reliably. */
function wellFormedMarkers(text: string): boolean {
  return MARKER_FAMILIES.every(family => {
    const start = marker(family, 'start'), end = marker(family, 'end'), starts = count(text, start), ends = count(text, end);
    return starts === ends && starts <= 1 && (starts === 0 || text.indexOf(start) < text.indexOf(end));
  });
}
/**
 * The person's text: every AgentsToZ block cut out with the installers' own inverse (cutManagedBlock). That also takes
 * the newline after an end marker and blank lines beside a block, so edits there count as the app's.
 */
const withoutBlocks = (text: string) => MARKER_FAMILIES.reduce((rest, family) => cutManagedBlock(rest, marker(family, 'start'), marker(family, 'end')), text);

/**
 * Whether `working` is HEAD after a memory save moved HEAD's shared-output-style block to the top (below a frontmatter),
 * which leaves the old spot's separators behind. withSharedOutputStyle does more than move: it trims leading blank lines
 * and whitespace and the blank lines after a frontmatter, and adds a block where there was none. A person can make those
 * edits too, so they alone are never the app's: HEAD must hold the block away from the installer's spot and the working
 * copy must hold it exactly there (the same bytes before it). Then the person's text must be exactly what the move makes
 * of HEAD; block contents do not matter because every block is cut.
 */
function isStyleBlockMove(head: string, working: string, workingRest: string): boolean {
  const moved = withSharedOutputStyle(head), spot = moved.indexOf(AGENTSTOZ_OUTPUT_STYLE_START);
  if (spot < 0 || !head.includes(AGENTSTOZ_OUTPUT_STYLE_START)) return false;
  const atSpot = (text: string) => text.indexOf(AGENTSTOZ_OUTPUT_STYLE_START) === spot && text.startsWith(moved.slice(0, spot));
  return !atSpot(head) && atSpot(working) && withoutBlocks(moved) === workingRest;
}

/**
 * A hook file without the app's rows. HEAD may hold an older generator's rows, so there any command carrying the
 * marker goes (what the installers themselves replace). In the working copy only rows byte-identical to this build's
 * output go: a recovery command that isAgentsToZRecoveryHookCommand recognises, or the exact activity command, each
 * alone in the shape the installer writes. Arrays and objects emptied by the removal are dropped.
 */
function withoutAppHooks(doc: Record<string, any>, agent: 'claude' | 'codex' | 'agy', side: 'head' | 'working', activityCommand?: string): Record<string, any> {
  const copy = JSON.parse(JSON.stringify(doc)) as Record<string, any>;
  const mine = (handler: any, marker: string, exact: (command: string) => boolean, timeout: number) => {
    if (!handler || typeof handler !== 'object' || typeof handler.command !== 'string') return false;
    if (side === 'head') return handler.command.includes(marker);
    return exact(handler.command) && handler.type === 'command' && handler.timeout === timeout && Object.keys(handler).length === 3;
  };
  const prune = (owner: Record<string, any>, key: string, rows: unknown[]) => { if (rows.length) owner[key] = rows; else delete owner[key]; };
  if (agent === 'agy') {
    const recovery = copy['agentstoz-recovery'];
    if (!recovery || typeof recovery !== 'object' || Array.isArray(recovery)) return copy;
    for (const event of ['PreInvocation', 'Stop'] as const) {
      if (!Array.isArray(recovery[event])) continue;
      // The current installer writes its row only under Stop; a working-copy PreInvocation row is never this build's.
      const ours = (row: any) => event === 'Stop' || side === 'head' ? mine(row, RECOVERY_HOOK_MARKER, command => isAgentsToZRecoveryHookCommand(command, 'agy', 'stop'), 10) : false;
      prune(recovery, event, recovery[event].filter((row: any) => !ours(row)));
    }
    if (!Object.keys(recovery).length) delete copy['agentstoz-recovery'];
    return copy;
  }
  const hooks = copy.hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return copy;
  const events: Array<[string, string, (command: string) => boolean, number]> = [
    ['PreCompact', RECOVERY_HOOK_MARKER, command => isAgentsToZRecoveryHookCommand(command, agent, 'pre-compaction'), 10],
    ['Stop', RECOVERY_HOOK_MARKER, command => isAgentsToZRecoveryHookCommand(command, agent, 'periodic'), 10],
    ['UserPromptSubmit', ACTIVITY_HOOK_COMMAND_MARKER, command => activityCommand !== undefined && command === activityCommand, 5],
  ];
  for (const [event, marker, exact, timeout] of events) {
    if (!Array.isArray(hooks[event])) continue;
    const rows = hooks[event].flatMap((entry: any) => {
      if (!entry || typeof entry !== 'object' || !Array.isArray(entry.hooks)) return [entry];
      // The installer adds its row as an entry of its own ({hooks: [row]}); in HEAD it strips ours out of any entry.
      if (side === 'working') return Object.keys(entry).length === 1 && entry.hooks.length === 1 && mine(entry.hooks[0], marker, exact, timeout) ? [] : [entry];
      const kept = entry.hooks.filter((handler: any) => !mine(handler, marker, exact, timeout));
      return kept.length ? [{...entry, hooks: kept}] : [];
    });
    prune(hooks, event, rows);
  }
  if (!Object.keys(hooks).length) delete copy.hooks;
  return copy;
}

/** What a leader does about a generated change that still refuses, in the refusal message (short Korean). */
export function appGeneratedRemedy(verdict: Extract<AppGeneratedVerdict, {owned: false}>): string {
  if (verdict.reason === 'differs-from-app-output') return verdict.kind === 'runner' || verdict.kind === 'tester-metadata'
    ? '테스터 갱신으로 앱이 다시 씁니다(사람이 고쳤다면 사람에게 확인하세요)'
    : '세션 기억하기 한 번이면 앱이 다시 씁니다(사람이 고쳤다면 사람에게 확인하세요)';
  if (verdict.reason === 'app-output-unavailable') return verdict.kind === 'runner'
    ? '이 앱(개발 서버)은 러너를 앱 생성 파일로 보지 않습니다. 사람에게 확인하세요'
    : '이 앱이 쓰는 내용을 확인하지 못했습니다. 사람에게 확인하세요';
  if (verdict.reason === 'outside-marker-blocks') return '앱 블록 밖에 사람이 고친 부분이 있습니다. 사람에게 확인하세요';
  if (verdict.reason === 'not-a-plain-modification') return '스테이징·삭제·이름 변경은 앱이 쓴 변경으로 보지 않습니다. 사람에게 확인하세요';
  return '앱이 쓴 부분만 바뀌었는지 확인하지 못했습니다. 사람에게 확인하세요';
}
