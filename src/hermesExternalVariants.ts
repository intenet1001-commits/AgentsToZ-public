import {HERMES_VARIANT_PROVIDER, hermesVariantModel, launchChoiceLabel, parseHermesVariant, type HermesVariant} from './hermesVariants';
import type {AiTerminalLaunchModel} from './workroomTeamInstruction';
import {HERMES_SIGN_IN_WHERE, hermesProviderReadiness, hermesProviderRefusal, type HermesProviderState} from './hermesProviderCredentials';

/**
 * 「외부 터미널」·「외부 공급자 앱」의 Hermes 실행 종류 (사용자 요청 2026-12-20: 「외부 터미널이나 외부앱을 열때 헤르메스는
 * 클로드코드,코덱스,안티그래비티 를 선택할수있는 기능을 넣어줘」). The Workroom picker's own items (src/hermesVariants.ts) plus
 * 「기본」 and 「Antigravity」, judged per surface:
 *
 * - `terminal` (iTerm·Terminal·cmux·Herdr·Orca and the Workroom when the header picks it): Claude and Codex start
 *   `hermes chat -m <model> --provider <provider>` — the same preset and the same argv the Workroom start builds
 *   (aiTerminalLaunchArgs), behind the same credential check (src/hermesProviderCredentials.ts, names only).
 * - `app` (Hermes Desktop): the app takes no model or provider at launch. Measured on Hermes.app (2026-12-20): its
 *   electron-main reads no model/provider environment variable or argument, and its `hermes://` deep links route to
 *   screens, never to a model. Only 「기본」 applies; the others are shown off with that reason, never faked.
 * - `antigravity`: the installed Hermes CLI has no provider that uses the Antigravity account or its models. Checked
 *   against Hermes v1.0.7 (2026-12-20): `hermes auth add` has OAuth for anthropic, openai-codex, nous, xai-oauth,
 *   qwen-oauth and minimax-oauth only; Google lives in the separate official `google` plugin (not bundled, not installed
 *   on this Mac), whose `google-ai-ultra` sign-in needs a Google AI Ultra subscription and draws an allowance Hermes's
 *   own docs call "separate from AI Studio and Antigravity", and whose `gemini` provider is an API key. Neither is the
 *   Antigravity sign-in, so it is offered nowhere until Hermes ships one; agy itself has its own buttons.
 *
 * Browser-safe: the argv is built host-side (src/hermesExternalLaunch.ts). This module only names and judges the choice.
 */
export const HERMES_EXTERNAL_VARIANTS = ['default', 'claude', 'codex', 'antigravity'] as const;
export type HermesExternalVariant = (typeof HERMES_EXTERNAL_VARIANTS)[number];
export const HERMES_EXTERNAL_SURFACES = ['terminal', 'app'] as const;
export type HermesExternalSurface = (typeof HERMES_EXTERNAL_SURFACES)[number];

export function parseHermesExternalVariant(value: unknown): HermesExternalVariant | null {
  return typeof value === 'string' && (HERMES_EXTERNAL_VARIANTS as readonly string[]).includes(value) ? value as HermesExternalVariant : null;
}
/** The Workroom variant this item launches as, or null for 「기본」 and the unsupported Antigravity. */
export const hermesExternalWorkroomVariant = (variant: HermesExternalVariant): HermesVariant | null => parseHermesVariant(variant);

export const HERMES_EXTERNAL_DEFAULT_LABEL = 'Hermes · 기본';
/** The Workroom picker's own names for Claude and Codex (launchChoiceLabel), so one item cannot read differently in two places. */
export function hermesExternalVariantLabel(variant: HermesExternalVariant): string {
  if (variant === 'default') return HERMES_EXTERNAL_DEFAULT_LABEL;
  if (variant === 'antigravity') return 'Hermes · Antigravity';
  return launchChoiceLabel(`hermes:${variant}`);
}
/** The short tag a launch button adds when the choice is not 「기본」. */
export const hermesExternalVariantTag = (variant: HermesExternalVariant): string | null =>
  variant === 'default' ? null : variant === 'claude' ? 'Claude' : variant === 'codex' ? 'Codex' : 'Antigravity';

export const HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED = '이 Mac의 Hermes CLI에는 Antigravity(Google) 계정·모델을 쓰는 provider가 없습니다(hermes auth 목록에 없음). Hermes의 Google 플러그인(google-ai-ultra)은 Google AI Ultra 구독 전용 별도 로그인이라 Antigravity가 아닙니다. Antigravity는 agy 버튼이나 Antigravity 앱으로 여세요.';
/** The menu's one-line note for Antigravity; the full reason stays the host's refusal and the item's tooltip. */
export const HERMES_EXTERNAL_ANTIGRAVITY_MENU_NOTE = 'Hermes CLI에 Antigravity 계정용 provider가 없습니다. agy 버튼을 쓰세요.';
/** What an off item says inside the menu: short for Antigravity (its full reason is five lines), the reason itself otherwise. */
export const hermesExternalVariantMenuNote = (item: Pick<HermesExternalVariantItem, 'variant' | 'reason'>): string =>
  item.variant === 'antigravity' ? HERMES_EXTERNAL_ANTIGRAVITY_MENU_NOTE : item.reason ?? '';
export const HERMES_EXTERNAL_APP_UNSUPPORTED = 'Hermes 앱은 실행할 때 모델·provider를 받지 않습니다. 앱은 현재 Hermes 설정으로 열리며, 모델은 앱 안에서 바꿉니다.';
export const HERMES_EXTERNAL_WINDOWS_UNSUPPORTED = 'Windows 외부 터미널은 아직 Hermes 실행 종류를 받지 않습니다. 워크룸에서 Hermes · Claude/Codex를 고르세요.';
/**
 * Why Claude/Codex is off for want of a usable credential. With the provider's state (src/hermesProviderCredentials.ts,
 * status words only) the reason says which: no login, every login signed out, or every login waiting on its limit.
 */
export const hermesExternalMissingCredential = (provider: string, state?: HermesProviderState | 'missing') => state && state !== 'usable'
  ? hermesProviderRefusal(provider, state)!
  : `이 Mac의 Hermes에 ${provider} 자격이 없습니다. ${HERMES_SIGN_IN_WHERE}에서 로그인한 뒤 다시 확인하세요.`;

export interface HermesExternalVariantItem {
  variant: HermesExternalVariant;
  label: string;
  /** Claude/Codex only: the preset this item starts (the Workroom's, src/hermesVariants.ts). */
  model?: string;
  provider?: string;
  supported: boolean;
  /** Why an item is off, in words a person can act on. */
  reason?: string;
}

/**
 * The four items for one surface. `providers` is the provider-name set this Mac's Hermes has credentials for, or null
 * when that could not be asked — then Claude/Codex stay offered rather than hidden on a guess, as in the Workroom.
 */
export function hermesExternalVariantItems(surface: HermesExternalSurface, providers: ReadonlySet<string> | null, options: {windows?: boolean; states?: ReadonlyMap<string, HermesProviderState> | null} = {}): HermesExternalVariantItem[] {
  return HERMES_EXTERNAL_VARIANTS.map(variant => {
    const label = hermesExternalVariantLabel(variant);
    if (variant === 'default') return {variant, label, supported: true};
    if (variant === 'antigravity') return {variant, label, supported: false, reason: HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED};
    const preset = hermesVariantModel(variant), provider = HERMES_VARIANT_PROVIDER[variant];
    const base = {variant, label, model: preset.model, provider};
    if (surface === 'app') return {...base, supported: false, reason: HERMES_EXTERNAL_APP_UNSUPPORTED};
    if (options.windows) return {...base, supported: false, reason: HERMES_EXTERNAL_WINDOWS_UNSUPPORTED};
    if (providers && !providers.has(provider)) return {...base, supported: false,
      reason: hermesExternalMissingCredential(provider, options.states ? hermesProviderReadiness(options.states, provider) : undefined)};
    return {...base, supported: true};
  });
}

/**
 * The host's check before a launch (the UI already greys the item; a caller that skips the UI — MCP, an older page —
 * is checked here the same way). Returns the host-only model to start with, or null for 「기본」.
 */
export function checkHermesExternalVariant(surface: HermesExternalSurface, raw: unknown, providers: ReadonlySet<string> | null, options: {windows?: boolean; states?: ReadonlyMap<string, HermesProviderState> | null} = {}):
  {ok: true; variant: HermesExternalVariant; launchModel: AiTerminalLaunchModel | null} | {ok: false; variant: HermesExternalVariant | null; error: string} {
  if (raw === undefined || raw === null) return {ok: true, variant: 'default', launchModel: null};
  const variant = parseHermesExternalVariant(raw);
  if (!variant) return {ok: false, variant: null, error: 'Hermes 실행 종류는 default, claude, codex, antigravity 중에서 고르세요.'};
  const item = hermesExternalVariantItems(surface, providers, options).find(entry => entry.variant === variant)!;
  if (!item.supported) return {ok: false, variant, error: item.reason!};
  const workroom = hermesExternalWorkroomVariant(variant);
  return {ok: true, variant, launchModel: workroom ? hermesVariantModel(workroom) : null};
}

/**
 * agentstoz_use_open_code_app's `hermesVariant` (MCP): its external terminal locations are the two Orca terminals, its app
 * location is Hermes Desktop. One check for the MCP server, the host parser and the preflight, so all three refuse alike.
 */
export const HERMES_OPEN_CODE_APP_TERMINAL_SURFACES = ['orca-floating', 'orca-worktree'] as const;
export function hermesOpenCodeAppVariantError(agent: unknown, surface: unknown, variant: unknown): string | null {
  if (variant === undefined) return null;
  if (!parseHermesExternalVariant(variant)) return 'Hermes 실행 종류는 default, claude, codex, antigravity 중에서 고르세요.';
  if (agent !== 'hermes') return 'Hermes 실행 종류는 Hermes를 열 때만 지정합니다.';
  if (variant === 'default') return null;
  if (variant === 'antigravity') return HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED;
  if ((HERMES_OPEN_CODE_APP_TERMINAL_SURFACES as readonly unknown[]).includes(surface)) return null;
  if (surface === 'app') return HERMES_EXTERNAL_APP_UNSUPPORTED;
  if (surface === undefined) return '실행 위치(surface)를 먼저 명시하세요. Hermes · Claude/Codex는 Orca 터미널(orca-floating·orca-worktree)에서 열립니다.';
  return '이 실행 위치는 Hermes 실행 종류를 받지 않습니다(현재 Hermes 설정 그대로 열림). Hermes · Claude/Codex는 Orca 터미널에서 고르세요.';
}

/**
 * The last pick per surface, in this Mac app's localStorage (the Workroom's 「워크룸 새 세션 AI」 lives there too, so every
 * window shares it). An unreadable or unknown value is 「기본」 — never a model the person did not pick.
 */
export const hermesExternalVariantKey = (surface: HermesExternalSurface) => `agentstoz-hermes-external-variant:${surface}`;
export const HERMES_EXTERNAL_VARIANT_EVENT = 'agentstoz-hermes-external-variant';
export function readHermesExternalVariant(surface: HermesExternalSurface, storage: Pick<Storage, 'getItem'> | null | undefined = globalThis.localStorage): HermesExternalVariant {
  try { return parseHermesExternalVariant(storage?.getItem(hermesExternalVariantKey(surface))) ?? 'default'; } catch { return 'default'; }
}
export function writeHermesExternalVariant(surface: HermesExternalSurface, variant: HermesExternalVariant, storage: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined = globalThis.localStorage): void {
  if (!parseHermesExternalVariant(variant)) throw new Error('Hermes 실행 종류를 다시 고르세요.');
  try {
    if (variant === 'default') storage?.removeItem(hermesExternalVariantKey(surface)); else storage?.setItem(hermesExternalVariantKey(surface), variant);
  } catch { /* A full or blocked storage keeps the pick for this window only. */ }
  try { window.dispatchEvent(new CustomEvent(HERMES_EXTERNAL_VARIANT_EVENT, {detail: {surface, variant}})); } catch { /* no window (tests) */ }
}
/**
 * What a press does with the remembered pick: launch it when it is usable now, else refuse with the reason. A remembered
 * Claude that lost its credential is never swapped for 「기본」 behind the person's back — they pick again.
 */
export function hermesExternalPressPlan(remembered: HermesExternalVariant, items: readonly HermesExternalVariantItem[]): {launch: HermesExternalVariant} | {refused: string} {
  const item = items.find(entry => entry.variant === remembered);
  if (!item) return {launch: 'default'};
  return item.supported ? {launch: remembered} : {refused: `${item.label}: ${item.reason}`};
}
