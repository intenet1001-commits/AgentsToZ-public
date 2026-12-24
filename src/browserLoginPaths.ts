/**
 * The two ways a site gets signed in inside the AgentsToZ browser, said the same way on every screen.
 *
 * 1. A person signs in by hand in a browser profile. Each profile keeps its own cookies on this Mac
 *    (native `workroom-browser/<profileKey>/`, session cookies persisted), so that login stays in that profile — no keychain,
 *    no mailbox, no app password. A page handed to a Workroom (「AI에게 넘기기」) is used with that login.
 * 2. The AI signs in by itself in its own Workroom browser. Then a saved login (keychain) is filled after the person's
 *    Mac approval, and only if the site also emails a code does reading that mail need a mailbox app password.
 *
 * App passwords are therefore optional: screens that ask for one must say it is only for path 2.
 */
export type LoginPathLang = 'ko' | 'en';

export const BROWSER_LOGIN_PATHS = {
  ko: {
    personPath: '사람은 그냥 브라우저에서 로그인하면 됩니다. 로그인은 그 프로필에 유지되고, 그 페이지를 AI에게 넘기면 AI도 같은 로그인으로 이어서 씁니다. 앱 비밀번호는 필요 없습니다.',
    keychainPurpose: '여기에 저장하는 로그인은 AI가 자기 워크룸 브라우저에서 혼자 로그인할 때 채우는 용도입니다(채울 때마다 Mac 인증).',
    mailOptional: '선택 사항 · AI가 인증 메일의 코드를 혼자 읽어 로그인할 때만 필요합니다. 사람이 직접 로그인하면 메일 등록이나 앱 비밀번호 없이 그 프로필에 로그인이 유지됩니다.',
    mailChoice: '메일 계정 (선택)',
    mailChoiceHelp: 'AI가 인증 메일 코드를 혼자 읽을 때만 · 앱 비밀번호 필요',
    vaultMail: (name: string) => `선택 사항: AI가 ${name} 인증 메일의 코드를 혼자 읽게 하려면 앱 비밀번호를 준비하세요. 원하지 않으면 「취소」하고 코드는 직접 입력하면 됩니다.`,
    mailLink: '인증 메일 연결은 선택 사항입니다. AI가 코드를 혼자 읽게 하려면 앱 설정 → 계정 → 메일함 관리에서 메일함을 등록하세요. 없으면 코드는 사람이 입력합니다.',
    profileStays: '이 프로필에서 로그인한 사이트는 이 프로필에 유지됩니다. 메일 등록이나 앱 비밀번호는 필요 없습니다.',
  },
  en: {
    personPath: 'People just sign in in the browser. The login stays in that profile, and a page you hand to the AI keeps using it. No app password is needed.',
    keychainPurpose: 'Logins saved here are filled when the AI signs in by itself in its own Workroom browser (Mac approval for every fill).',
    mailOptional: 'Optional · only needed when the AI reads verification codes from your mail by itself. When you sign in yourself, the login stays in that profile without a mailbox or app password.',
    mailChoice: 'Mail account (optional)',
    mailChoiceHelp: 'Only for the AI reading verification codes by itself · needs an app password',
    vaultMail: (name: string) => `Optional: to let the AI read ${name} verification codes by itself, prepare an app password. Otherwise choose Cancel and enter the code yourself.`,
    mailLink: 'Linking a verification mailbox is optional. To let the AI read codes by itself, register a mailbox under App settings → Accounts → Mailbox management. Without it, a person enters the code.',
    profileStays: 'Sites you sign in to in this profile stay signed in here. No mailbox or app password is needed.',
  },
} as const;

export function browserLoginPaths(lang: string | undefined) {
  return BROWSER_LOGIN_PATHS[lang === 'en' ? 'en' : 'ko'];
}
