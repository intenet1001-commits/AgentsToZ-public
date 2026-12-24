import {HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED} from './hermesExternalVariants';
import {hermesProviderReadiness, hermesProviderRefusal, type HermesProviderReadiness, type HermesProviderState} from './hermesProviderCredentials';
import {HERMES_VARIANT_PROVIDER, type HermesVariant} from './hermesVariants';

/**
 * 「Hermes 로그인」 (사용자 요청 2026-12-20: 「온보딩 프로세스에 헤르메스의 코덱스,클로드,안티그래비디도 잘 오오스 되게 해줘야겠네」,
 * after Hermes · Codex started into 「No Codex credentials stored. Run `hermes auth add openai-codex --type oauth`」).
 *
 * One row per Hermes variant: does this Mac's Hermes — the same CLI and the same HERMES_HOME the app launches Hermes
 * with — have a usable credential for the variant's provider (src/hermesProviderCredentials.ts: provider names and status
 * words only), and a one-click sign-in that opens a visible Terminal running Hermes's own OAuth command:
 *
 *     hermes auth add anthropic --type oauth       (Claude: Hermes's Anthropic PKCE sign-in in the browser)
 *     hermes auth add openai-codex --type oauth    (Codex: Hermes's default device-code sign-in)
 *
 * The **person** finishes the sign-in in their browser / on the device-code page and in that Terminal. The app never
 * reads that Terminal, never types into it, and never sees, stores, prints or passes a token, code or URL: it only reads
 * `hermes auth list` again afterwards. Antigravity has no Hermes sign-in (see src/hermesExternalVariants.ts) and is
 * shown off with that reason, never faked with another Google route.
 *
 * Browser-safe: the host (api-server.ts) builds the Terminal command from {@link hermesSignInArgs}; this module only
 * names the rows and their states.
 */
export const HERMES_SIGN_IN_PATH = '/api/agent-runtime/hermes-sign-in';
export const HERMES_SIGN_IN_VARIANTS = ['claude', 'codex', 'antigravity'] as const;
export type HermesSignInVariant = (typeof HERMES_SIGN_IN_VARIANTS)[number];
export const parseHermesSignInVariant = (value: unknown): HermesSignInVariant | null =>
  typeof value === 'string' && (HERMES_SIGN_IN_VARIANTS as readonly string[]).includes(value) ? value as HermesSignInVariant : null;

/** The fixed argv after the `hermes` executable. Nothing from a caller is ever added: no label, no flag, no value. */
export function hermesSignInArgs(variant: HermesSignInVariant): string[] | null {
  if (variant === 'antigravity') return null;
  return ['auth', 'add', HERMES_VARIANT_PROVIDER[variant], '--type', 'oauth'];
}

/**
 * One shell line for the visible Terminal. The Terminal's login shell may export another HERMES_HOME than the app's own
 * environment; the line pins the app's (or clears it when the app has none, so Hermes resolves its default home and
 * sticky profile exactly as `hermes auth list` does from the app), so the sign-in lands where the check and the launch
 * look. The closing note is plain text; nothing is read back from the window.
 */
export function hermesSignInShellCommand(variant: HermesSignInVariant, executable: string, hermesHome: string | undefined): string {
  const args = hermesSignInArgs(variant);
  if (!args) throw new Error(HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED);
  if (!executable.startsWith('/') || /[\0\n\r]/.test(executable)) throw new Error('Hermes CLI 경로를 확인하지 못했습니다.');
  if (hermesHome !== undefined && (!hermesHome.startsWith('/') || /[\0\n\r]/.test(hermesHome))) throw new Error('Hermes 홈 폴더 경로를 확인하지 못했습니다.');
  const home = hermesHome ? `env HERMES_HOME=${shellQuote(hermesHome)}` : 'env -u HERMES_HOME';
  return `${home} ${[executable, ...args].map(shellQuote).join(' ')}; echo; echo ${shellQuote(HERMES_SIGN_IN_TERMINAL_DONE)}`;
}
export const HERMES_SIGN_IN_TERMINAL_DONE = '끝났으면 이 창을 닫고 아젠투지의 「Hermes 로그인」에서 「다시 확인」을 누르세요.';
const shellQuote = (part: string) => /^[A-Za-z0-9_@%+=:,./-]+$/.test(part) ? part : `'${part.replace(/'/g, `'\\''`)}'`;

/** What a row shows. `unknown`: Hermes could not be asked (no CLI, a timeout) — the row offers its sign-in anyway. */
export type HermesSignInState = HermesProviderReadiness | 'unsupported' | 'unknown';
export interface HermesSignInItem {
  variant: HermesSignInVariant;
  label: string;
  provider?: string;
  state: HermesSignInState;
  /** Why the row is not ready, in words a person can act on. */
  reason?: string;
  /** True when the one-click sign-in applies on this device. */
  canSignIn: boolean;
}
export interface HermesSignInView {
  items: HermesSignInItem[];
  /** False when this Mac's Hermes could not be asked at all. */
  checked: boolean;
  /** The sign-in Terminal opens on macOS only; elsewhere the row shows the command for the person to run. */
  terminal: boolean;
}

const LABELS: Readonly<Record<HermesSignInVariant, string>> = {claude: 'Hermes · Claude', codex: 'Hermes · Codex', antigravity: 'Hermes · Antigravity'};
export const HERMES_SIGN_IN_STATE_LABEL: Readonly<Record<HermesSignInState, string>> = {
  usable: '로그인됨', 'needs-sign-in': '다시 로그인 필요', limited: '사용 한도 대기', missing: '로그인 필요',
  unsupported: 'Hermes에서 지원 안 함', unknown: '확인 못 함',
};
/** The command a person runs themselves where the Terminal cannot be opened for them (Windows, Linux). */
export const hermesSignInManualCommand = (variant: HermesSignInVariant): string | null => {
  const args = hermesSignInArgs(variant);
  return args ? ['hermes', ...args].join(' ') : null;
};

export function hermesSignInItems(states: ReadonlyMap<string, HermesProviderState> | null, options: {terminal: boolean}): HermesSignInView {
  const items = HERMES_SIGN_IN_VARIANTS.map((variant): HermesSignInItem => {
    const label = LABELS[variant];
    if (variant === 'antigravity') return {variant, label, state: 'unsupported', reason: HERMES_EXTERNAL_ANTIGRAVITY_UNSUPPORTED, canSignIn: false};
    const provider = HERMES_VARIANT_PROVIDER[variant as HermesVariant];
    if (!states) return {variant, label, provider, state: 'unknown', reason: '이 Mac의 Hermes에 로그인 상태를 묻지 못했습니다(Hermes CLI가 없거나 응답이 늦음). 로그인은 그대로 할 수 있습니다.', canSignIn: options.terminal};
    const state = hermesProviderReadiness(states, provider);
    const reason = hermesProviderRefusal(provider, state);
    return {variant, label, provider, state, ...(reason ? {reason} : {}), canSignIn: options.terminal};
  });
  return {items, checked: states !== null, terminal: options.terminal};
}

const STATES = new Set<string>(Object.keys(HERMES_SIGN_IN_STATE_LABEL));
/** Local data, still normalized: a malformed or older answer never reaches the rows as something it is not. */
export function normalizeHermesSignInView(value: unknown): HermesSignInView {
  const raw = (value ?? {}) as {items?: unknown; checked?: unknown; terminal?: unknown};
  const terminal = raw.terminal === true;
  const items = (Array.isArray(raw.items) ? raw.items : []).flatMap((entry): HermesSignInItem[] => {
    const item = (entry ?? {}) as Record<string, unknown>;
    const variant = parseHermesSignInVariant(item.variant);
    if (!variant || typeof item.state !== 'string' || !STATES.has(item.state)) return [];
    const state = item.state as HermesSignInState;
    const reason = typeof item.reason === 'string' && item.reason.length <= 600 ? item.reason : undefined;
    return [{variant, label: LABELS[variant], ...(variant !== 'antigravity' ? {provider: HERMES_VARIANT_PROVIDER[variant]} : {}), state,
      ...(reason ? {reason} : {}), canSignIn: variant !== 'antigravity' && terminal && item.canSignIn === true}];
  });
  const known = new Set(items.map(item => item.variant));
  const fallback = hermesSignInItems(null, {terminal}).items.filter(item => !known.has(item.variant));
  return {items: [...items, ...fallback].sort((a, b) => HERMES_SIGN_IN_VARIANTS.indexOf(a.variant) - HERMES_SIGN_IN_VARIANTS.indexOf(b.variant)),
    checked: raw.checked === true, terminal};
}

/** After a sign-in Terminal opened, the row is read again every few seconds until it is usable or this long has passed. */
export const HERMES_SIGN_IN_POLL_MS = 4_000;
export const HERMES_SIGN_IN_POLL_LIMIT_MS = 10 * 60_000;
