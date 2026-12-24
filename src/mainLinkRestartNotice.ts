import {mainLinkRestartReason,type MainLinkRestartReason} from './deviceHealth';

/**
 * 「이 Mac을 다시 열어야 합니다」 (2026-12-06, F3), shared by the 「아젠투지 대화」 window and the voice dock.
 *
 * This Mac's Main link closed — at an app update, most often — and is not made again until the app is reopened: nothing
 * relinks by itself (that is C21, a separate security design). Until then nothing sent to this Mac arrives, and the sidecar
 * stops asking to be 선임. The instruction is the person's own action, 「앱 다시 열기」; nothing here restarts anything.
 *
 * Browser-safe and React-free: the sidecar imports the rooms model, which imports this.
 *
 * Mac-only by construction, so it says 「이 Mac」 and ⌘Q (RC review F3, 2026-12-07): both answers that carry the reason
 * (`/api/device-health` for the dock, the devices answer for the rooms window) read `inheritedComputerUseMainLink`, which only
 * the bundled macOS sidecar inherits (src/computerUseMainLink.ts). A Windows install reports `absent`, never a restart; it says
 * its own link loss through `windowsOpsSelfWhy('link-lost')`. If a Windows link ever feeds this, give it its own wording.
 */
export const MAIN_LINK_RESTART_ACTION='앱 다시 열기';
/**
 * What this Mac loses until it is reopened (2026-12-12, effort coverage audit slice 1): other devices' work and 선임 when it
 * is inside a community, and desktop app effort automation when that is on (it reaches Control through the same link).
 */
export interface MainLinkRestartNotice{reason:MainLinkRestartReason;community:boolean;desktopEffort:boolean}
export function mainLinkRestartText(restart:MainLinkRestartReason|MainLinkRestartNotice):string{
  const {reason,community,desktopEffort}=typeof restart==='string'?{reason:restart,community:true,desktopEffort:false}:restart;
  const why=reason==='app-updated'?'앱이 업데이트되면서 본 앱과의 연결이 닫혔습니다':reason==='protocol'?'본 앱과의 연결이 맞지 않아 닫혔습니다':'본 앱과의 연결이 끊겼습니다';
  const lost=community&&desktopEffort?'다른 기기가 맡긴 작업이 이 Mac에 도착하지 않고, 이 Mac은 선임을 맡지 않으며, 앱 에포트 자동 조절도 멈춰 있습니다'
    :desktopEffort?'앱 에포트 자동 조절이 멈춰 있습니다'
    :'다른 기기가 맡긴 작업이 이 Mac에 도착하지 않고, 이 Mac은 선임을 맡지 않습니다';
  return `이 Mac의 AgentsToZ를 다시 열어야 합니다 — ${why}. 다시 열 때까지 ${lost}. `
    +`「${MAIN_LINK_RESTART_ACTION}」: AgentsToZ를 ⌘Q로 완전히 종료한 뒤 다시 여세요. 저절로 다시 연결되지는 않습니다.`;
}

/** How often a surface that shows the banner reads this Mac's health while it is visible. Reading asks Main nothing. */
export const MAIN_LINK_RESTART_POLL_MS=30_000;
type Fetcher=(url:string,init?:RequestInit)=>Promise<Response>;
/** `GET /api/desktop-effort-health`: whether desktop effort auto is on here. False on any failure (an older sidecar has no route). */
async function readDesktopEffortAuto(fetcher:Fetcher,base:string):Promise<boolean>{
  try{
    const response=await fetcher(`${base}/api/desktop-effort-health`,{cache:'no-store',signal:AbortSignal.timeout(5_000)});
    if(!response.ok)return false;
    const value=await response.json() as {desktopEffortAuto?:unknown}|null;
    return !!value&&typeof value==='object'&&value.desktopEffortAuto===true;
  }catch{return false;}
}
/**
 * This Mac's restart notice from `GET /api/device-health` (enum-only, no capability). Null when it needs no reopening;
 * undefined when the answer could not be read, so a caller keeps what it showed rather than hiding a real banner.
 * Null, too, when this Mac has nothing to miss (2026-12-06 review F5): its mailbox is not `inside` a community (`off`·`outside`,
 * or `unknown` because it has no shared profile) and its desktop effort auto is off. 2026-12-12 (effort coverage audit
 * slice 1, owner's 「effort auto everywhere」): desktop effort auto on is something to miss too, inside a community or not —
 * read from `GET /api/desktop-effort-health` only when a reopening is needed. An answer without an inbox (an older sidecar)
 * keeps showing it.
 */
export async function readMainLinkRestartNotice(fetcher:Fetcher,base:string):Promise<MainLinkRestartNotice|null|undefined>{
  let reason:MainLinkRestartReason|undefined,community:boolean;
  try{
    const response=await fetcher(`${base}/api/device-health`,{cache:'no-store',signal:AbortSignal.timeout(5_000)});
    if(!response.ok)return undefined;
    const value=await response.json() as {mainLink?:unknown;inbox?:unknown}|null;
    if(!value||typeof value!=='object'||typeof value.mainLink!=='string')return undefined;
    reason=mainLinkRestartReason(value.mainLink);
    if(!reason)return null;
    const state=value.inbox&&typeof value.inbox==='object'?(value.inbox as {state?:unknown}).state:undefined;
    community=state===undefined||state==='inside';
  }catch{return undefined;}
  const desktopEffort=await readDesktopEffortAuto(fetcher,base);
  return community||desktopEffort?{reason,community,desktopEffort}:null;
}
/** The reason alone (the rooms window's devices answer and older callers). */
export async function readMainLinkRestart(fetcher:Fetcher,base:string):Promise<MainLinkRestartReason|null|undefined>{
  const notice=await readMainLinkRestartNotice(fetcher,base);
  return notice===undefined?undefined:notice?.reason??null;
}
