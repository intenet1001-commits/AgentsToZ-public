import {PlatformCliError,platformCliEmail} from './platformCliProtocol';
import {GOOGLE_WORKSPACE_ADDITIONAL_READ_ACCESS,type GoogleWorkspaceCheckService,type GoogleWorkspaceReadService} from './googleWorkspaceSetupSteps';

type Read = (method:string[], params:Record<string,string|number>)=>Promise<Record<string,unknown>>;

export class GoogleWorkspaceReadAccessError extends PlatformCliError {
  constructor(readonly service:GoogleWorkspaceReadService, message:string) {
    super(message);
  }
}

const samples = {
  Docs: {mime:'document',method:['docs','documents','get'],parameter:'documentId',field:'documentId'},
  Sheets: {mime:'spreadsheet',method:['sheets','spreadsheets','get'],parameter:'spreadsheetId',field:'spreadsheetId'},
  Slides: {mime:'presentation',method:['slides','presentations','get'],parameter:'presentationId',field:'presentationId'},
  Forms: {mime:'form',method:['forms','forms','get'],parameter:'formId',field:'formId'},
} as const;

// Only recognized Google error codes select guidance. Provider messages never leave the host.
export function projectReadFailure(service:GoogleWorkspaceCheckService,providerOutput?:string):PlatformCliError {
  let reason:unknown;
  let serviceOff=false;
  try {
    const error=JSON.parse(providerOutput??'{}').error;
    const details=Array.isArray(error?.details)?error.details:[];
    reason=details.find((detail:{reason?:unknown}|null)=>detail?.reason==='SERVICE_DISABLED'||detail?.reason==='ACCESS_TOKEN_SCOPE_INSUFFICIENT')?.reason??error?.reason;
    serviceOff=service==='Chat'&&typeof error?.message==='string'&&error.message.toLowerCase().includes('google chat is turned off');
  } catch { /* A missing structured reason uses the general recovery text. */ }
  if(serviceOff)return new PlatformCliError('Gmail 설정 → 모든 설정 보기 → Chat and Meet에서 Google Chat 사용 여부를 확인하고 이 계정으로 다시 검사하세요. / Review Google Chat in this account’s Gmail settings.');
  if(reason==='SERVICE_DISABLED'||reason==='accessNotConfigured')return new PlatformCliError('헬프데스크의 Google 콘솔 안내에서 연결한 프로젝트의 '+service+' API 사용 설정을 확인한 뒤 다시 검사하세요. / Enable the '+service+' API in the connected Google Cloud project, then retry.');
  if(reason==='ACCESS_TOKEN_SCOPE_INSUFFICIENT'||reason==='insufficientPermissions'){
    const option=GOOGLE_WORKSPACE_ADDITIONAL_READ_ACCESS.find(option=>option.label===service);
    if(option){
      return new GoogleWorkspaceReadAccessError(option.id,
        service+' 읽기 권한이 부족합니다. 「Google Workspace 가입·연결 → Gmail·Forms 등 추가 읽기 권한」에서 '+service+'와 계속 쓸 권한을 고르고 같은 Google 계정으로 승인하세요. 프로젝트의 「사용할 계정」에서 새로 인증한 항목을 고른 뒤 「프로젝트에 연결」을 누르고 다시 검사하세요. / '
        + 'Read access for '+service+' is missing. In Google Workspace setup, select '+service+' and any read permissions you still need, then approve them with the same Google account. Select the newly verified entry under Account, click Connect to project, then retry.',
      );
    }
    return new PlatformCliError('이 계정의 '+service+' 읽기 권한을 확인하세요. 필요한 읽기 권한을 선택하고 같은 Google 계정에서 승인한 뒤 다시 검사하세요. / Review and approve read access for '+service+' on the same Google account, then retry.');
  }
  return new PlatformCliError(service+' 읽기를 확인하지 못했습니다. Google Console의 API 사용 설정과 이 계정의 읽기 권한을 확인하세요. / Check API enablement and read access for '+service+'.');
}

/** Verify a single selected service. Only the success verdict leaves the host. */
export async function verifyGoogleWorkspaceService(service:GoogleWorkspaceCheckService,expected:string,read:Read):Promise<void>{
  const identity=await read(['drive','about','get'],{fields:'user(emailAddress)'});
  let email:string;
  try { email=platformCliEmail((identity.user as {emailAddress?:unknown}|undefined)?.emailAddress); }
  catch { throw new PlatformCliError('Drive 사용자 정보를 읽지 못했습니다. / Could not read the Drive user identity.'); }
  if(email!==expected)throw new PlatformCliError('Drive 응답의 계정이 프로젝트에 연결한 계정과 다릅니다. / Drive returned a different account.');
  if(service==='Drive')return;

  if(service==='Forms'||service==='Docs'||service==='Sheets'||service==='Slides'){
    const sample=samples[service];
    const list=await read(['drive','files','list'],{q:"trashed = false and mimeType = 'application/vnd.google-apps."+sample.mime+"'",pageSize:1,fields:'files(id)'});
    if(!Array.isArray(list.files))throw projectReadFailure('Drive');
    if(!list.files.length)throw new PlatformCliError(service+' 확인에 사용할 파일을 찾지 못했습니다. 이 계정으로 파일 하나를 만들거나 공유받은 뒤 다시 확인하세요. / Create or share a '+service+' file with this account, then retry.');
    const fileId=list.files[0]?.id;
    if(typeof fileId!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(fileId))throw projectReadFailure('Drive');
    const reply=await read([...sample.method],{[sample.parameter]:fileId,fields:sample.field});
    if(reply[sample.field]!==fileId)throw projectReadFailure(service);
    return;
  }

  if(service==='Gmail'){
    const reply=await read(['gmail','users','getProfile'],{userId:'me',fields:'emailAddress'});
    if(typeof reply.emailAddress!=='string'||reply.emailAddress.toLowerCase()!==expected)throw projectReadFailure(service);
  }else if(service==='Calendar'){
    const reply=await read(['calendar','calendarList','list'],{maxResults:1,fields:'kind'});
    if(reply.kind!=='calendar#calendarList')throw projectReadFailure(service);
  }else if(service==='Tasks'){
    const reply=await read(['tasks','tasklists','list'],{maxResults:1,fields:'kind'});
    if(reply.kind!=='tasks#taskLists')throw projectReadFailure(service);
  }else if(service==='People'){
    const reply=await read(['people','people','get'],{resourceName:'people/me',personFields:'names',fields:'resourceName'});
    if(typeof reply.resourceName!=='string'||!/^people\/[A-Za-z0-9_-]+$/.test(reply.resourceName))throw projectReadFailure(service);
  }else if(service==='Chat'){
    const reply=await read(['chat','spaces','list'],{pageSize:1,fields:'spaces(spaceType)'});
    // An empty protobuf list can be encoded as an empty JSON object.
    if(Object.keys(reply).some(key=>key!=='spaces'))throw projectReadFailure(service);
    if(reply.spaces!==undefined&&(!Array.isArray(reply.spaces)||reply.spaces.length>1||reply.spaces.some(space=>typeof space?.spaceType!=='string')))throw projectReadFailure(service);
  }
}
