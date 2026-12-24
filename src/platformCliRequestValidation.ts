import {PlatformCliError,platformCliProvider,platformCliText,platformCliAccountPurpose} from './platformCliProtocol';
import {isGoogleWorkspaceCheckService,parseGoogleWorkspaceReadServices} from './googleWorkspaceSetupSteps';
/** An AI chat may list, add (the person approves in the browser), switch and remove accounts — never read a credential. */
export const PLATFORM_CLI_AGENT_OPERATIONS=['project','bind','push-options','prepare-push','execute-push','native-status','native-switch','native-git-setup','login-start','login-add-start','login-status','login-code','login-cancel','archive','everywhere-set'] as const;
export function validatePlatformCliRequest(value:unknown,agent=false):Record<string,any> {
  const r=value as Record<string,any>;
  const fields:Record<string,string[]>={'google-client-status':[],'google-client-save':['clientJson'],'set-default':['provider','email','accountId','requestId'],'login-start':['provider','email','requestId','purpose'],'login-status':['loginId'],'login-code':['loginId','code'],'login-cancel':['loginId'],'native-github-accounts':['requestId'],'connect-github':['login','requestId'],list:['provider'],create:['provider','label','credential','requestId'],check:['accountId','requestId'],archive:['accountId','requestId'],project:['targetId'],bind:['targetId','provider','binding','requestId'],'github-project-target':['targetId'],'github-project-access':['targetId','accountId'],'github-project-bind':['targetId','accountId','repository','requestId'],'push-options':['targetId','folderPath'],'prepare-push':['targetId','accountId','remote','folderPath'],'execute-push':['targetId','planId','requestId']};
  Object.assign(fields,{'setup-status':[],'connect-native':['provider','email','requestId','purpose'],'supabase-projects':['accountId'],'supabase-client-key':['accountId','ref']});
  Object.assign(fields,{'login-onboarding-start':['provider','requestId','purpose'],'login-add-start':['provider','requestId','purpose']});
  Object.assign(fields,{'check-start':['accountId','requestId','targetId','googleService'],'connect-native-start':['provider','email','requestId','purpose'],'connection-status':['requestId']});
  fields['google-project-check']=['targetId','accountId'];
  Object.assign(fields,{'native-status':[],'native-switch':['provider','accountId','requestId'],'native-git-setup':['requestId'],'everywhere-set':['enabled']});
  // 「직접 친 AI CLI에도 에포트 자동」: this Mac's own app screen only — never an AI connection (not in the agent list).
  fields['everywhere-ai-effort-set']=['enabled'];
  if(!agent)for(const operation of ['login-start','login-onboarding-start','login-add-start'])fields[operation]!.push('googleReadServices');
  if(!agent)fields['login-add-start']!.push('email');
  // An agent's request always names the project it was made from; these account-wide operations ignore it.
  for(const operation of ['native-status','native-switch','native-git-setup','everywhere-set','login-start','login-onboarding-start','login-add-start','login-status','login-code','login-cancel','archive'])fields[operation]=[...fields[operation]!,'targetId'];
  if(!r||typeof r!=='object'||Array.isArray(r)||!Object.hasOwn(fields,r.operation)||Object.keys(r).some(k=>k!=='operation'&&!fields[r.operation]!.includes(k)))throw new PlatformCliError('CLI 계정 요청 형식을 확인하세요.');
  if(agent&&(!(PLATFORM_CLI_AGENT_OPERATIONS as readonly string[]).includes(r.operation)||r.folderPath!==undefined))throw new PlatformCliError('계정 등록·인증 정보·로컬 경로는 앱에서 관리하세요.');
  // A browser login an AI starts is for project work only; the app's own sync account is chosen in the app.
  if(agent&&r.purpose!==undefined&&r.purpose!=='project-cli')throw new PlatformCliError('앱 동기화 계정은 앱에서 연결하세요.');
  if((r.operation==='everywhere-set'||r.operation==='everywhere-ai-effort-set')&&typeof r.enabled!=='boolean')throw new PlatformCliError('켜기·끄기를 선택하세요.');
  if(r.provider!==undefined&&!platformCliProvider(r.provider))throw new PlatformCliError('지원하는 CLI를 선택하세요.');
  if(r.googleService!==undefined&&(r.targetId===undefined||!isGoogleWorkspaceCheckService(r.googleService)))throw new PlatformCliError('검사할 프로젝트와 Google 서비스를 선택하세요.');
  if(r.googleReadServices!==undefined&&(r.provider!=='google-workspace'||!parseGoogleWorkspaceReadServices(r.googleReadServices)))throw new PlatformCliError('Google Workspace에서 필요한 읽기 권한을 선택하세요.');
  if(r.operation==='login-add-start'&&r.email!==undefined&&r.provider!=='google-workspace')throw new PlatformCliError('Google 계정의 읽기 권한을 확인하세요.');
  if(['project','bind','google-project-check','github-project-target','github-project-access','github-project-bind','push-options','prepare-push','execute-push'].includes(r.operation)&&(!platformCliText(r.targetId,200)||!/^[A-Za-z0-9_-]+$/.test(r.targetId)))throw new PlatformCliError('등록 프로젝트를 선택하세요.');
  if(r.operation==='check-start'&&r.targetId!==undefined&&!/^[A-Za-z0-9_-]+$/.test(platformCliText(r.targetId,200)))throw new PlatformCliError('등록 프로젝트를 선택하세요.');
  if(agent&&r.operation==='login-add-start'&&r.provider==='google-workspace')throw new PlatformCliError('Google 계정 추가는 앱에서 진행하세요.');
  if(['login-start','login-add-start','login-onboarding-start','connect-native','connect-native-start'].includes(r.operation))platformCliAccountPurpose(r.purpose,r.provider);
  if(r.folderPath!==undefined&&(typeof r.folderPath!=='string'||r.folderPath.length>2048||/[\x00\r\n]/.test(r.folderPath)))throw new PlatformCliError('워크트리 위치를 확인하세요.');
  if(JSON.stringify(r).length>24_576)throw new PlatformCliError('CLI 계정 요청이 너무 큽니다.');
  return {...r};
}
