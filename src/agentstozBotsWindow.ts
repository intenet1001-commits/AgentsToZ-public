import {isTauri} from './lib/env';
import {BOT_ID_PATTERN} from './agentstozBotContract';
import {ROOM_BOTS} from './agentstozRooms';
import {openAgentstozRoomsWindow} from './agentstozRoomsWindow';

/**
 * The 아젠투지봇 대화 창's route and hand-offs (docs/plans/agentstoz-bot-2026-11-07/PLAN.md §11.2).
 *
 * Existing links to the original bot window remain readable. Current entry points open the bot inside the rooms window.
 * The bot grammar is shared with the host and the native route.
 */
export const AGENTSTOZ_BOTS_LABEL='agentstoz-bots';
export const AGENTSTOZ_BOTS_BOT_EVENT='agentstoz-bots:bot';
export const AGENTSTOZ_BOTS_ACTION_EVENT='agentstoz-bots:action';
export const BOT_KEY_NONE='none';

export const isBotKey=(value:unknown):value is string=>typeof value==='string'&&(value===BOT_KEY_NONE||BOT_ID_PATTERN.test(value));
export const parseBotKey=(value:unknown):string=>isBotKey(value)?value:BOT_KEY_NONE;

/** `?agentstoz-bots=1` with an optional `bot`, and no other key. Anything else is not this window. */
export function parseAgentstozBotsWindow(search:string):{bot:string}|null{
  if(!search.startsWith('?agentstoz-bots=1'))return null;
  const params=new URLSearchParams(search),keys=[...params.keys()];
  if(params.get('agentstoz-bots')!=='1'||new Set(keys).size!==keys.length||keys.some(key=>key!=='agentstoz-bots'&&key!=='bot'))return null;
  return {bot:parseBotKey(params.get('bot'))};
}
export const agentstozBotsQuery=(bot:string)=>`?agentstoz-bots=1&bot=${parseBotKey(bot)}`;

export async function openAgentstozBotsWindow(bot:string=BOT_KEY_NONE):Promise<void>{
  const key=parseBotKey(bot);
  await openAgentstozRoomsWindow(key===BOT_KEY_NONE?ROOM_BOTS:key);
}

/**
 * The hand-offs to the main window. `bot-terminal` shows this bot's terminal (main finds the session in the host's bot list
 * itself). `bot-settings` opens 아젠투지 설정 → 아젠투지봇 — where a first bot is made or an off bot is turned on — and
 * carries no bot: the settings section lists them all. `automations` (the routines panel's 「모든 자동화」) opens
 * 「자동화 · 이 Mac」, which lists every bot's routines: it names none either.
 */
export type AgentstozBotsAction={kind:'bot-terminal';bot:string}|{kind:'bot-settings'|'automations';bot:typeof BOT_KEY_NONE};
export function parseAgentstozBotsAction(value:unknown):AgentstozBotsAction|null{
  const v=value as {kind?:unknown;bot?:unknown}|null;
  if(!v||typeof v!=='object')return null;
  if(v.kind==='bot-settings')return v.bot===BOT_KEY_NONE?{kind:'bot-settings',bot:BOT_KEY_NONE}:null;
  if(v.kind==='automations')return v.bot===BOT_KEY_NONE?{kind:'automations',bot:BOT_KEY_NONE}:null;
  return v.kind==='bot-terminal'&&isBotKey(v.bot)&&v.bot!==BOT_KEY_NONE?{kind:'bot-terminal',bot:v.bot}:null;
}
const WEB_CHANNEL='agentstoz-bots:action';
export async function requestAgentstozBotsAction(action:AgentstozBotsAction):Promise<void>{
  if(isTauri()){
    const {invoke}=await import('@tauri-apps/api/core');
    await invoke('agentstoz_bots_action',{kind:action.kind,bot:action.bot});
    return;
  }
  if(typeof BroadcastChannel==='undefined')throw new Error('이 브라우저에서는 본창으로 넘길 수 없습니다.');
  const channel=new BroadcastChannel(WEB_CHANNEL);channel.postMessage(action);channel.close();
}
/** The main window's listener for both transports. Returns the cleanup. */
export function listenAgentstozBotsActions(onAction:(action:AgentstozBotsAction)=>void):()=>void{
  let stopped=false,unlisten:(()=>void)|null=null;
  const take=(payload:unknown)=>{const action=parseAgentstozBotsAction(payload);if(action&&!stopped)onAction(action);};
  if(isTauri()){
    void import('@tauri-apps/api/event').then(({listen})=>listen(AGENTSTOZ_BOTS_ACTION_EVENT,event=>take(event.payload)))
      .then(stop=>{if(stopped)stop();else unlisten=stop;}).catch(()=>{/* No hand-offs; the bot window reports the failed call itself. */});
    return ()=>{stopped=true;unlisten?.();};
  }
  if(typeof BroadcastChannel==='undefined')return ()=>{};
  const channel=new BroadcastChannel(WEB_CHANNEL);channel.onmessage=event=>take(event.data);
  return ()=>{stopped=true;channel.close();};
}
/** The bot window's listener for 「open me at this bot」 from a second entry. Returns the cleanup. */
export function listenAgentstozBotSwitch(onBot:(bot:string)=>void):()=>void{
  if(!isTauri())return ()=>{};
  let stopped=false,unlisten:(()=>void)|null=null;
  void import('@tauri-apps/api/event').then(({listen})=>listen(AGENTSTOZ_BOTS_BOT_EVENT,event=>{if(!stopped&&isBotKey(event.payload))onBot(event.payload);}))
    .then(stop=>{if(stopped)stop();else unlisten=stop;}).catch(()=>{/* The window still works; a second entry just does not switch bots. */});
  return ()=>{stopped=true;unlisten?.();};
}
