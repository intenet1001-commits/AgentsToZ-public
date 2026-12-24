import type {AiTerminalAgent} from './aiTerminalProtocol';
import {genericAgentCliRecord} from './genericAgentCli';

/**
 * Workroom CLI conveniences (VOC 2026-09-24): the model/effort a CLI shows on
 * screen, its slash commands, and per-device slash favorites.
 *
 * Model/effort is display evidence read from the terminal, never a setting of
 * our own — the CLI's own picker (/model, /effort) is what changes it. Screen
 * formats were checked on live Claude Code 2.1 and Codex 0.156 sessions.
 */
export interface WorkroomCliInfo {model?: string; effort?: string; provider?: string}

export function hermesStatusFromScreen(lines:readonly string[]) {
  const at=lines.findLastIndex(row=>/^\s*Hermes (?:CLI )?Status\s*$/i.test(row));
  if(at<0)return null;
  const rows=lines.slice(at+1,at+14);
  const model=rows.map(row=>/^\s*Model:\s+(\S+)\s+\(([A-Za-z0-9._-]+)\)\s*$/.exec(row)).find(Boolean);
  const session=rows.map(row=>/^\s*Session ID:\s+([A-Za-z0-9_-]+)\s*$/.exec(row)).find(Boolean)?.[1];
  const effort=rows.map(row=>/^\s*Reasoning:\s+(low|medium|high|xhigh|max|ultra)\b/i.exec(row)).find(Boolean)?.[1]?.toLowerCase();
  const idle=rows.some(row=>/^\s*Agent Running:\s+No\s*$/i.test(row));
  return model&&session&&effort&&idle?{model:model[1]!,provider:model[2]!,session,effort,top:at}:null;
}

/**
 * The Hermes TUI status rule above its composer — OH-MY-HERMES 2.0.4 over Hermes 0.22, live tmux 2026-12-01:
 * 「 ─ ready │ opus 5.5 high │ 10s │ voice off │ 14 sessions      ─ …/work」, then a rule of 「─」, the 「❯」 composer, a rule.
 * `label` is Hermes's display label (ui-tui `shortModelLabel`: 「claude-opus-5-5」 → 「opus 5.5」), never a model ID.
 * `effort` is the word after it; Hermes leaves it out for medium and for an unset (provider default) level, so its absence
 * says nothing. ⚠️ It can be stale: Hermes refreshes it only through a live agent, and after 「/reasoning low」 in a
 * session that had not run a turn it still read 「high」 (live). A `/reasoning` receipt always wins over it, and once one
 * is seen it is no evidence of the level at all (src/externalCliEffort.ts). Read only when idle (「ready」): a busy
 * spinner, a notice or a battery cell take that slot. A truncated label (「…」) is not read.
 */
export function hermesStatusBar(lines:readonly string[]):{label:string;effort?:string}|null {
  for(let index=lines.length-1;index>=0;index--){
    const m=/^\s?─ (?:[^│]*\d%[^│]* │ )?ready │ ([^│]+?)(?: │ |\s{2,}─ |\s*$)/.exec(lines[index]!);
    if(!m)continue;
    const rule=lines.slice(index+1).find(row=>row.trim());
    if(!rule||!/^\s*─{20,}\s*$/.test(rule))continue;
    const segment=/^(.+?)(?: (none|minimal|low|high|xhigh|max|ultra)(?:→[a-z]+)?)?(?: fast)?$/.exec(m[1]!.trim());
    if(!segment||segment[1]!.includes('…'))return null;
    return {label:segment[1]!,...(segment[2]?{effort:segment[2]}:{})};
  }
  return null;
}

const EFFORT = '(minimal|low|medium|high|xhigh|max|ultra)';
// The Codex TUI may draw the Sol/Astra family after one space. Keep the previous
// hyphenated display form so lowercasing it yields the exact catalog ID in CLI
// guards. Never join arbitrary words or change the generation punctuation.
const CODEX_SPACED = String.raw`gpt-\d+(?:\.\d+)? (?:sol|astra)`;
const CODEX_MODEL = String.raw`(?:${CODEX_SPACED}|(?:gpt-|codex-)[\w.:-]+)`;
const codexDisplay = (label:string) => label.replace(/^(gpt-\d+(?:\.\d+)?) (sol|astra)$/i,'$1-$2');
const CODEX_FOOTER = new RegExp(`^(\\s*)(${CODEX_MODEL})\\s+${EFFORT}\\b`, 'i');
const CODEX_STATUS = new RegExp(`^\\s*Model:\\s+(${CODEX_SPACED}|\\S+)\\s+\\(reasoning ${EFFORT}\\b`, 'i');
const CODEX_RECEIPT = new RegExp(`^\\s*(?:•\\s*)?Model changed to (${CODEX_SPACED}|\\S+)(?:\\s+${EFFORT})?(\\s+for this session only)?\\s*$`, 'i');

export function codexModelChangeReceipt(line:string) {
  const row=CODEX_RECEIPT.exec(line);
  return row?{model:codexDisplay(row[1]!),effort:row[2]?.toLowerCase(),sessionOnly:!!row[3]}:null;
}

/**
 * The model a CLI's own row names, never transcript text that merely quotes one. A session keeps this value after the
 * row scrolls away (Workroom 「last-observed」), so a diff or a test fixture saying 「… Set model to Opus 5.5 …」 must
 * not become the session's model: it would unlock levels the running model cannot take. Native rows only — Claude's
 * start banner (or its stacked form) and a receipt anchored at 「⎿ Set model to」; Codex's footer, 「• Model changed to」
 * at the row start and its 「Model:」 status; Hermes's footer/status block; agy's status line.
 */
export function nativeModelFromScreen(agent: AiTerminalAgent, lines: readonly string[]): string | undefined {
  return cliInfoFromScreen(agent, lines, {nativeModel: true}).model?.trim() || undefined;
}

/** How far below the composer's 「›」 row Codex's status line may sit: a blank row, or a draft of up to three rows. */
const CODEX_STATUS_BELOW_COMPOSER = 4;
/**
 * 「더 올리기」 (review 2026-12-12, second and third pass): the Codex model its own status line names — the only Codex row that
 * proves a model for an automatic raise. `nativeModelFromScreen` also takes an indented 「  gpt-5.6 medium」 anywhere on screen,
 * and Codex indents the rows of its conversation the same way (an answer quoting a model became the proof). A row counts only
 * - as the status line under the composer: the last non-blank row on screen, at most `CODEX_STATUS_BELOW_COMPOSER` rows below
 *   the last 「›」 row at column 0–1, with nothing between them but blank rows and the draft's own indented rows. Without that,
 *   the last 「›」 row is a past request (Codex's transcript view, any frame drawn without the composer) and the indented rows
 *   under it are the answer — 「• The last run used」 starts at column 0 — so it is not the status line; or
 * - at column 0–1, which no conversation row is: Codex starts those with 「• 」 or 「› 」, or indents them.
 * Newest such row first. Nothing else — not 「• Model changed to …」 nor a 「Model:」 status card — is read here: an answer
 * can draw both. Residual gaps: a wrapped terminal line that starts at column 0, and — on a frame without the composer — a
 * past request whose own indented continuation row reads like the status line and is the last row on screen (an answer
 * cannot be: Codex starts every answer with 「• 」 at column 0, which the rows between rule out).
 */
export function codexRaiseModelFromScreen(lines: readonly string[]): string | undefined {
  return codexStatusFromScreen(lines)?.model;
}
/**
 * The level Codex's own status line shows, read the same way — never 「• Model changed to gpt-6.2-astra high」 above it.
 * The runtime steps the level with Codex's shortcuts and reads each step here: while the status line is being redrawn the
 * looser reader took that receipt row's 「high」 for the new level and refused a correct step (real run 2026-12-13).
 */
export function codexStatusEffortFromScreen(lines: readonly string[]): string | undefined {
  return codexStatusFromScreen(lines)?.effort;
}
export function codexStatusFromScreen(lines: readonly string[]): {model: string; effort: string} | undefined {
  const composer = lines.findLastIndex(line => /^\s?›/.test(line));
  // Codex 0.170 draws its key hints under the status line (「  ← for agents · ? for shortcuts … f2 to view」, real run
  // 2026-12-13): the status line is then the last row above that hint row.
  const hint = (line: string) => /^\s{1,4}(?:← for agents · )?\? for shortcuts\b/.test(line);
  let last = lines.findLastIndex(line => line.trim() !== '');
  if (last >= 0 && hint(lines[last]!)) last = lines.findLastIndex((line, index) => index < last && line.trim() !== '');
  // 0.178 draws a solid lower border immediately below its composer, before the indented footer.
  const statusLine = (index: number) => composer >= 0 && index === last && index > composer && index - composer <= CODEX_STATUS_BELOW_COMPOSER
    && lines.slice(composer + 1, index).every((line, i) => !line.trim() || /^\s{2,}\S/.test(line) || (i === 0 && /^─{8,}\s*$/.test(line)));
  for (let index = lines.length - 1; index >= 0; index--) {
    const row = CODEX_FOOTER.exec(lines[index]!);
    if (row && (row[1]!.length <= 1 || statusLine(index))) return {model: codexDisplay(row[2]!), effort: row[3]!.toLowerCase()};
  }
  return undefined;
}

/**
 * 「더 올리기」 (review 2026-12-12): the Claude model a session's own chrome proves, newest row first. Narrower than
 * `nativeModelFromScreen`, which a person's picker may trust but an automatic, default-on cost gate may not: that reader
 * takes any indented 「Opus 5.5 · Claude Max」 and the first line of any tool result that says 「Set model to …」.
 * Only these rows prove a model here:
 * - the start banner with its block art at the left edge (column 0 or 1) — Claude indents every row of the conversation,
 *   so an answer, a diff or a tool result cannot draw one there;
 * - a receipt (「⎿  Set model to …」, or 「⎿  Kept model as …」 after a closed picker) whose nearest row above is the
 *   person's own 「❯ /model」 echo at the left edge. A receipt under anything else — 「⏺ Bash(cat notes.txt)」 — is text.
 * A caller must still compare it with what `nativeModelFromScreen` names: a row that reader takes for another model
 * means the proof is disputed, and nothing is raised (src/aiTerminalService.ts).
 */
export function claudeRaiseProofFromScreen(lines: readonly string[]): {model: string; receipt: boolean} | undefined {
  const model = '((?:Opus|Sonnet|Haiku|Fable)\\s\\d+(?:\\.\\d+)?(?:\\s\\(1M context\\))?)', art = '[▝▜█▀▐▛▌▘]';
  const receipt = new RegExp(`^\\s{0,4}⎿\\s+(?:Set model to|Kept model as) ${model}(?=\\s|$)`);
  const banner = new RegExp(`^\\s?${art}{2,}[\\s▝▜█▀▐▛▌▘]*\\s+${model}(?:\\s+with ${EFFORT} effort)?\\s+·\\s+(?:Claude\\b|API Usage Billing\\s*$)`);
  const stacked = new RegExp(`^\\s?${art}{2,}${art}*\\s+${model}(?:\\s+with ${EFFORT} effort)?\\s*$`);
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!;
    const set = receipt.exec(line);
    if (set) {
      const above = lines.slice(0, index).findLast(row => row.trim());
      if (above !== undefined && /^\s?[❯>]\s*\/model(?:\s.*)?$/.test(above)) return {model: set[1]!, receipt: true};
      continue;
    }
    const drawn = banner.exec(line)
      // A narrow terminal puts the plan on the next row (2.1.332): both native neighbours, art at the left edge on both.
      ?? (/^\s*Claude Code v\d+\.\d+\.\d+\s*$/.test(lines[index - 1] ?? '') && new RegExp(`^\\s?${art}{2,}${art}*\\s+(?:Claude\\b|API Usage Billing\\b)`).test(lines[index + 1] ?? '')
        ? stacked.exec(line) : null);
    if (drawn) return {model: drawn[1]!, receipt: false};
  }
  return undefined;
}

export function cliInfoFromScreen(agent: AiTerminalAgent, lines: readonly string[], options: {nativeModel?: boolean} = {}): WorkroomCliInfo {
  const info: WorkroomCliInfo = {};
  const native = options.nativeModel === true;
  const hermes=agent==='hermes'?hermesStatusFromScreen(lines):null;
  if(agent==='hermes'){
    // 0.20.5's bar 「 ⚕ <model> │ ctx -- │ 0s」 above the composer; Hermes 1.0's footer below it joins its fields with 「·」 and,
    // after a turn, shows the context as 「46.3K/1M」 (src/hermesClassicScreen.ts). Never the busy prompt 「☤ ❯」.
    const footer=lines.map(line=>/^\s*[⚕☤]\s+([^\s❯]+)\s+[│·]\s+(?:ctx\b|~?\d[\d.,]*[KMB]?\/\d[\d.,]*[KMB]?(?=\s|$))/.exec(line)?.[1]).findLast(Boolean);
    info.model=footer??hermes?.model;
    if(hermes?.model===info.model)info.provider=hermes?.provider;
  }
  const relevant=hermes?lines.slice(hermes.top+1):lines;
  for (let index=relevant.length-1;index>=0;index--) {
    const line=relevant[index]!;
    if (agent === 'codex') {
      // Newest line first: 「• Model changed to gpt-6-sol high」 after a /model pick wins over the start banner.
      const changed=codexModelChangeReceipt(line);
      const footer=CODEX_FOOTER.exec(line);
      const status=CODEX_STATUS.exec(line)??(native?null:new RegExp(`model:\\s+(\\S.*?)\\s+${EFFORT}\\b`).exec(line));
      const model=changed?.model??footer?.[2]??status?.[1];
      const effort=changed?.effort??footer?.[3]??status?.[2];
      if(model&&!info.model){info.model=codexDisplay(model.trim());if(effort)info.effort=effort.toLowerCase();}
    } else if (agent === 'hermes') {
      const e = /Reasoning effort(?: set to)?[:\s]+['"]?(minimal|low|medium|high|xhigh|max|ultra)\b/i.exec(line)
        // Hermes 0.22 TUI acknowledges the session mutation in its native command-result row.
        // Its status footer can retain the launch effort; that footer is not a mutation receipt.
        ?? /^\s*·\s+reasoning:\s*(minimal|low|medium|high|xhigh|max|ultra)\b/i.exec(line)
        ?? (hermes?/^\s*Reasoning:\s+(low|medium|high|xhigh|max|ultra)\b/i.exec(line):null);
      if (e && !info.effort) info.effort = e[1]!.toLowerCase();
    } else if (agent === 'agy') {
      // Its status line, bottom right: 「auto · Gemini 4 Neon · high」, or 「auto · Orchestrator · Gemini 4 Neon · high」
      // where the level is the planner's (agy 1.5.15, 2026-11-23). Left of it may sit 「? for shortcuts」 or 「esc to cancel」.
      // It begins with one of agy's modes (`--mode accept-edits|auto|plan`); in its default mode there is none: 「? for
      // shortcuts   Gemini 4 Neon · high」 (tmux, 2026-11-23). So it is the model name — a capital, no 「·」 — after a gap
      // of blanks, at the end of the line: prose with dots is not read as one.
      const s = new RegExp(`\\s{2,}(?:(?:auto|plan|accept-edits|default) · )?((?:Orchestrator · )?[A-Z][^·]{0,60}?) · ${EFFORT}\\s*$`).exec(line);
      if (s && !info.effort) { info.model = s[1]!.trim(); info.effort = s[2]!; }
    } else if (agent === 'claude') {
      if (!info.effort) {
        // The level is the word, never the glyph: 2.1.314 draws 「◉ xhigh · /effort」 (live, 2026-10-30).
        const e = new RegExp(`[◐◑◒◓○●◔◕◉◈]\\s+${EFFORT}\\s+·\\s+/effort`).exec(line) ?? new RegExp(`Set effort (?:level )?to ${EFFORT}\\b`).exec(line);
        if (e) info.effort = e[1]!;
      }
      if (!info.model) {
        // 「⎿ Set model to Sonnet 4.6 for this session only with high effort」 (live format, 2026-09-25).
        // A narrow terminal wraps the receipt: 「⎿  Set model to Opus 5.5 for this session only with high」 / 「     effort」
        // (60 columns, live 2026-12-01). Read on one row only, the model became 「Opus 5.5 for this session only with high」,
        // and every later automatic switch found no sibling for it. Continuation rows are indented prose under the ⎿.
        let receipt=line;
        if(native&&/Set model to /.test(line)&&!/^\s*⎿\s+Set model to /.test(line))continue;
        if(/Set model to /.test(line)&&!/(?:\beffort|\(default\))\s*$/.test(line))for(let next=index+1;next<relevant.length&&next-index<=3;next++){
          const row=relevant[next]!;
          if(!/^\s{3,}\S/.test(row)||/^\s*[⎿❯⏺>›]/.test(row))break;
          receipt+=' '+row.trim();
        }
        const set = new RegExp(`Set model to (.+?)(?:\\s+for this session only)?(?:\\s+with ${EFFORT} effort)?(?:\\s+\\(default\\))?\\s*$`).exec(receipt.replace(/\s+/g,' '));
        const modelPattern=`((?:Opus|Sonnet|Haiku|Fable)\\s\\d+(?:\\.\\d+)?(?:\\s\\(1M context\\))?)(?:\\s+with ${EFFORT} effort)?`;
        const banner = new RegExp(`^[\\s▝▜█▀▐▛▌▘╭╰│├─]*${modelPattern}\\s+·\\s+(?:Claude\\b|API Usage Billing\\s*$)`).exec(line);
        // A narrow Claude Code 2.1.332 terminal puts the plan name on the
        // next row. Require both native neighbours and the banner artwork.
        const stacked=/^\s*Claude Code v\d+\.\d+\.\d+\s*$/.test(relevant[index-1]??'')
          &&/^\s*[▝▜█▀▐▛▌▘]+\s+(?:Claude\b|API Usage Billing\b).*$/.test(relevant[index+1]??'')
          ?new RegExp(`^\\s*[▝▜█▀▐▛▌▘]+\\s+${modelPattern}\\s*$`).exec(line):null;
        const observed=set??banner??stacked;
        if (observed) {
          info.model=observed[1]!.trim();
          const wrapped=set&&/^\s*⎿\s+Set model to .+ for this session only\s*$/.test(line)
            ?new RegExp(`^\\s+with ${EFFORT} effort\\s*$`).exec(relevant[index+1]??'')?.[1]:undefined;
          const effort=observed[2]??wrapped;
          if(effort&&!info.effort)info.effort=effort;
        }
      }
    }
    if (info.model && info.effort) break;
  }
  return info;
}

/** Buttons open the CLI's own picker; the choice is made in the terminal with the key row. */
export const WORKROOM_MODEL_COMMANDS: Record<AiTerminalAgent, {command: string; label: string}[]> = {
  claude: [{command: '/model', label: '모델 변경'}, {command: '/effort', label: '에포트 변경'}],
  codex: [{command: '/model', label: '모델·에포트 변경'}],
  hermes: [{command: '/model', label: '모델·계정 변경'}, {command: '/reasoning', label: '에포트 변경'}],
  agy: [],
  // A generic agent CLI (src/genericAgentCli.ts): no command of its own is listed — the person types its own.
  ...genericAgentCliRecord(() => []),
};

/**
 * The live CLI's own memory command. Typing it into the running session is better than drafting a
 * prompt: the agent that holds the conversation writes the memory, while the app's 「지금 저장」 runs a
 * separate process that only sees git plus injected session records. Codex and Antigravity have no
 * such command, so those keep the draft path instead of typing something that would not run.
 */
export const WORKROOM_MEMORY_COMMANDS: Record<AiTerminalAgent, string | null> = {
  claude: '/remember-session',
  codex: '$remember-session',
  hermes: '/remember_session',
  agy: null,
  ...genericAgentCliRecord(() => null),
};

export function workroomMemoryCommand(agent: AiTerminalAgent): string | null {
  const command = WORKROOM_MEMORY_COMMANDS[agent] ?? null;
  return command !== null && isWorkroomPaletteCommand(command, agent) ? command : null;
}

export interface SlashCommand {command: string; description: string}
/**
 * The unfinished-work skill (`agentstoz-unfinished-work`, installed globally by the invocation installer)
 * is read-only: it reviews long-term memory and only drafts improvement instructions for the person to pick.
 * Hermes registers a slash command for every skill under <HERMES_HOME>/skills by its frontmatter name;
 * agy supports skill slash commands when the skill is present in its CLI home. Claude's entry sits after /agents because Enter on a typed prefix runs the
 * first match, and `/agent` must keep meaning /agents.
 */
const UNFINISHED_WORK_DESCRIPTION = '장기기억으로 미처리 업무 조회';
export const WORKROOM_SLASH_COMMANDS: Record<AiTerminalAgent, SlashCommand[]> = {
  claude: [
    {command: '/remember-session', description: '이 프로젝트의 기억 스킬 실행'},
    {command: '/model', description: '모델 변경'},
    {command: '/effort', description: '에포트(추론 강도) 변경'},
    {command: '/context', description: '컨텍스트 사용량 보기'},
    {command: '/usage', description: '사용량·한도'},
    {command: '/compact', description: '대화를 요약해 컨텍스트 줄이기'},
    {command: '/clear', description: '새 대화로 비우기'},
    {command: '/resume', description: '이전 대화 이어가기'},
    {command: '/status', description: '상태'},
    {command: '/agents', description: '에이전트'},
    {command: '/agentstoz-unfinished-work', description: UNFINISHED_WORK_DESCRIPTION},
    {command: '/mcp', description: 'MCP 서버'},
    {command: '/permissions', description: '권한'},
    {command: '/help', description: '도움말'},
  ],
  codex: [
    {command: '$remember-session', description: '이 프로젝트의 기억 스킬 실행'},
    {command: '$agentstoz-unfinished-work', description: UNFINISHED_WORK_DESCRIPTION},
    {command: '/model', description: '모델·에포트 변경'},
    {command: '/status', description: '세션 상태·사용량'},
    {command: '/compact', description: '대화를 요약해 컨텍스트 줄이기'},
    {command: '/new', description: '새 대화'},
    {command: '/diff', description: '변경 내용 보기'},
    {command: '/review', description: '변경 리뷰'},
    {command: '/approvals', description: '승인 모드'},
    {command: '/mcp', description: 'MCP 서버'},
    {command: '/init', description: 'AGENTS.md 만들기'},
  ],
  hermes: [
    {command: '/help', description: '도움말'},
    {command: '/new', description: '새 대화'},
    {command: '/omh-model', description: '모델'},
    {command: '/omh-status', description: '상태'},
    {command: '/agentstoz-unfinished-work', description: UNFINISHED_WORK_DESCRIPTION},
  ],
  agy: [
    {command: '/help', description: '도움말'},
    {command: '/clear', description: '새 대화로 비우기'},
    {command: '/agentstoz-unfinished-work', description: UNFINISHED_WORK_DESCRIPTION},
  ],
  ...genericAgentCliRecord(() => []),
};

export function isWorkroomNewConversationCommand(command:string):boolean {
  return /^\/(?:clear|new)$/i.test(command);
}

/** A leading CLI `/token` or Codex skill `$token` before the cursor. */
export function slashCommandQuery(value: string, cursor = value.length): string | null {
  const m = /^\s*[/$]([A-Za-z0-9:_-]*)$/.exec(value.slice(0, cursor));
  return m ? m[1]! : null;
}

export function slashCommandCandidates(agent: AiTerminalAgent, value: string, cursor = value.length): SlashCommand[] {
  const query = slashCommandQuery(value, cursor);
  if (query === null) return [];
  const q = query.toLowerCase();
  const prefix=value.trimStart()[0];
  return WORKROOM_SLASH_COMMANDS[agent].filter(c => c.command[0]===prefix&&c.command.slice(1).toLowerCase().startsWith(q));
}

// Favorites belong to the CLI, not the project: /model means the same everywhere.
const FAVORITES_KEY = 'portmanager-workroom-slash-favorites';
const MAX_FAVORITES = 12;
export const DEFAULT_SLASH_FAVORITES: Record<AiTerminalAgent, string[]> = {
  claude: ['/model', '/effort', '/context', '/compact'],
  codex: ['/model', '/status', '/compact'],
  hermes: [],
  agy: [],
  ...genericAgentCliRecord(() => []),
};
type Store = Pick<Storage, 'getItem' | 'setItem'> | null | undefined;

/** One command token: it is typed into a CLI, so no spaces, control characters or paths. */
export function isValidSlashCommand(value: string): boolean {
  return /^\/[A-Za-z0-9][A-Za-z0-9:_-]{0,39}$/.test(value);
}
/** Codex invokes a project skill with `$`, while Claude uses `/`. */
export function isWorkroomPaletteCommand(value:string,agent:AiTerminalAgent):boolean {
  return isValidSlashCommand(value)||agent==='codex'&&/^\$[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(value);
}

function readAll(store: Store): Partial<Record<AiTerminalAgent, string[]>> | null {
  try {
    const raw = store?.getItem(FAVORITES_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
}

export function readSlashFavorites(store: Store, agent: AiTerminalAgent): string[] {
  const saved = readAll(store)?.[agent];
  if (!Array.isArray(saved)) return [...DEFAULT_SLASH_FAVORITES[agent]];
  return [...new Set(saved.filter((c): c is string => typeof c === 'string' && isWorkroomPaletteCommand(c,agent)))].slice(0, MAX_FAVORITES);
}

export function toggleSlashFavorite(store: Store, agent: AiTerminalAgent, command: string): string[] {
  if (!isWorkroomPaletteCommand(command,agent)) return readSlashFavorites(store, agent);
  const current = readSlashFavorites(store, agent);
  const next = current.includes(command) ? current.filter(c => c !== command) : [...current, command].slice(-MAX_FAVORITES);
  try { store?.setItem(FAVORITES_KEY, JSON.stringify({...(readAll(store) ?? {}), [agent]: next})); } catch { /* Private browsing refuses the write. */ }
  return next;
}
