/**
 * Workroom browser sign-in with a saved login (2026-12-01) — the parts both the sidecar and the bar share.
 *
 * An AI that meets a login form asks with request-human reason=login. On a Mac where the person turned this on, a built-in
 * HTTPS page answers route `saved-login`: the bar offers 「저장한 로그인 채우기」. The person approves each fill with Touch ID
 * (or the Mac password) in a system prompt; native code reads the login saved for every profile and fills the focused form.
 * The values never pass the WebView, this sidecar or the AI. The page goes back to the AI only when the person ticked
 * 「끝나면 AI에게 돌려주기」 for that wait, and only after no password field holds a value any more.
 *
 * The setting file is a preference, not a security boundary (a local process can write app data); each fill's device-owner
 * authentication is the boundary. Native reads the same file (src-tauri/src/workroom_sign_in.rs `setting_enabled`).
 */
import type {BrowserSignInHold,BrowserWorkspace,WorkroomBrowserRequest,WorkroomBrowserResult} from './workroomBrowserProtocol';

export const WORKROOM_SIGN_IN_FILE='workroom-browser-sign-in.json';

/** `{"version":1,"enabled":true}` and nothing else turns it on (the Rust rule, word for word). */
export function workroomSignInEnabled(text:string|null|undefined):boolean{
 if(!text)return false;
 try{const v=JSON.parse(text) as unknown;return !!v&&typeof v==='object'&&(v as {version?:unknown}).version===1&&(v as {enabled?:unknown}).enabled===true;}catch{return false;}
}

/** Fixed native outcome codes of `fill_workroom_browser_sign_in` / `release_workroom_browser_sign_in`. */
export type SignInNativeCode='off'|'not-saved'|'not-shared'|'cancelled'|'human-turn'|'window-inactive'|'wrong-origin'|'busy'|'unknown'|'held'|'loading'|'not-protected'|'unavailable'|'ai-in-profile';
const CODES:readonly SignInNativeCode[]=['off','not-saved','not-shared','cancelled','human-turn','window-inactive','wrong-origin','busy','unknown','held','loading','not-protected','unavailable','ai-in-profile'];
export function signInNativeCode(error:unknown):SignInNativeCode{
 const text=typeof error==='string'?error:error instanceof Error?error.message:'';
 return (CODES as readonly string[]).includes(text)?text as SignInNativeCode:'unavailable';
}

type Lang='ko'|'en';
export type SignInCopyKey='fill'|'giveBack'|'giveBackHint'|'focusField'|'authenticating'|'filled'|'filledKeep'|'filledUnrecorded'|'waitingSubmit'|'returned'|'returnFailed'|'stillHeld'|'settingTitle'|'settingBody'
 |`refusal.${SignInNativeCode}`;
const COPY:Readonly<Record<Lang,Readonly<Record<SignInCopyKey,string>>>>={
 ko:{
  fill:'저장한 로그인 채우기',giveBack:'끝나면 AI에게 돌려주기',
  giveBackHint:'로그인 버튼을 누르고 비밀번호 칸이 비면 AI가 이어서 합니다. 그 뒤 화면(로그인한 계정 이름 포함)은 AI가 보지만 비밀번호는 보지 않습니다.',
  authenticating:'Touch ID 또는 Mac 암호로 이 한 번의 채우기를 허락해 주세요.',focusField:'이 사이트의 아이디나 비밀번호 칸을 한 번 누르면 채웁니다.',
  filled:'{account} 로그인을 채웠습니다. 로그인 버튼은 직접 누르세요.',filledKeep:'{account} 로그인을 채웠습니다. 마치면 「AI에게 넘기기」로 넘겨 주세요.',
  filledUnrecorded:'{account} 로그인은 채웠지만 기록을 남기지 못했습니다. 다시 채우지 않습니다. 로그인을 마치고 「AI에게 넘기기」를 눌러 주세요.',
  waitingSubmit:'로그인을 마치면 비밀번호 칸이 비는 대로 AI에게 돌려줍니다.',returned:'로그인을 마치고 AI에게 돌려줬습니다.',
  returnFailed:'AI에게 돌려주지 못했습니다. 화면을 확인하고 「AI에게 넘기기」를 눌러 주세요.',stillHeld:'비밀번호가 아직 페이지에 남아 있어 돌려주지 않았습니다. 로그인을 마치거나 칸을 비운 뒤 「AI에게 넘기기」를 눌러 주세요.',
  settingTitle:'워크룸 브라우저에서 저장한 로그인 채우기',
  settingBody:'AI가 로그인 화면에서 멈추면, 모든 프로필용으로 저장한 이 사이트 로그인을 채울 수 있습니다. 채울 때마다 Touch ID(또는 Mac 암호)를 묻고, 아이디·비밀번호는 AI에게 가지 않습니다. 이 Mac에서만 켜지며 처음에는 꺼져 있습니다.',
  'refusal.off':'이 Mac에서 저장한 로그인 채우기가 꺼져 있습니다. 앱 설정 → 브라우저 키체인에서 켤 수 있습니다.',
  'refusal.not-saved':'이 사이트에 저장한 로그인이 없습니다. 직접 입력해 주세요.',
  'refusal.not-shared':'이 사이트 로그인은 개인 브라우저 프로필에만 저장돼 있어 워크룸에서는 쓰지 않습니다.',
  'refusal.cancelled':'인증을 취소해 아무것도 채우지 않았습니다.',
  'refusal.human-turn':'로그인 칸을 찾지 못했거나 시간이 지나 채우지 않았습니다. 다시 눌러 주세요.',
  'refusal.window-inactive':'브라우저 창이 활성 상태가 아니어서 채우지 않았습니다. Mac의 보안 창을 확인한 뒤 브라우저로 돌아와 다시 눌러 주세요.',
  'refusal.wrong-origin':'페이지가 다른 사이트로 바뀌어 채우지 않았습니다.',
  'refusal.busy':'다른 키체인 창이 열려 있습니다. 닫고 다시 눌러 주세요.',
  'refusal.unknown':'채웠는지 확인하지 못했습니다. 화면을 직접 확인해 주세요. 다시 채우지 않습니다. 마치면 「AI에게 넘기기」를 눌러 주세요.',
  'refusal.held':'비밀번호가 아직 페이지에 남아 있습니다.','refusal.loading':'페이지를 불러오는 중입니다.',
  'refusal.not-protected':'이 페이지는 보호 상태가 아닙니다.','refusal.unavailable':'지금은 저장한 로그인을 채울 수 없습니다.',
  'refusal.ai-in-profile':'같은 브라우저 프로필의 다른 탭을 AI가 쓰고 있어 채우지 않았습니다. 그 탭을 먼저 직접 하기로 가져와 주세요.',
 },
 en:{
  fill:'Fill saved login',giveBack:'Give it back to the AI when done',
  giveBackHint:'Press the site’s sign-in button; once the password fields are empty the AI continues. It then sees the page (including the account name shown), never the password.',
  authenticating:'Approve this one fill with Touch ID or your Mac password.',focusField:'Click this site’s username or password field once to fill it.',
  filled:'Filled the {account} login. Press the sign-in button yourself.',filledKeep:'Filled the {account} login. Hand the page over with “Hand to AI” when you are done.',
  filledUnrecorded:'Filled the {account} login, but its record could not be saved. It is not filled again. Finish signing in and press “Hand to AI”.',
  waitingSubmit:'Once you have signed in and the password fields are empty, the page goes back to the AI.',returned:'Signed in and handed back to the AI.',
  returnFailed:'Could not hand the page back. Check it and press “Hand to AI”.',stillHeld:'The password is still on the page, so it stays with you. Finish signing in or clear the field, then press “Hand to AI”.',
  settingTitle:'Fill saved logins in the Workroom browser',
  settingBody:'When an AI stops at a sign-in page, you can fill this site’s login saved for every profile. Every fill asks for Touch ID (or your Mac password), and the username and password never reach the AI. This Mac only; off until you turn it on.',
  'refusal.off':'Filling saved logins is off on this Mac. Turn it on in Settings → Browser keychain.',
  'refusal.not-saved':'No login is saved for this site. Please type it yourself.',
  'refusal.not-shared':'This site’s login is saved for your personal browser profiles only, so Workrooms do not use it.',
  'refusal.cancelled':'Authentication was cancelled; nothing was filled.',
  'refusal.human-turn':'No sign-in field was focused in time; nothing was filled. Try again.',
  'refusal.window-inactive':'The browser window was inactive. Resolve any Mac security prompt, then return to the browser and try again.',
  'refusal.wrong-origin':'The page changed to another site; nothing was filled.',
  'refusal.busy':'Another keychain window is open. Close it and try again.',
  'refusal.unknown':'Could not confirm the fill. Check the page yourself; it is not filled again. Press “Hand to AI” when you are done.',
  'refusal.held':'The password is still on the page.','refusal.loading':'The page is still loading.',
  'refusal.not-protected':'This page is not protected.','refusal.unavailable':'Saved logins cannot be filled right now.',
  'refusal.ai-in-profile':'An AI is using another tab of this browser profile, so nothing was filled. Take that tab back first.',
 },
};
export function signInCopy(lang:string,key:SignInCopyKey,params:{account?:string}={}):string{
 const table=COPY[lang==='ko'?'ko':'en'];
 return table[key].replace('{account}',params.account?.trim()||(lang==='ko'?'저장한':'saved'));
}

/** Whether the bar offers the fill: the AI is waiting at this Mac's saved-login sign-in, and no other question is open. */
export function signInOffered(w:{source?:'owned'|'chrome';owner:string;connection:string;waiting?:{reason:string;signIn?:{origin:string};approve?:unknown;file?:unknown}|undefined;dialog?:unknown}|null|undefined):boolean{
 return !!w&&w.source==='owned'&&w.owner==='agent'&&w.connection==='connected'&&w.waiting?.reason==='login'&&!!w.waiting.signIn&&!w.waiting.approve&&!w.waiting.file&&!w.dialog;
}
/** How often the bar asks native whether the password fields are empty again, and for how long at most. */
export const SIGN_IN_RELEASE_POLL_MS=1500;
export const SIGN_IN_RELEASE_LIMIT_MS=10*60*1000;

type Invoke=(command:string,args:Record<string,unknown>)=>Promise<unknown>;
/**
 * r10 (2026-12-01): the step before every 「AI에게 넘기기」 of a page that had a saved-login sign-in. Native `lock` refuses a
 * protected profile, and only this release lifts the protection: so a fill without the tick, a fill whose outcome was unclear
 * and a give-back that stopped waiting can all be handed over the ordinary way (a new grant). `clear`: nothing protected
 * remains; `held`: the password is still on the page (nothing changes, the page stays with the person); `unclear`: the
 * caller goes on and native `lock` gives its own answer.
 */
export async function releaseSignInForHandover(call:Invoke,sessionId:string):Promise<'clear'|'held'|'unclear'>{
 try{return (await call('release_workroom_browser_sign_in',{sessionId,tab:null}))==='released'?'clear':'unclear';}
 catch(e){const code=signInNativeCode(e);return code==='not-protected'?'clear':code==='held'||code==='loading'?'held':'unclear';}
}

export type SignInFilled={outcome:'filled';origin:string;account:string;tab:string};
/** How one press of 「저장한 로그인 채우기」 ended. `unknown` (native could not confirm) and `unrecorded` (native filled, the
 * receipt request failed) are settled: the same wait never offers the fill again (no second Touch ID, no second fill). */
export type SignInFillEnd={kind:'stopped'}|{kind:'filled';filled:SignInFilled;giveBack:boolean}|{kind:'refused';code:SignInNativeCode}
 |{kind:'unknown'}|{kind:'unrecorded';account:string};
type Hold=Pick<BrowserSignInHold,'at'|'giveBack'|'fillId'|'filled'>;
const fillingHolds=new Set<string>();
const settledHolds:string[]=[];
const holdKey=(workspaceId:string,hold:Hold)=>workspaceId+':'+(hold.fillId??hold.at);
function settleHold(key:string){
 settledHolds.push(key);settledHolds.splice(0,Math.max(0,settledHolds.length-32));
}
export async function runSignInFill(o:{offered:boolean;giveBack:boolean;hold:Hold|undefined;workspaceId:string;
 request:(r:WorkroomBrowserRequest)=>Promise<WorkroomBrowserResult>;apply:(w:BrowserWorkspace)=>void;unlock:()=>Promise<unknown>;
 fill:()=>Promise<SignInFilled>;current:()=>boolean}):Promise<SignInFillEnd>{
 if(!o.current())return {kind:'stopped'};
 let hold=o.hold;
 if(o.offered){
  const r=await o.request({operation:'sign-in-take',workspaceId:o.workspaceId,giveBack:o.giveBack});
  if(!r.success||r.workspace?.id!==o.workspaceId||r.workspace.owner!=='human')return {kind:'stopped'};
  if(o.current())o.apply(r.workspace);
  hold=r.workspace.signIn;
 }
 if(!hold||!signInRetryOffered(o.workspaceId,hold)||!o.current())return {kind:'stopped'};
 const key=holdKey(o.workspaceId,hold);
 if(fillingHolds.has(key))return {kind:'stopped'};
 fillingHolds.add(key);
 try{
  if(!o.offered){
   const status=await o.request({operation:'status',workspaceId:o.workspaceId});
   const active=status.success&&status.workspace?.id===o.workspaceId&&status.workspace.owner==='human'?status.workspace.signIn:undefined;
   if(!active||active.filled||holdKey(o.workspaceId,active)!==key||!o.current())return {kind:'stopped'};
  }
  await o.unlock();
  if(!o.current())return {kind:'stopped'};
  let done:SignInFilled;
  try{done=await o.fill();}
  catch(e){
   const code=signInNativeCode(e);
   if(code!=='unknown')return {kind:'refused',code};
   settleHold(key);return {kind:'unknown'};
  }
  // Native may have already filled the protected page while the bar unmounted.
  // Record that outcome for the original wait and never apply its view to a different bar.
  try{
   const receipt=await o.request({operation:'sign-in-filled',workspaceId:o.workspaceId,origin:done.origin,account:done.account,...(hold.fillId?{fillId:hold.fillId}:{})});
   if(!receipt.success||receipt.workspace?.id!==o.workspaceId||!receipt.workspace.signIn?.filled||holdKey(o.workspaceId,receipt.workspace.signIn)!==key)throw Error('Sign-in receipt is missing');
   if(o.current())o.apply(receipt.workspace);
  }catch{settleHold(key);return {kind:'unrecorded',account:done.account};}
  return {kind:'filled',filled:done,giveBack:hold.giveBack};
 }finally{fillingHolds.delete(key);}
}
/** Whether the bar offers another fill for this original wait. */
export function signInRetryOffered(workspaceId:string,hold:Hold|undefined):boolean{
 return !!hold&&!hold.filled&&!settledHolds.includes(holdKey(workspaceId,hold));
}
