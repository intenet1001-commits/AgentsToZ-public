import {openOrcaProjectChat,type OrcaProjectCli} from './orcaProjectChat';
import {openPaseoProjectChat,reopenPaseoChat,startPaseoConversation,type PaseoProjectOpenDeps} from './paseoProjectOpen';
import type {PaseoChatReceipt} from './paseoLaunchProtocol';
import type {AgentsToZUseSurface} from './agentstozUseControl';

type NativeChatSurface=Extract<AgentsToZUseSurface,'paseo-app'|'orca-chat'>;
export const isNativeProjectChatSurface=(surface:unknown):surface is NativeChatSurface=>surface==='paseo-app'||surface==='orca-chat';
interface NativeChatDependencies {
  platform:string;
  paseo:PaseoProjectOpenDeps;
  orca:OrcaProjectCli|null;
  orcaFolderKind:(path:string)=>Promise<'git'|'folder'>;
  normalizePath:(path:string)=>string;
}
type NativeChatResult =
  | {success:true;performed:true;projectApplied:true;taskApplied:'initial-prompt'|false;sessionId:string;
      chatKind:'paseo'|'structured';effect:'paseo-chat-open-requested'|'orca-chat-opened';taskNote?:string;chatReceipt?:PaseoChatReceipt}
  | {success:false;performed:false;error:string;outcome:'not-opened'|'unknown';retryChat?:PaseoChatReceipt};

type NativeChatResponse = {status: number; body: NativeChatResult};

function fail(error: string, status = 409, unknown = false, retryChat?: PaseoChatReceipt): NativeChatResponse {
  return {status, body: {success: false, performed: false, outcome: unknown ? 'unknown' : 'not-opened', error,
    ...(retryChat ? {retryChat} : {})}};
}

export async function reopenNativePaseoChat(path: string, receipt: PaseoChatReceipt,
  deps: Pick<NativeChatDependencies, 'platform' | 'paseo'>): Promise<NativeChatResponse> {
  if (deps.platform !== 'darwin') return fail('Paseo 채팅 열기는 macOS에서 지원합니다.', 501);
  const result = await reopenPaseoChat(path, receipt, deps.paseo);
  if (!result.ok) return fail(result.note, result.failed === 'unknown' ? 503 : 409, result.failed === 'unknown', result.retryChat);
  if (result.kind !== 'conversation') return fail('요청한 Paseo 대화를 확인하지 못했습니다.', 503, true);
  return {status: 200, body: {success: true, performed: true, effect: 'paseo-chat-open-requested',
    projectApplied: true, sessionId: receipt.agentId, chatKind: 'paseo', taskApplied: false, chatReceipt: receipt}};
}

export async function openNativeProjectChat(path:string,request:{surface:NativeChatSurface;agent:unknown;task?:string},deps:NativeChatDependencies)
  :Promise<NativeChatResponse>{
  if(request.surface==='paseo-app'){
    if(deps.platform!=='darwin')return fail('Paseo 채팅 열기는 macOS에서 지원합니다.',501);
    const {agent}=request;
    if(agent!=='codex'&&agent!=='claude'&&agent!=='hermes'&&agent!=='agy')return fail('Paseo에서 지원하지 않는 AI입니다.');
    const provider=agent==='agy'?'antigravity':agent;
    const result=request.task===undefined
      ?await openPaseoProjectChat(path,provider,deps.paseo)
      :await startPaseoConversation(path,{provider,task:request.task},deps.paseo,{verifyProvider:true});
    if(!result.ok)return fail(result.note,result.failed==='unknown'?503:409,result.failed==='unknown',result.retryChat);
    if(result.kind!=='conversation')return fail('요청한 Paseo 대화를 확인하지 못했습니다.',503,true);
    const sessionId=new URL(result.link).pathname.split('/').at(-1);
    if(!sessionId)return fail('Paseo 대화 ID를 확인하지 못했습니다. 해당 프로젝트의 Paseo 창을 확인하세요.',503,true);
    return {status:200,body:{success:true,performed:true,effect:'paseo-chat-open-requested',projectApplied:true,
      sessionId,chatKind:'paseo',taskApplied:request.task===undefined||result.taskNote?false:'initial-prompt',
      ...(result.taskNote?{taskNote:result.taskNote}:{})}};
  }

  if(request.agent!=='claude'&&request.agent!=='codex')return fail('Orca 채팅은 Claude Code와 Codex를 지원합니다.');
  const run=deps.orca;
  if(!run)return fail('Orca CLI를 찾지 못했습니다.');
  const ready=await run(['open','--environment','local'],20_000);
  if(!ready.ok)return fail('Orca 앱 연결을 준비하지 못했습니다. Orca를 열고 다시 시도하세요.',503);
  const reportedRuntime=ready.result?.runtime?.runtimeId;
  const runtime=ready.runtimeId??(typeof reportedRuntime==='string'?reportedRuntime:undefined);
  const registrationUnknown=()=>fail('이 폴더의 Orca 등록을 확인하지 못했습니다. Orca의 프로젝트 목록을 확인하세요.',503,true);
  const workspaceArgs=['worktree','show','--environment','local','--worktree',`path:${path}`];
  let shown=await run(workspaceArgs,5_000);
  const registrationNeeded=!shown.ok&&shown.errorCode==='selector_not_found';
  if(registrationNeeded){
    const kind=await deps.orcaFolderKind(path);
    const added=await run(['repo','add','--environment','local','--path',path,'--kind',kind],8_000).catch(()=>null);
    if(!added?.ok&&!runtime)return registrationUnknown();
    if(runtime&&added?.runtimeId&&added.runtimeId!==runtime)return registrationUnknown();
    // Orca may finish registration before the reply is lost. Read the exact local binding without another add.
    shown=await run(workspaceArgs,5_000).catch(()=>({ok:false,result:null}));
  }
  const worktree=shown.result?.worktree;
  if(!shown.ok||(runtime!==undefined&&shown.runtimeId!==runtime)||typeof worktree?.id!=='string'||worktree.hostId!=='local'||worktree.sshConnectionId
    ||typeof worktree.path!=='string'||deps.normalizePath(worktree.path)!==deps.normalizePath(path)){
    return registrationNeeded?registrationUnknown():fail('Orca에서 이 등록 폴더의 로컬 작업공간을 확인하지 못했습니다.');
  }
  const opened=await openOrcaProjectChat(worktree.id,request.agent,request.task,run,shown.runtimeId);
  if(!opened.ok)return fail(opened.error,opened.unknown?503:409,opened.unknown);
  return {status:200,body:{success:true,performed:true,effect:'orca-chat-opened',projectApplied:true,
    sessionId:opened.sessionId,chatKind:'structured',taskApplied:opened.taskApplied?'initial-prompt':false,
    ...(request.task!==undefined&&!opened.taskApplied?{taskNote:'Orca 채팅을 열었지만 첫 메시지 접수를 확인하지 못했습니다. 같은 채팅을 확인하세요.'}:{})}};
}
