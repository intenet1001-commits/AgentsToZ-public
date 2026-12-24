/**
 * 「다른 에이전트 CLI」 (mission 11, 2026-12-01): a data-driven catalog of the agent CLIs a Workroom can run beyond its four
 * native AIs (Codex, Claude, Hermes, agy). Paseo's edge is provider breadth; this is the honest version of it.
 *
 * What a generic CLI gets in a Workroom — and what it does not:
 *   - It launches in the project folder in a PTY, like the native four. Its launch command and arguments come from this table.
 *   - A first request rides the launch only when the CLI has a proven interactive-with-prompt form (`promptArgs`). Without
 *     one the start refuses a first request instead of typing it into a screen nobody has looked at: open, read, then send.
 *   - Activity is the shared conservative model (aiTerminalActivity.ts): busy/idle from output quiet time, a question on
 *     screen from workroomScreenInputBlock. A `live` row's markers add to it through the sampler's classifier (a sign-in
 *     screen is a question, its spinner holds off the quiet-time idle). Never `exact` from a transcript.
 *   - No effort control. None of these CLIs has a session-only effort path we proved, so the label says 「에포트 자동 없음」
 *     and the host passes no effort or model flag. Neither does it get accounts, 「다시 시작」 resume, voice, history or OPS.
 *   - Local only: started from this Mac's panel, the local MCP or a team member on this Mac. A phone or another community
 *     device never starts one and never sees one in a session list or the phone's 「에이전트」 (mobileAgentsHost.ts) — their
 *     strict normalizers reject an unknown agent and would drop the whole list (aiTerminalProtocol.ts).
 *   - A first request is joined to its option (`--prompt-interactive=<prompt>`) so it can never be read as the CLI's own
 *     flag; a bare positional prompt that starts with `-` is refused (genericAgentCliPromptError).
 *   - Nothing here writes a CLI's global configuration. Its own login, trust and update behaviour stay its own.
 *
 * `evidence: 'live'` rows were run on a Mac (isolated HOME, tmux) and their screen markers come from that run and the
 * installed bundle. `'documented'` rows come from the CLI's public usage text only: no screen markers are claimed for
 * them, so they get quiet-time activity and the generic question detector, nothing more.
 */
export const GENERIC_AGENT_CLI_IDS = ['gemini', 'qwen', 'opencode', 'cursor', 'copilot', 'amp', 'aider', 'goose', 'crush'] as const;
export type GenericAgentCliId = typeof GENERIC_AGENT_CLI_IDS[number];

export interface GenericAgentCliSpec {
  id: GenericAgentCliId;
  /** The name on the picker and the session tab. */
  label: string;
  /** Executable names looked up in the usual install folders and on PATH, first match wins. */
  executables: readonly string[];
  /** Arguments before any prompt, for every launch. */
  launchArgs: readonly string[];
  /** The interactive form that also takes a first request; null: the CLI has no proven one. */
  promptArgs: ((prompt: string) => string[]) | null;
  /** The CLI's own 「no approvals」 flag, used only when the person turned approvals off for this start. Null: none. */
  bypassArgs: readonly string[] | null;
  evidence: 'live' | 'documented';
  /** For `live`: the version the markers were captured from. */
  verifiedVersion?: string;
  /** Screen rows that prove a state. Only for `live` rows; a `documented` row has none. */
  markers: {
    /** The empty composer: the CLI waits for a request. */
    ready?: RegExp;
    /** The CLI is working on a request. */
    busy?: RegExp;
    /** A sign-in screen: the person has to log in before anything else happens. */
    login?: RegExp;
  };
  /** One honest Korean line about what this CLI does on its own (updates, trust, login). */
  note: string;
}

const spec = (value: GenericAgentCliSpec) => value;

/**
 * Gemini CLI: `gemini [query..]` — "Initial prompt. Runs in interactive mode by default" — and `-i/--prompt-interactive`
 * "Execute the provided prompt and continue in interactive mode" (v0.36.0 and v0.71.1 --help). `--approval-mode yolo`
 * "auto-approve all tools". Live check 2026-12-01 (isolated HOME, tmux): trust dialog 「Do you trust the files in this
 * folder?」, then 「How would you like to authenticate for this project?」 without a login. Its composer placeholder
 * 「Type your message or @path/to/file」 and spinner 「(esc to cancel, 3s)」 come from the installed 0.71.1 bundle.
 * ⚠️ Gemini updates itself on launch unless its own settings say `general.enableAutoUpdate: false` (measured: one launch
 * replaced the global npm package 0.36.0 → 0.71.1). The session-only override GEMINI_CLI_SYSTEM_SETTINGS_PATH is refused
 * unless its folder is owned by root, so there is no session-only way to stop it; we never write its settings for the person.
 */
const GEMINI = spec({
  id: 'gemini', label: 'Gemini CLI', executables: ['gemini'], launchArgs: [],
  promptArgs: prompt => [`--prompt-interactive=${prompt}`], bypassArgs: ['--approval-mode', 'yolo'],
  evidence: 'live', verifiedVersion: '0.71.1',
  markers: {
    ready: /^\s*[>›]\s+Type your message or @path\/to\/file\b/m,
    busy: /\(esc to cancel,\s*\d/i,
    login: /How would you like to authenticate\b|Waiting for authentication\.\.\./i,
  },
  note: 'Gemini는 자기 설정이 끄지 않으면 실행할 때 스스로 업데이트합니다. 아젠투지는 그 설정을 바꾸지 않습니다.',
});

export const GENERIC_AGENT_CLIS: Readonly<Record<GenericAgentCliId, GenericAgentCliSpec>> = {
  gemini: GEMINI,
  // Qwen Code is a Gemini CLI fork: the same `-i` and `--approval-mode` per its usage text. Not installed on the test Mac.
  qwen: spec({id: 'qwen', label: 'Qwen Code', executables: ['qwen'], launchArgs: [], promptArgs: prompt => [`--prompt-interactive=${prompt}`],
    bypassArgs: ['--approval-mode', 'yolo'], evidence: 'documented', markers: {}, note: 'Gemini CLI에서 갈라진 CLI입니다. 이 Mac에서 화면 표지를 확인하지 않았습니다.'}),
  // opencode TUI: `opencode [project]` with `--prompt` to start with a request.
  opencode: spec({id: 'opencode', label: 'opencode', executables: ['opencode'], launchArgs: [], promptArgs: prompt => [`--prompt=${prompt}`],
    bypassArgs: null, evidence: 'documented', markers: {}, note: '화면 표지를 확인하지 않았습니다. 승인 끄기 옵션은 쓰지 않습니다.'}),
  // Cursor's CLI: `cursor-agent [prompt]` stays interactive; `--force` allows commands without asking. Its prompt is a bare
  // positional, so a prompt that starts with `-` is refused (genericAgentCliPromptError) — it would be read as a flag.
  cursor: spec({id: 'cursor', label: 'Cursor Agent', executables: ['cursor-agent'], launchArgs: [], promptArgs: prompt => [prompt],
    bypassArgs: ['--force'], evidence: 'documented', markers: {}, note: '화면 표지를 확인하지 않았습니다.'}),
  // GitHub Copilot CLI: `-i/--interactive <prompt>` starts interactive with a request; `--allow-all-tools` skips approvals.
  copilot: spec({id: 'copilot', label: 'Copilot CLI', executables: ['copilot'], launchArgs: [], promptArgs: prompt => [`--interactive=${prompt}`],
    bypassArgs: ['--allow-all-tools'], evidence: 'documented', markers: {}, note: '화면 표지를 확인하지 않았습니다.'}),
  // Amp, aider, goose and crush have no documented interactive-with-prompt form: a first request is refused, sent after.
  amp: spec({id: 'amp', label: 'Amp', executables: ['amp'], launchArgs: [], promptArgs: null, bypassArgs: null, evidence: 'documented', markers: {},
    note: '첫 요청을 실행 인자로 받지 않습니다. 세션이 열린 뒤 보내세요.'}),
  aider: spec({id: 'aider', label: 'aider', executables: ['aider'], launchArgs: [], promptArgs: null, bypassArgs: null, evidence: 'documented', markers: {},
    note: '첫 요청을 실행 인자로 받지 않습니다(--message는 한 번 답하고 끝납니다). 세션이 열린 뒤 보내세요.'}),
  goose: spec({id: 'goose', label: 'goose', executables: ['goose'], launchArgs: ['session'], promptArgs: null, bypassArgs: null, evidence: 'documented', markers: {},
    note: '첫 요청을 실행 인자로 받지 않습니다. 세션이 열린 뒤 보내세요.'}),
  crush: spec({id: 'crush', label: 'Crush', executables: ['crush'], launchArgs: [], promptArgs: null, bypassArgs: null, evidence: 'documented', markers: {},
    note: '첫 요청을 실행 인자로 받지 않습니다. 세션이 열린 뒤 보내세요.'}),
};

/** The honest effort label every generic CLI carries (no session-only effort path was proven for any of them). */
export const GENERIC_AGENT_CLI_EFFORT_LABEL = '에포트 자동 없음';
/** What a start says when a CLI cannot take its first request at launch. */
export const GENERIC_AGENT_CLI_PROMPT_REFUSED = '이 CLI는 첫 요청을 실행 인자로 받지 않습니다. 세션을 연 뒤 화면을 확인하고 요청을 보내세요.';
/** What a start says when a first request would be read by the CLI as an option. */
export const GENERIC_AGENT_CLI_PROMPT_DASH_REFUSED = '이 CLI는 「-」로 시작하는 첫 요청을 옵션으로 읽을 수 있어 실행 인자로 보내지 않습니다. 앞에 다른 글자를 넣거나 세션을 연 뒤 보내세요.';
/** What a phone, another device or a restricted start is told. */
export const GENERIC_AGENT_CLI_LOCAL_ONLY = '다른 에이전트 CLI는 이 Mac의 워크룸에서만 시작합니다.';

/** The CLIs that can be a team member: a member starts with its brief as the launch prompt, so only a prompt-taking row. */
export const GENERIC_AGENT_CLI_TEAM_IDS: readonly GenericAgentCliId[] = GENERIC_AGENT_CLI_IDS.filter(id => !!GENERIC_AGENT_CLIS[id].promptArgs);

export const isGenericAgentCliId = (value: unknown): value is GenericAgentCliId =>
  typeof value === 'string' && (GENERIC_AGENT_CLI_IDS as readonly string[]).includes(value);

/** Where a CLI is looked for before PATH (an app opened from the Dock has a short PATH). */
export function genericAgentCliCandidates(id: GenericAgentCliId, home: string): string[] {
  return GENERIC_AGENT_CLIS[id].executables.flatMap(name => [
    `${home}/.local/bin/${name}`, `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`,
    `${home}/.npm-global/bin/${name}`, `${home}/.bun/bin/${name}`, `${home}/.opencode/bin/${name}`, `${home}/.cargo/bin/${name}`,
  ]);
}

/**
 * Why a first request cannot ride this CLI's launch, or null. A prompt is joined to its option (`--opt=<prompt>`) wherever
 * the CLI has one, so it stays that option's value; a CLI whose prompt is a bare argument (Cursor) would parse a prompt that
 * starts with `-` as its own flag — `--force`, say, which turns off its approvals without the person's bypass. Those are
 * refused here, before any process starts. Every argument that is the prompt alone is checked, so a new row cannot slip by.
 */
export function genericAgentCliPromptError(id: GenericAgentCliId, prompt: string): string | null {
  const cli = GENERIC_AGENT_CLIS[id];
  if (!cli.promptArgs) return GENERIC_AGENT_CLI_PROMPT_REFUSED;
  if (/^\s*-/.test(prompt) && cli.promptArgs(prompt).some(arg => arg === prompt)) return GENERIC_AGENT_CLI_PROMPT_DASH_REFUSED;
  return null;
}

/**
 * The arguments after the executable. A first request only through the CLI's proven interactive form; the bypass flag only
 * when the person turned approvals off. Effort and model are never passed (see the file comment).
 */
export function genericAgentCliArgs(id: GenericAgentCliId, options: {prompt?: string; bypassPermissions?: boolean} = {}): string[] {
  const cli = GENERIC_AGENT_CLIS[id];
  const promptError = options.prompt !== undefined ? genericAgentCliPromptError(id, options.prompt) : null;
  if (promptError) throw new Error(promptError);
  return [...cli.launchArgs, ...(options.bypassPermissions && cli.bypassArgs ? cli.bypassArgs : []),
    ...(options.prompt !== undefined && cli.promptArgs ? cli.promptArgs(options.prompt) : [])];
}

export type GenericAgentCliScreenState = 'login' | 'busy' | 'ready' | null;
/**
 * What the visible rows prove for a CLI with markers: a sign-in screen, a working spinner or the empty composer. Null for
 * anything else and always for a `documented` CLI — the quiet-time activity model then decides, never this.
 */
export function genericAgentCliScreenState(id: GenericAgentCliId, rows: readonly string[] | null | undefined): GenericAgentCliScreenState {
  const {markers} = GENERIC_AGENT_CLIS[id];
  if (!rows?.length) return null;
  const text = rows.slice(-40).map(row => String(row ?? '').replace(/[│┃║╭╮╰╯─━═]/g, ' ')).join('\n');
  if (markers.login?.test(text)) return 'login';
  if (markers.busy?.test(text)) return 'busy';
  if (markers.ready?.test(text)) return 'ready';
  return null;
}

/** One picker row. `installed` comes from the host's lookup; nothing here spawns a process. */
export interface GenericAgentCliChoice {
  id: GenericAgentCliId;
  label: string;
  installed: boolean;
  evidence: 'live' | 'documented';
  launchPrompt: boolean;
  effortLabel: typeof GENERIC_AGENT_CLI_EFFORT_LABEL;
  note: string;
}
export function genericAgentCliChoices(installed: (id: GenericAgentCliId) => boolean): GenericAgentCliChoice[] {
  return GENERIC_AGENT_CLI_IDS.map(id => {
    const cli = GENERIC_AGENT_CLIS[id];
    return {id, label: cli.label, installed: installed(id), evidence: cli.evidence, launchPrompt: !!cli.promptArgs, effortLabel: GENERIC_AGENT_CLI_EFFORT_LABEL, note: cli.note};
  });
}
/** The local API's answer, parsed strictly (the panel trusts nothing else). */
export function normalizeGenericAgentCliChoices(value: unknown): GenericAgentCliChoice[] {
  const rows = (value as {choices?: unknown})?.choices;
  if (!Array.isArray(rows) || rows.length > GENERIC_AGENT_CLI_IDS.length) throw new Error('다른 에이전트 CLI 목록 형식이 올바르지 않습니다.');
  const seen = new Set<string>();
  return rows.map(row => {
    const r = row as Record<string, unknown>;
    if (!r || typeof r !== 'object' || !isGenericAgentCliId(r.id) || seen.has(r.id) || typeof r.installed !== 'boolean') throw new Error('다른 에이전트 CLI 목록 형식이 올바르지 않습니다.');
    seen.add(r.id);
    const cli = GENERIC_AGENT_CLIS[r.id];
    // Labels, notes and capabilities come from this build's own table, never the wire.
    return {id: r.id, label: cli.label, installed: r.installed, evidence: cli.evidence, launchPrompt: !!cli.promptArgs, effortLabel: GENERIC_AGENT_CLI_EFFORT_LABEL, note: cli.note};
  });
}
export const GENERIC_AGENT_CLI_CHOICES_PATH = '/api/agent-runtime/generic-clis';
/** One value per generic CLI, for the agent-keyed tables (labels, empty command lists, 'none' effort). */
export function genericAgentCliRecord<T>(value: (cli: GenericAgentCliSpec) => T): Record<GenericAgentCliId, T> {
  return Object.fromEntries(GENERIC_AGENT_CLI_IDS.map(id => [id, value(GENERIC_AGENT_CLIS[id])])) as Record<GenericAgentCliId, T>;
}
