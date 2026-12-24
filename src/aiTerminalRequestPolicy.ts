import {AI_TERMINAL_PREFIX} from './aiTerminalProtocol';
export function isMemoryProviderProbeRequest(path:string,body:unknown):boolean {
 if(path!==AI_TERMINAL_PREFIX+'/memory'||!body||typeof body!=='object'||Array.isArray(body))return false;
 const operation=(body as {automaticOperation?:unknown}).automaticOperation;
 return operation==='prepare-provider'||operation==='revalidate-provider'||operation==='verify-recovery-provider';
}
export function memoryRecoveryRequestKind(path:string,body:unknown):'review'|'execute'|null {
 if(path!==AI_TERMINAL_PREFIX+'/memory'||!body||typeof body!=='object'||Array.isArray(body))return null;
 const op=(body as {automaticOperation?:unknown}).automaticOperation;
 return op==='review-recovery'||op==='review-recovery-provider'?'review':op==='execute-recovery'?'execute':null;
}
/** A Workroom start that opens Hermes with a first request: `start` with a `prompt`, or a `submission` whose `launch` is Hermes. */
export function hermesStartWithFirstRequest(body:unknown):boolean {
 if(!body||typeof body!=='object'||Array.isArray(body))return false;
 const request=body as {operation?:unknown;agent?:unknown;prompt?:unknown;submission?:unknown};
 if(request.operation==='start')return request.agent==='hermes'&&request.prompt!==undefined;
 if(request.operation!=='submission'||!request.submission||typeof request.submission!=='object')return false;
 const launch=(request.submission as {launch?:unknown}).launch;
 return !!launch&&typeof launch==='object'&&(launch as {agent?:unknown}).agent==='hermes';
}
/** Exact explicit operations only; status/ordinary terminal requests stay short. */
export function terminalRequestTimeoutMs(path:string,body:unknown):number {
  if(path === '/api/agent-runtime/voice')return 40_000;
  if(path === '/api/agent-runtime/helpdesk-assist')return 150_000;
  // 「omher 앱 ▾ → Claude Code/Codex」 may make the terminal in omher first (src/omherNewTerminal.ts): the host's helper
  // is cut at 25 s and omher's list is read for 8 s more, so the answer comes within ~45 s (the app proxy allows 60 s).
  if(path === '/api/agent-runtime/external-provider-apps'&&body&&typeof body==='object'&&'agent' in body)return 60_000;
  // 「동기화 시작」 looks through the account's projects, read-only: at most 45 s on the host after the account check (app proxy 55 s).
  if(path === '/api/agent-runtime/helpdesk'&&body&&typeof body==='object'&&'operation' in body&&body.operation==='cloud-discover')return 60_000;
  // 「시작 위치」: the host keeps one request within 120 s plus a 15 s cleanup. A lost answer is safe to ask again: the same branch
  // or PR reuses the worktree it made instead of making a second one.
  if(path === '/api/agent-runtime/workroom-start-from')return 150_000;
 // Workroom activity is a long-poll held up to 25 s on the host (the app proxy allows 30 s).
 if(path===AI_TERMINAL_PREFIX&&body&&typeof body==='object'&&'operation' in body&&body.operation==='activity')return 30_000;
 // A new Hermes Workroom answers once its first request is typed or given up: up to 30 s for its first screen and 12 s
 // from it (src/hermesFirstRequestWait.ts; the app proxy allows 60 s).
 if(path===AI_TERMINAL_PREFIX&&hermesStartWithFirstRequest(body))return 60_000;
 // Workroom git actions (mission 9): commit runs the person's hooks (host limit 45 s), push/pull reach the network (60 s);
 // the host answers within 70 s in all. 「결과 확인」 (`receipt`) waits at most 15 s on the host, so it stays at 20 s.
 if(path===AI_TERMINAL_PREFIX&&body&&typeof body==='object'&&'operation' in body&&body.operation==='gitReview'){
   const action=(body as {action?:unknown}).action;
   return action==='push'||action==='pull'||action==='commit'?75_000:20_000;
 }
 if(path==='/api/agent-runtime/voice-settings')return 35000;
 if(path==='/api/agent-runtime/cs-duty'&&body&&typeof body==='object'&&'operation' in body&&body.operation==='enable')return 80000;
 // A Workroom capture waits for the person's selection (host limit 300s); saving a pasted image is quick.
 if(path==='/api/agent-runtime/terminals/images')return body&&typeof body==='object'&&'operation' in body&&body.operation==='capture'?310_000:30_000;
 const recovery=memoryRecoveryRequestKind(path,body);
 return recovery==='execute'?380_000:recovery==='review'||isMemoryProviderProbeRequest(path,body)?80_000:15_000;
}
export const MEMORY_PROVIDER_PROBE_UNCONFIRMED='모델 연결 검사 결과를 아직 확인하지 못했습니다. 자동 정리를 껐다 켜거나 바로 재실행하지 말고 상태를 다시 확인하세요.';

export const MEMORY_RECOVERY_UNCONFIRMED='복구 요청 결과를 아직 확인하지 못했습니다. AI를 다시 실행하지 말고 상태 다시 확인을 누르세요. 이전 기록과 호출 한도는 보존됩니다.';
/** A terminal resize is not something the person did: the window or font changed. When the session ended between the
 * last list and this resize the host refuses it, and that refusal must not become a red 「종료된 터미널입니다」 alert —
 * the ended state already speaks under the terminal (desktop review 2026-11-30, seen in a pop-out after Codex crashed). */
export function isQuietEndedSessionResizeError(operation:string|undefined,error:unknown):boolean {
 if(operation!=='resize')return false;
 const message=error instanceof Error?error.message:String(error??'');
 return message.includes('종료된 터미널입니다')||message.includes('터미널이 종료 중입니다');
}
