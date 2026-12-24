import {profileForBrowserHubSpace} from './browserHubSpaces';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import {serializeWorkroomBrowserHandoff,type WorkroomBrowserHandoff} from './workroomBrowserHandoff';

/**
 * The sidebar 「브라우저」 (B-P0, docs/design/agentstoz-unified-upgrade-2026-11-04/DESIGN.md B-3): the built-in browser
 * outside any Workroom. The original native session and each named Space are owned by the person. It never takes the stored browser consent's first-attach handoff (WorkroomBrowserHost `personal`): an AI
 * reaches it only through the explicit handoff below.
 */
export const BROWSER_HUB_SESSION='agentstoz-browser-hub';
/** The hub's own target: not a registered project, so no Workroom recovery or project task ever matches it. */
export const BROWSER_HUB_TARGET='agentstoz-browser-hub-target';
/**
 * The AIs a page may be handed to. A first request must keep its CLI interactive: Hermes `chat -q` answers once and exits
 * (Hermes 0.20.5, DESIGN.md K), and Antigravity is not offered here until its handoff path is verified.
 */
export const BROWSER_HUB_AGENTS=['codex','claude'] as const satisfies readonly AiTerminalAgent[];
export type BrowserHubAgent=(typeof BROWSER_HUB_AGENTS)[number];

export const isBrowserHubSession=(sessionId:string)=>sessionId===BROWSER_HUB_SESSION||profileForBrowserHubSpace(sessionId)!==null;
/** The Workroom browser host's `runningSession`: the hub is always live; every other id keeps the Workroom's own answer. */
export function browserHubRunningSession(sessionId:string,workroom:(sessionId:string)=>{targetId:string}|null):{targetId:string}|null{
  return isBrowserHubSession(sessionId)?{targetId:BROWSER_HUB_TARGET}:workroom(sessionId);
}

export type BrowserHubSendBlock='busy'|'no-handoff'|'expired'|'no-project'|'no-task';
/** Why 「AI에게 보내기」 cannot run yet, or null. The handoff must still be live: a takeover or navigation expires it. */
export function browserHubSendBlock(s:{task:string;projectId:string;handoff:WorkroomBrowserHandoff|null;expired:boolean;busy:boolean}):BrowserHubSendBlock|null{
  if(s.busy)return 'busy';
  // Without any project there is nowhere to send, whatever the page: say that first.
  if(!s.projectId)return 'no-project';
  if(!s.handoff)return 'no-handoff';
  if(s.expired)return 'expired';
  if(!s.task.trim())return 'no-task';
  return null;
}
/** The new Workroom's first request: the person's task, then the same access block a Workroom composer sends. */
export function browserHubPrompt(task:string,handoff:WorkroomBrowserHandoff,promptHeader:string):string{
  return serializeWorkroomBrowserHandoff(task.trim(),handoff,promptHeader);
}
