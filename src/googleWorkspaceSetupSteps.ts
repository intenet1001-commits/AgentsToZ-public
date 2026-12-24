/** Google’s single-user Desktop OAuth setup, linked from the official Workspace CLI guide. */
export const GOOGLE_WORKSPACE_PERSONAL_SETUP_URL = 'https://console.cloud.google.com/auth/overview/personal?apis=ws%2Cwsmcp%2Ctasksmcp&clientType=desktop&isAgent=true';
export const GOOGLE_WORKSPACE_BUSINESS_SIGNUP_URL = 'https://workspace.google.com/business/signup/welcome';
export const GOOGLE_CLOUD_PROJECT_PICKER_PATH = '/projectselector2/home/dashboard';
export const GOOGLE_CLOUD_PROJECT_PICKER_URL = 'https://console.cloud.google.com'+GOOGLE_CLOUD_PROJECT_PICKER_PATH;

/** Public service names only. Enabling an API never grants access to a person's data. */
export const GOOGLE_WORKSPACE_APIS = [
  ['Drive','drive.googleapis.com'],['Docs','docs.googleapis.com'],['Sheets','sheets.googleapis.com'],
  ['Slides','slides.googleapis.com'],['Gmail','gmail.googleapis.com'],['Calendar','calendar-json.googleapis.com'],
  ['Forms','forms.googleapis.com'],['Tasks','tasks.googleapis.com'],['People','people.googleapis.com'],['Chat','chat.googleapis.com'],
] as const;
export type GoogleWorkspaceCheckService=typeof GOOGLE_WORKSPACE_APIS[number][0];
export const isGoogleWorkspaceCheckService=(value:unknown):value is GoogleWorkspaceCheckService=>GOOGLE_WORKSPACE_APIS.some(([name])=>name===value);
export type GoogleWorkspaceApiId=typeof GOOGLE_WORKSPACE_APIS[number][1];

export const GOOGLE_WORKSPACE_ADDITIONAL_READ_ACCESS = [
  {id:'gmail',label:'Gmail',scope:'gmail.metadata',ko:'제목과 라벨 등 메타데이터',en:'Message metadata such as subjects and labels'},
  {id:'forms',label:'Forms',scope:'forms.body.readonly',ko:'양식 내용',en:'Form contents'},
  {id:'docs',label:'Docs',scope:'documents.readonly',ko:'문서 읽기',en:'Read documents'},
  {id:'sheets',label:'Sheets',scope:'spreadsheets.readonly',ko:'스프레드시트 읽기',en:'Read spreadsheets'},
  {id:'slides',label:'Slides',scope:'presentations.readonly',ko:'프레젠테이션 읽기',en:'Read presentations'},
  {id:'calendar',label:'Calendar',scope:'calendar.calendarlist.readonly',ko:'캘린더 목록',en:'Calendar list'},
  {id:'tasks',label:'Tasks',scope:'tasks.readonly',ko:'할 일 읽기',en:'Read tasks'},
  {id:'chat',label:'Chat',scope:'chat.spaces.readonly',ko:'채팅 공간 목록과 정보',en:'Chat spaces and their metadata'},
] as const;
export type GoogleWorkspaceReadService = typeof GOOGLE_WORKSPACE_ADDITIONAL_READ_ACCESS[number]['id'];

export function parseGoogleWorkspaceReadServices(value:unknown):GoogleWorkspaceReadService[]|null {
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>GOOGLE_WORKSPACE_ADDITIONAL_READ_ACCESS.length)return null;
  const selected=new Set<unknown>(value);
  const known=GOOGLE_WORKSPACE_ADDITIONAL_READ_ACCESS.map(option=>option.id).filter(id=>selected.has(id));
  return known.length===value.length?known:null;
}

export function googleWorkspaceReadScopeArgument(services:readonly GoogleWorkspaceReadService[]):string {
  const selected=GOOGLE_WORKSPACE_ADDITIONAL_READ_ACCESS.filter(option=>services.includes(option.id)).map(option=>option.scope);
  return ['drive.readonly',...selected].map(scope=>'https://www.googleapis.com/auth/'+scope).join(',');
}

export function googleSetupConsoleUrl(path:string,projectId:string){
  if(projectId&&!/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(projectId))return null;
  if(![GOOGLE_CLOUD_PROJECT_PICKER_PATH,'/auth/branding','/auth/audience','/auth/clients'].includes(path)
    &&!GOOGLE_WORKSPACE_APIS.some(([,id])=>path==='/apis/library/'+id))return null;
  return 'https://console.cloud.google.com'+path+(projectId?'?project='+encodeURIComponent(projectId):'');
}
