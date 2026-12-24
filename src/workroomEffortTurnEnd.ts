import {isAbsolute,join} from 'node:path';
import {homedir} from 'node:os';
import {readLocalMetadataFile} from './localMetadataFile';
import type {WorkroomEffortLevel} from './workroomEffortPolicy';
import {hermesClassicTurnRunning} from './hermesClassicScreen';

/**
 * 「에포트 자동」·「모델 자동」 for a request that arrives while the previous turn is still finishing (real run 2026-12-13,
 * F4: an MCP instruction sent while Claude showed 「running Stop hooks… 8/9」 went out unchanged at Sonnet · low although
 * it needed Opus · xhigh). An instruction another AI or a host service wrote has no person watching the composer: it waits,
 * bounded, until the CLI's own screen shows the turn ended (an empty composer and an idle session), and only then is the
 * model/effort decided and changed. A person's own Enter keeps the short wait (`WORKROOM_EFFORT_READY_WAIT_MS`) and goes
 * on at the current level — the CLI queues it natively — and the screen says the level was not changed.
 *
 * The bound stays inside the submission's write window (src/workroomSubmissions.ts gives a commit that is writing
 * `WORKROOM_SUBMISSION_WRITE_GRACE_MS`) and the MCP client's wait for send_workroom_instruction.
 */
export const WORKROOM_EFFORT_TURN_END_WAIT_MS = 25_000;

/** Receipt namespaces whose text an AI or a host service wrote (src/agentstozUseWorkroomInstruction.ts and friends). */
export const BOT_CONVERSATION_RECEIPT_OWNER = 'agentstoz-bot-conversation';
const AI_WRITTEN_OWNERS = ['agentstoz-use', 'workroom-team', BOT_CONVERSATION_RECEIPT_OWNER];
const AI_WRITTEN_PREFIXES = ['schedule:', 'thread:', 'managed-session:'];
export function workroomDeliveryWaitsForTurnEnd(owner: string): boolean {
  return AI_WRITTEN_OWNERS.includes(owner) || AI_WRITTEN_PREFIXES.some(prefix => owner.startsWith(prefix));
}

/**
 * Hermes's configured model and provider (`$HERMES_HOME/config.yaml`, top-level `model:` block), read-only and bounded.
 * Only the plain two-space-indented scalars `default`, `provider` and `base_url` are read; anything else (a flow mapping,
 * a quoted value with escapes, a duplicate key, a tab) is unproven and answers null. A provider endpoint other than the
 * provider's own public one is also unproven: a proxy may not pass the reasoning level through.
 */
export function hermesConfiguredModel(env: Record<string, string | undefined>): {model: string; provider: string} | null {
  const home = env.HERMES_HOME || join(env.HOME || homedir(), '.hermes');
  if (!isAbsolute(home)) return null;
  const text = readLocalMetadataFile(join(home, 'config.yaml'), 65536);
  if (!text || text.includes('\t')) return null;
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(line => /^model:\s*(?:#.*)?$/.test(line));
  if (start < 0 || lines.findIndex((line, index) => index > start && /^model\s*:/.test(line)) >= 0) return null;
  const values: Record<string, string> = {};
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index]!;
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (!/^\s/.test(line)) break;
    const pair = /^ {2}([a-z_]+):\s*(?:"([^"\\]*)"|'([^']*)'|([^\s#'"][^#]*?))?\s*(?:#.*)?$/.exec(line);
    if (!pair) { if (/^ {3,}/.test(line)) continue; return null; }
    const key = pair[1]!, value = pair[2] ?? pair[3] ?? pair[4] ?? '';
    if (!['default', 'provider', 'base_url'].includes(key)) continue;
    if (key in values) return null;
    values[key] = value.trim();
  }
  const model = values.default, provider = values.provider, base = values.base_url;
  if (!model || !provider || !/^[A-Za-z0-9][\w.:/-]{0,120}$/.test(model) || !/^[a-z0-9-]{1,40}$/.test(provider)) return null;
  const officialBase: Readonly<Record<string, readonly string[]>> = {anthropic: ['https://api.anthropic.com', 'https://api.anthropic.com/']};
  if (base && !(officialBase[provider] ?? []).includes(base)) return null;
  return {model, provider};
}

/**
 * Hermes's `/status` card names the provider beside the model (「Model: claude-opus-5-5 (anthropic)」). Only that row, at
 * the row start, and only when exactly one provider is named on screen.
 */
export function hermesStatusProvider(rows: readonly string[], model: string): string | null {
  const named = new Set<string>();
  for (const row of rows) {
    const status = /^\s*│?\s*Model:\s+([A-Za-z0-9][\w.:/-]*[A-Za-z0-9])\s+\(([a-z0-9-]{1,40})\)\s*│?\s*$/.exec(row);
    if (status && status[1] === model) named.add(status[2]!);
  }
  return named.size === 1 ? [...named][0]! : null;
}

/**
 * Antigravity's own headless reads, which make no model turn (`num_turns: 0`): `agy -p /model --output-format json` names
 * the model a session starts with, `agy -p /effort --output-format json` the levels that model offers. Read once per
 * session and model, in the session's own folder and environment, each bounded (`AGY_HEADLESS_READ_TIMEOUT_MS`, 64 KiB). Anything else — a
 * failed read, a turn, a shape we do not know — is null: nothing above high is proven.
 */
/** A cold `agy -p /effort` took 3.1 s on 2026-12-13; the read runs ahead in the background, so the bound can be generous. */
export const AGY_HEADLESS_READ_TIMEOUT_MS = 10_000;
export interface AgyEffortCatalog {modelId: string; label: string; available: readonly WorkroomEffortLevel[]}
const AGY_LEVEL_WORDS: readonly WorkroomEffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export function parseAgyEffortCatalog(modelJson: string, effortJson: string): AgyEffortCatalog | null {
  try {
    const model = JSON.parse(modelJson), effort = JSON.parse(effortJson);
    const headless = (r: any, name: string) => r?.status === 'SUCCESS' && r.num_turns === 0 && r.command?.name === name && r.command.data && typeof r.command.data === 'object';
    if (!headless(model, 'model') || !headless(effort, 'effort')) return null;
    const id = model.command.data.id, label = model.command.data.label, available = effort.command.data.available;
    if (typeof id !== 'string' || typeof label !== 'string' || !id || !label || id.length > 120 || label.length > 120) return null;
    if (effort.command.data.adjustable !== true || !Array.isArray(available) || available.some((level: unknown) => typeof level !== 'string')) return null;
    const levels = AGY_LEVEL_WORDS.filter(level => available.includes(level));
    if (!['low', 'medium', 'high'].every(level => levels.includes(level as WorkroomEffortLevel))) return null;
    return {modelId: id, label, available: levels};
  } catch { return null; }
}
export async function readAgyEffortCatalog(executable: string, cwd: string, env: Record<string, string | undefined>): Promise<AgyEffortCatalog | null> {
  if (!isAbsolute(executable) || !isAbsolute(cwd)) return null;
  const run = async (command: string) => {
    const child = Bun.spawn([executable, '-p', command, '--output-format', 'json'], {cwd, env: env as Record<string, string>, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', signal: AbortSignal.timeout(AGY_HEADLESS_READ_TIMEOUT_MS)});
    const [stdout, , code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return code === 0 && stdout.length <= 64 * 1024 ? stdout : null;
  };
  try {
    const [model, effort] = await Promise.all([run('/model'), run('/effort')]);
    return model && effort ? parseAgyEffortCatalog(model, effort) : null;
  } catch { return null; }
}
/** agy's status line drops the level suffix of its picker label: 「Gemini 4 Neon (High)」 is shown as 「Gemini 4 Neon」. */
export function agyCatalogNamesModel(catalog: AgyEffortCatalog, shown: string | undefined): boolean {
  if (!shown) return false;
  const base = catalog.label.replace(/\s*\((?:low|medium|high|xhigh|max|extra high)\)\s*$/i, '').trim().toLowerCase();
  return !!base && shown.trim().toLowerCase() === base;
}

/**
 * The CLI's own screen says its turn is still running, below or beside an empty composer. Codex: its 「• Working (…s • esc
 * to interrupt)」 spinner row. Claude: its spinner row
 * 「(esc to interrupt)」 or its hook progress 「running Stop hooks… 8/9」 (F4, real run 2026-12-13). Only these words, never
 * an answer's text: each row must begin with the CLI's own glyph (an answer row is indented prose or begins with 「⏺」).
 */
export function workroomTurnStillRunning(agent: string, rows: readonly string[]): boolean {
  // Codex 0.162: its spinner row 「• Working (26s • esc to interrupt)」 (tests/fixtures/workroom-activity/codex-stream.json,
  // a real PTY recording) — the bullet at the row start and its timer, the same reading as src/workroomLastReply.ts.
  if (agent === 'codex') return rows.some(row => /^•\s.*\(\d+(?:h|m|s)\b[^)]*esc to interrupt\)\s*$/u.test(row));
  // Hermes 1.0.x classic CLI: its prompt reads `☤ ❯ ` over the composer's rule while a turn runs (real PTY 2026-12-21,
  // tests/fixtures/hermes-107-screens.ts; src/hermesClassicScreen.ts). Its TUI and agy: no running marker copied from a real
  // screen yet, so they keep the F4 wait (their activity tracker).
  if (agent === 'hermes') return hermesClassicTurnRunning(rows);
  if (agent !== 'claude') return false;
  return rows.some(row =>
    // The footer while a turn runs: 「⏸ manual mode on · esc to interrupt」, or with a two-glyph mode mark 「⏵⏵ bypass
    // permissions on (shift+tab to cycle) · esc to interrupt」 (2.1.353, live 2026-12-20).
    /\besc to interrupt\b/i.test(row) && /^\s*[^\s\w]{1,2}\s/.test(row)
    // The spinner row while the turn's hooks still run: 「✳ Gusting… (running Stop hooks… 4/8 · 4s · …)」.
    || /^\s*[^\s\w]\s+\S.*\(running \w+(?: \w+)? hooks?…?\s*\d+\/\d+\b/i.test(row)
    // The same status on a row of its own.
    || /^\s*[^\s\w]?\s*running \w+(?: \w+)? hooks?…?\s*\d+\/\d+\s*$/i.test(row));
}
