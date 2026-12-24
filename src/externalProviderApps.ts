export const EXTERNAL_PROVIDER_APPS_PATH = '/api/agent-runtime/external-provider-apps';

export const EXTERNAL_PROVIDER_APPS = {
  omher: { label: 'omher 앱', bundleId: 'dev.ohmyhermes.omher', bundleName: 'omher.app', executable: 'omher' },
} as const;

export type ExternalProviderApp = keyof typeof EXTERNAL_PROVIDER_APPS;
/** `terminal-created`: a named agent had no terminal in the folder, so AgentsToZ made one in omher (src/omherNewTerminal.ts)
 * and omher listed it before it was opened. */
export type ExternalProviderAppLaunch = 'app-requested' | 'terminal-requested' | 'terminal-created' | 'folder-required' | 'unconfirmed';

export function parseExternalProviderApp(value: unknown): ExternalProviderApp | null {
  return typeof value === 'string' && Object.hasOwn(EXTERNAL_PROVIDER_APPS, value) ? value as ExternalProviderApp : null;
}

/**
 * omher's own agent terminals a person can ask for by name (the `cli` of `omher ls --json`). omher cannot be told from
 * outside to create a terminal — only to open an existing one (`omher://terminal/<id>`). A named agent opens that
 * agent's live terminal of the exact folder; when there is none, AgentsToZ presses omher's own New terminal launcher
 * through Accessibility (press only, no keys) and opens the terminal omher then lists. Anything it cannot do safely
 * falls back to the folder dialog's steps, with one line saying why.
 */
export const OMHER_AGENTS = ['claude', 'codex', 'omh'] as const;
export type OmherAgent = (typeof OMHER_AGENTS)[number];
/** The names omher's New terminal list shows. */
export const OMHER_AGENT_LABEL: Readonly<Record<OmherAgent, string>> = { claude: 'Claude Code', codex: 'Codex', omh: 'oh-my-hermes' };

export function parseOmherAgent(value: unknown): OmherAgent | null {
  return typeof value === 'string' && (OMHER_AGENTS as readonly string[]).includes(value) ? value as OmherAgent : null;
}

/** Why AgentsToZ did not make the agent terminal itself. The folder dialog says it in one line above its steps. */
export const OMHER_AUTO_CREATE_REASONS = [
  'folder-not-recent', 'folder-not-recent-open', 'accessibility', 'person-active', 'agent-missing', 'omher-busy', 'omher-not-ready', 'ui-changed',
  'mac-busy', 'unconfirmed', 'unavailable',
] as const;
export type OmherAutoCreateReason = (typeof OMHER_AUTO_CREATE_REASONS)[number];

export function parseOmherAutoCreateReason(value: unknown): OmherAutoCreateReason | null {
  return typeof value === 'string' && (OMHER_AUTO_CREATE_REASONS as readonly string[]).includes(value) ? value as OmherAutoCreateReason : null;
}

export function omherAutoCreateReasonText(reason: OmherAutoCreateReason, agent: OmherAgent): string {
  const label = OMHER_AGENT_LABEL[agent];
  switch (reason) {
    case 'folder-not-recent': return 'omher 최근 폴더에 없어 자동으로 만들지 못했습니다.';
    // omher hides its sidebar + from Accessibility while the launcher is open, so the helper cannot close what it opened.
    case 'folder-not-recent-open': return 'omher에 최근 폴더 목록을 열었습니다. Choose folder…에서 이 프로젝트 폴더를 고르세요.';
    case 'accessibility': return '손쉬운 사용 권한이 필요합니다. 시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 AgentsToZ를 켜면 다음부터 자동으로 만듭니다.';
    case 'person-active': return '키보드나 마우스를 쓰는 중이라 자동으로 만들지 않았습니다.';
    case 'agent-missing': return `omher의 New terminal 목록에서 「${label}」를 찾지 못해 자동으로 만들지 못했습니다.`;
    case 'omher-busy': return 'omher에 열린 창이나 메뉴가 있어 자동으로 만들지 않았습니다.';
    case 'omher-not-ready': return 'omher가 앞에 열리지 않아 자동으로 만들지 못했습니다.';
    case 'ui-changed': return 'omher 화면이 예상과 달라 자동으로 만들지 못했습니다.';
    case 'mac-busy': return 'Mac이 바빠 omher 화면을 제때 읽지 못해 자동으로 만들지 않았습니다.';
    case 'unconfirmed': return `omher에 새 ${label} 터미널이 생겼는지 확인하지 못했습니다. omher에서 먼저 확인하세요.`;
    case 'unavailable': return '이 설치본에서는 omher 터미널을 자동으로 만들 수 없습니다.';
  }
}

/** The toast after AgentsToZ made the terminal in omher and opened it. */
export function omherCreatedToast(projectLabel: string, agent: OmherAgent): string {
  return `omher에 ${projectLabel}의 새 ${OMHER_AGENT_LABEL[agent]} 터미널을 만들어 열었습니다.`;
}
