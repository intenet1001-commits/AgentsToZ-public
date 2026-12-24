import type {DesktopPickerSelection} from './computerUseEffortProtocol';

export const CODEX_EFFORT_APP = 'com.openai.codex';
export const CLAUDE_EFFORT_APP = 'com.anthropic.claudefordesktop';
/** 2026-12-14 (v4383·v4385 real runs): the 노력 submenu opens over Claude's sidebar. A click near its left edge went
 *  through to the sidebar (it folded 「고정됨」) and closed the picker with no pick, 3 of 3; clicks in the middle or right
 *  side of the level's row picked it, 3 of 3. Arrow keys were not the cause. */
export const CLAUDE_EFFORT_SUBMENU = 'The 노력 levels open in a submenu that lies over the sidebar: click the middle or right side of the level\'s row, never near the submenu\'s left edge (that click falls through to the sidebar and closes the picker with no pick). If the picker closed without the pick, open it again and click the row\'s right side.';
/** 2026-12-14 (v4387 real run, s4387-bnd-cx-verify-01): with only the effort-only guidance, a click on a dot of Codex's effort
 *  slider changed nothing (the host has known this since v4363 and accepts select-effort arrow keys); one ArrowRight moved it
 *  Light→Medium at once. The guidance now says so up front. v4389 (s4389-bnd-cxauto-raise-01): a key without option.effort was
 *  refused (nothing pressed); with option.effort "High" it moved Medium→High. */
export const CODEX_EFFORT_SLIDER = 'Codex\'s effort control is a slider that ignores clicks on its dots: after opening it, press ArrowRight (higher) or ArrowLeft (lower) once per level toward the requested effort with selectionAction select-effort and option.effort set to the requested level on every key, even when the key lands on a level in between (requested Light: Light on each ArrowLeft), observe after each key, then close it with Escape (dismiss-picker).';
export const AUTOMATIC_DESKTOP_MODEL_APPS: readonly string[] = [CODEX_EFFORT_APP, CLAUDE_EFFORT_APP];
const HERMES = 'com.nousresearch.hermes';
const ANTIGRAVITY = 'com.google.antigravity';
export const ORCA_EFFORT_APP = 'com.stablyai.orca';
export const PASEO_EFFORT_APP = 'sh.paseo.desktop';
/** 2026-12-14 (v4391 real run): a helper's two clicks on Paseo's 「Medium」 thinking option came back dispatched-unverified and
 *  nothing opened: Paseo's composer pickers do not answer an Accessibility press. Control's real pointer (pointer:true) is the
 *  same left click a person makes; the target is in front for every effort click, and Control refuses it while the person
 *  uses the mouse. */
export const PASEO_EFFORT_POINTER = 'Paseo\'s composer pickers do not open on an Accessibility press: send every click on them with pointer:true (Control\'s real pointer; Paseo is in front, and Control refuses it while the person uses the mouse).';
const PASEO = PASEO_EFFORT_APP;

/** These desktop pickers can reuse the last selection as the default for new chats. Orca is not here (owner decision
 *  2026-12-05, 「변형 A」): its picker has no session-only label and always saves the new-chat default, so the host's scope
 *  fence (src/effortScopeFence.ts) checks that only our cell changed and reports it instead. */
/**
 * Whether a commit click needs the option's own conversation-only label. Claude Desktop does not once the host has the scope
 * fence (owner decision 2026-12-14 「울타리 붙여 허용」): measured on v4379, a Code composer pick stays in that conversation —
 * the session file and its own cache row change, `~/.claude/settings.json` and the new-session picker do not — and the
 * fence hashes `~/.claude/settings.json` before the first click and stops the conversation if it changed. Antigravity is
 * not measured and keeps the label.
 */
export function desktopPickerNeedsSessionOnlyLabel(bundleId:string,fenced=false):boolean {
  return bundleId===CLAUDE_EFFORT_APP?!fenced:bundleId===ANTIGRAVITY;
}
export const DESKTOP_SESSION_ONLY_LABELS = ['This conversation only','This session only','이 대화에서만','이 세션에서만'] as const;

const MODEL_VENDOR = [
  [/^(?:claude[- ]|opus\b|sonnet\b|haiku\b|fable\b)/i, 'anthropic'],
  [/^gemini[- .]/i, 'google'],
  [/^gpt[- ]oss\b/i, 'openai'],
] as const;

function vendor(model: string): string | undefined {
  return MODEL_VENDOR.find(([pattern]) => pattern.test(model))?.[1];
}

/**
 * The providers each app's model picker can show, keyed by the app's own provider id, with the label its screen shows for
 * that same provider. The request (the asking AI), the screen report and the clicked option may each spell one provider
 * either way and in any case: Paseo's agent with provider id `claude` shows 「Claude」 (a real Paseo run held
 * `provider-unconfirmed` on exactly that, 2026-12-12). Only an app's own id and label are listed, never a vendor's name for
 * another provider: Paseo's OpenCode and Hermes's OpenRouter also serve Claude models, and they are not `claude`/`anthropic`.
 * A name that is in no row compares as itself, ignoring case and spacing only.
 *
 * Sources (read 2026-12-13): Paseo `@getpaseo/protocol` provider-manifest.js `AGENT_PROVIDER_DEFINITIONS` (id, label);
 * Hermes `hermes_cli/auth.py` `_REGISTRY_ROWS` (every built-in id and display name of the installed Hermes, plus
 * `openrouter`, which its key-prefix table names); Orca's chats are `claude` or `codex` (see computerUseEffort.ts
 * ORCA_REPORT) and their visible names differ from the ids only in case.
 */
const DESKTOP_PROVIDER_NAMES: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  [CODEX_EFFORT_APP]: {openai: ['OpenAI']},
  [CLAUDE_EFFORT_APP]: {anthropic: ['Anthropic']},
  [ANTIGRAVITY]: {google: ['Google']},
  [HERMES]: {
    anthropic: ['Anthropic'], 'openai-codex': ['OpenAI Codex'], 'openai-api': ['OpenAI API'], nous: ['Nous Portal'],
    openrouter: ['OpenRouter'], copilot: ['GitHub Copilot'], gemini: ['Google AI Studio'], vertex: ['Google Vertex AI'],
    bedrock: ['AWS Bedrock'], deepseek: ['DeepSeek'], xai: ['xAI'], 'opencode-zen': ['OpenCode Zen'], 'opencode-go': ['OpenCode Go'],
    'xai-oauth': ['xAI Grok OAuth (SuperGrok / Premium+)'], 'qwen-oauth': ['Qwen OAuth'], lmstudio: ['LM Studio'],
    'copilot-acp': ['GitHub Copilot ACP'], zai: ['Z.AI / GLM'], 'kimi-coding': ['Kimi / Moonshot'], 'kimi-coding-cn': ['Kimi / Moonshot (China)'],
    stepfun: ['StepFun Step Plan'], arcee: ['Arcee AI'], gmi: ['GMI Cloud'], actual: ['Actual Computer'], minimax: ['MiniMax'],
    'minimax-oauth': ['MiniMax (OAuth · minimax.io)'], alibaba: ['Qwen Cloud'], 'alibaba-coding-plan': ['Alibaba Cloud (Coding Plan)'],
    'minimax-cn': ['MiniMax (China)'], nvidia: ['NVIDIA NIM'], 'ai-gateway': ['Vercel AI Gateway'], kilocode: ['Kilo Code'],
    huggingface: ['Hugging Face'], xiaomi: ['Xiaomi MiMo'], 'tencent-tokenhub': ['Tencent TokenHub'], 'tencent-tokenplan': ['Tencent TokenPlan'],
    'ollama-cloud': ['Ollama Cloud'], 'azure-foundry': ['Azure Foundry'],
  },
  [ORCA_EFFORT_APP]: {claude: [], codex: []},
  [PASEO]: {claude: ['Claude'], codex: ['Codex'], copilot: ['Copilot'], opencode: ['OpenCode'], pi: ['Pi'], omp: ['Oh My Pi']},
};

/** The apps whose picker can hold another vendor's provider, so the request has to name it (`selection.provider`). */
export const DESKTOP_PROVIDER_REQUIRED_APPS: readonly string[] = [HERMES, ORCA_EFFORT_APP, PASEO];

const providerKey = (text: string) => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * One provider name, as the request, the screen or a picker option spelled it, as this app's provider id. An id or label
 * from the app's row gives that row's id; any other name gives itself in lower case, so it matches only the same name.
 */
export function desktopProviderId(bundleId: string, name: string | undefined): string | undefined {
  if (typeof name !== 'string') return undefined;
  const key = providerKey(name);
  if (!key) return undefined;
  for (const [id, labels] of Object.entries(DESKTOP_PROVIDER_NAMES[bundleId] ?? {})) {
    if (providerKey(id) === key || labels.some(label => providerKey(label) === key)) return id;
  }
  return key;
}

/**
 * A provider name with no app beside it (a helper's report or clicked option — the MCP request does not carry the app):
 * a name that is the id or label of exactly one provider id across every app's row becomes that id (Hermes 「OpenAI Codex」
 * → `openai-codex`, Paseo 「Oh My Pi」 → `omp`); any other name gives itself in lower case. The host then compares it with
 * the task's own app id, so a label of one app's provider can only match the same id: no row lists another company's name,
 * and 「Anthropic」 stays `anthropic`, never Paseo's `claude`.
 */
export function desktopProviderIdAnyApp(name: string | undefined): string | undefined {
  if (typeof name !== 'string') return undefined;
  const key = providerKey(name);
  if (!key) return undefined;
  const ids = new Set<string>();
  for (const row of Object.values(DESKTOP_PROVIDER_NAMES)) {
    for (const [id, labels] of Object.entries(row)) {
      if (providerKey(id) === key || labels.some(label => providerKey(label) === key)) ids.add(id);
    }
  }
  return ids.size === 1 ? [...ids][0] : key;
}

/** A Paseo provider as its daemon names it (`claude`, `codex`, …), from the id or the label Paseo shows (「Claude」). */
export function paseoProviderId(name: string): string | undefined {
  return desktopProviderId(PASEO, name);
}

/** Whether two spellings name the same provider in this app. Two missing names are not a match. */
export function sameDesktopProvider(bundleId: string, a: string | undefined, b: string | undefined): boolean {
  const left = desktopProviderId(bundleId, a);
  return left !== undefined && left === desktopProviderId(bundleId, b);
}

export function desktopModelProvider(bundleId: string, model: string, observed?: string): string | undefined {
  const shown = desktopProviderId(bundleId, observed);
  if (bundleId === CODEX_EFFORT_APP) return 'openai';
  if (DESKTOP_PROVIDER_REQUIRED_APPS.includes(bundleId)) return shown;
  if (bundleId === CLAUDE_EFFORT_APP) return vendor(model) === 'anthropic' && (!shown || shown === 'anthropic') ? 'anthropic' : undefined;
  // Google serves its own and its partner models from this same app account.
  if (bundleId === ANTIGRAVITY) return vendor(model) && (!shown || shown === 'google') ? 'google' : undefined;
  return undefined;
}

export function desktopSelectionProvider(bundleId: string, selection: DesktopPickerSelection): string | undefined {
  const modelVendor = vendor(selection.modelId);
  const requested = desktopProviderId(bundleId, selection.provider);
  if (bundleId === CODEX_EFFORT_APP) return !requested || requested === 'openai' ? 'openai' : undefined;
  if (bundleId === CLAUDE_EFFORT_APP) return modelVendor === 'anthropic' && (!requested || requested === 'anthropic') ? 'anthropic' : undefined;
  if (DESKTOP_PROVIDER_REQUIRED_APPS.includes(bundleId)) return requested;
  if (bundleId === ANTIGRAVITY) {
    // The app's Orchestrator has no independent reasoning level.
    return modelVendor && (!requested || requested === 'google') ? 'google' : undefined;
  }
  return undefined;
}

/**
 * The selection as the host keeps it: its provider written as the app's provider id, so the task the helper reads, the
 * screen comparison and the option it echoes back all use one spelling.
 */
export function desktopSelectionWithProviderId<T extends {provider?: unknown}>(bundleId: string, selection: T): T {
  if (typeof selection.provider !== 'string') return selection;
  const id = desktopProviderId(bundleId, selection.provider);
  return id ? {...selection, provider: id} : selection;
}

export function desktopSelectionGuide(bundleId: string, fenced = false): string {
  if (bundleId === CLAUDE_EFFORT_APP && fenced) return 'Claude Code Desktop keeps a composer pick in that conversation (the 「모델: …」 picker, then 노력 for the effort). AgentsToZ reads ~/.claude/settings.json before the first click and stops this conversation if it changed, so a conversation-only label is not needed: give the option with scope=conversation. '+CLAUDE_EFFORT_SUBMENU+' If a valid option opens a confirmation dialog, report confirmationModel and keep “Do not ask again” off.';
  if (bundleId === CLAUDE_EFFORT_APP) return 'Claude Code Desktop can reuse its last pick for new sessions. Select only an explicitly session-only option (scopeLabel), otherwise hold scope-unconfirmed. If a valid option opens a confirmation dialog, report confirmationModel and keep “Do not ask again” off.';
  if (bundleId === HERMES) return 'In Hermes use the Model and Effort pop-ups under the named conversation’s composer (separate selectors: select-model, select-effort); keep the exact active provider. Hermes sends the pick to that session, and also remembers it as that model’s effort for new chats; report that once. A model pick loads that model’s remembered effort, so read the Effort label again and pick an effort only if it differs. Hermes refuses picks while the conversation is answering (notice 「Model option update failed」, the check stays put): pick only after the reply ends; after that notice, observe and pick again once the reply has ended. Never open Settings or change profile defaults, presets or another chat.';
  if (bundleId === ANTIGRAVITY) return 'Antigravity’s composer picker can update the default for new chats. “Applies to messages sent after this turn” does not establish scope. Select only an explicitly conversation-only option (scopeLabel), otherwise hold scope-unconfirmed.';
  if (bundleId === ORCA_EFFORT_APP) return 'Orca structured chat: use the model and effort pickers under the composer for this conversation (never type /model or /effort). Orca also saves the pick as the new-chat default; AgentsToZ checks and reports that change, so do not hold for it. For effort only, open only the effort picker. In a terminal-type Orca chat never use Orca’s pickers (they type /effort <level>, which saves the CLI default); use the CLI’s own session-only keys, or hold scope-unconfirmed if you cannot tell the two apart.';
  if (bundleId === PASEO) return 'In Paseo use the existing agent chat composer’s Select model and Select thinking option. Keep this agent’s current provider. Account and provider settings do not select a model for this chat. '+PASEO_EFFORT_POINTER;
  return 'In Codex use the model and effort controls in the existing conversation composer. The host binds the conversation to its local Codex turn records. '+CODEX_EFFORT_SLIDER;
}

/** Paseo's provider id ("claude") and the visible label a person or AI names it by ("Claude", "Claude Code") are the same
 *  provider; nothing else is (another vendor, an empty value). */
/** Used where Paseo's selection provider is compared (src/computerUseEffort.ts). */
export function paseoProviderMatches(observed:string|undefined,selected:string|undefined):boolean{
  const norm=(value:string|undefined)=>(value??'').toLowerCase().replace(/[^a-z0-9]/g,'');
  const a=norm(observed),b=norm(selected);
  if(!a||!b)return false;
  const aliases:Record<string,readonly string[]>={claude:['claude','claudecode'],codex:['codex','openaicodex']};
  const of=(value:string)=>Object.entries(aliases).find(([,names])=>names.includes(value))?.[0]??value;
  return of(a)===of(b);
}
