export const BROWSER_RECEIPT_BATCH_FULL = 'Browser action receipt limit reached. Take control, review the results, then disconnect and reconnect.';
/** Stable, local browser failure vocabulary. English messages remain available to agents and logs. */
export const BROWSER_ERROR_CODES=[
 'workspace-not-found','session-ended','chrome-disconnected','queue-full','observe-failed',
 'approval-pending','profile-mismatch','tab-limit','tab-not-in-set','stale-observation',
 'take-control-first','popup-open','invalid-address','profile-timeout','still-closing',
 'profile-in-use','workroom-limit','other-window','embedded-unavailable','workspace-changed',
 'grant-unavailable','reload-would-resubmit','target-lost','needs-confirmation','origin-outside-grant','dialog-open',
 'load-refused','load-timeout','load-name-not-resolved','load-offline','load-certificate','load-renderer-gone',
 // r10 (2026-12-01): 「AI에게 넘기기」 of a page whose saved-login password is still on it (local to the Mac bar).
 'sign-in-held','generic',
] as const;
export type BrowserErrorCode=typeof BROWSER_ERROR_CODES[number];
export class WorkroomBrowserError extends Error {
 constructor(public readonly code:BrowserErrorCode,message:string){super(message);this.name='WorkroomBrowserError';}
}
/** An AI's element action refused because what it observed is gone or changed. Nothing reached the page. `workspace` is the
 * agent's view of the browser with the fresh observation the host took right after the refusal (absent when it could not
 * look: a paused sensitive action keeps its observation, a dialog froze the page, the lease ended). */
/** How a stale refusal ends: the fresh look is in the answer, or (none could be taken, or it was too large to send) observe. */
export const STALE_FRESH_TAIL='The current observation is in this answer (workspace.observation): find the element there and act with a new requestId.';
export const STALE_OBSERVE_TAIL='Observe again, then act with a new requestId.';
export class StaleObservationError extends WorkroomBrowserError {
 constructor(message:string,public readonly workspace?:unknown,public readonly agentTabs?:readonly string[]){super('stale-observation',message);}
}

/** Exact messages only: neither a page title nor an arbitrary exception containing these words is a refusal.
 * Native Rust errors arrive from Tauri as strings; JS callers may wrap the same message in Error. */
const MESSAGE_CODES:Readonly<Record<string,BrowserErrorCode>>={
 'Embedded Chromium framework is missing from this app bundle.':'embedded-unavailable',
 'Chromium initialization failed.':'embedded-unavailable',
 'Chromium unavailable':'embedded-unavailable',
 'Browser profile unavailable':'profile-mismatch',
 'Browser host unavailable':'target-lost',
 'Browser observer unavailable':'observe-failed',
 'Browser profile is still preparing.':'profile-in-use',
 'Browser unavailable.':'workspace-not-found',
 'Download folder unavailable.':'workspace-changed',
 'Too many approved downloads are running.':'queue-full',
 'Close login popups before protecting this browser.':'popup-open',
 'Close the login popup or protected browser before handing control to AI.':'popup-open',
 'Close the protected browser before opening another tab.':'profile-in-use',
 'Invalid fixture origin':'invalid-address',
 'Frame unavailable':'target-lost',
 'Dictionary unavailable':'embedded-unavailable',
 'Fixture input unavailable':'embedded-unavailable',
 'Invalid browser tab.':'tab-not-in-set',
 'Invalid Workroom session.':'session-ended',
 'Invalid browser profile key.':'profile-mismatch',
 'This browser Space must open in its own profile.':'profile-mismatch',
 'Chrome-linked profiles are available in the personal AgentsToZ Browser.':'profile-mismatch',
 'This browser belongs to another Workroom window.':'other-window',
 'Open the embedded browser first':'workspace-not-found',
 'Close the login popup before handing control to AI.':'popup-open',
 'Close the current browser before restoring another profile.':'profile-mismatch',
 'This Workroom already has 16 tabs.':'tab-limit',
 'Four embedded Workroom pages are already open.':'workroom-limit',
 'The embedded browser is at its profile or tab limit.':'workroom-limit',
 'This saved browser profile is already open in another Workroom.':'profile-in-use',
 'This saved browser profile is preparing in another Workroom.':'profile-in-use',
 'Browser creation failed':'embedded-unavailable',
 'Browser rectangle required':'workspace-changed',
 'Invalid browser rectangle':'workspace-changed',
 'Trusted Workroom viewport unavailable.':'other-window',
 'Take control before navigating.':'take-control-first',
 'URL required':'invalid-address',
 'HTTP(S) URL required':'invalid-address',
 'Unknown native browser operation':'workspace-changed',
 // C2b's human navigation: the native refusal for a POST entry is the code itself.
 'Browser is closing.':'still-closing',
 'Navigation history unavailable':'workspace-changed',
 'reload-would-resubmit':'reload-would-resubmit',
 // Workroom sign-in (2026-12-01): lifting the protection needs every tab of the profile in the person's hands.
 'human-turn':'take-control-first',
 'unavailable':'embedded-unavailable',
 // The Tauri command wrapper and the UI's profile/close loops are outside the native engine.
 'Trusted local Workroom required.':'other-window',
 'This app was built without embedded Chromium.':'embedded-unavailable',
 'Browser is still closing.':'still-closing',
 'Chromium profile initialization timed out.':'profile-timeout',
 'Chromium renderer initialization timed out.':'profile-timeout',
 'Invalid browser response.':'workspace-changed',
 'Browser workspace changed.':'workspace-changed',
 'Browser session changed.':'workspace-changed',
 'Browser workspace unavailable.':'workspace-not-found',
 'HTTP(S) address required.':'invalid-address',
 'HTTP(S) page required.':'invalid-address',
 '이 창에서는 해당 런타임 요청을 사용할 수 없습니다.':'other-window',
 '에이전트 런타임 보안 연결을 준비하지 못했습니다.':'embedded-unavailable',
 '허용되지 않은 에이전트 런타임 요청입니다.':'workspace-changed',
 '에이전트 런타임 요청 본문이 올바르지 않습니다.':'workspace-changed',
 '에이전트 런타임 요청이 너무 큽니다.':'workspace-changed',
 '에이전트 런타임 보안 nonce를 만들지 못했습니다.':'embedded-unavailable',
 '에이전트 런타임 보안 확인 요청을 만들지 못했습니다.':'embedded-unavailable',
 // Existing Chrome transport failures keep their original messages as well.
 'Chrome disconnected.':'chrome-disconnected',
 'Chrome connection lost; mutation outcome may be unknown.':'chrome-disconnected',
 'Browser queue full.':'queue-full',
 'The page did not answer in time.':'observe-failed',
 'Chrome 연결 승인이 완료되지 않았습니다.':'approval-pending',
 'Chrome 연결을 확인해 주세요.':'chrome-disconnected',
 'Chrome 연결이 종료됐습니다.':'chrome-disconnected',
 'Chrome에서 chrome://inspect/#remote-debugging을 열어 연결을 켜고, 연결 요청을 허용해 주세요.':'approval-pending',
};
export function classifyWorkroomBrowserError(e:unknown):BrowserErrorCode {
 if(e instanceof WorkroomBrowserError)return e.code;
 const message=typeof e==='string'?e:e instanceof Error?e.message:undefined;
 return message!==undefined&&Object.hasOwn(MESSAGE_CODES,message)?MESSAGE_CODES[message]!:'generic';
}
