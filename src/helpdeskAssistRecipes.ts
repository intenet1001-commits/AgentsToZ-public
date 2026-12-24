import {GOOGLE_WORKSPACE_APIS,type GoogleWorkspaceApiId} from './googleWorkspaceSetupSteps';
import {PLATFORM_SIGNUP_URLS} from './platformCliSetupGuide';
import {GOOGLE_PROJECT_ID,type AssistCheckId,type AssistDecisions,type AssistIntent,type AssistService,type AssistStepKind,type AssistSupport,type AssistWaiting} from './helpdeskAssistProtocol';
export {GOOGLE_PROJECT_ID};
/** Reviewed recipes: every address, every element pattern and every hand-off is written here, never produced by a model.
 * A step names where it may arrive (`allow`, checked against the arrived origin+path before anything is observed), the
 * elements it may act on in order (`targets`, by role and accessible name), what means it is already done, and the
 * elements it never touches during automatic preparation (`stopBefore`). The person's click or an explicit approval is
 * required before a reserved action. */
export type AssistValueSource='project-name'|'app-name'|'support-email'|'contact-email'|'test-user-email';
/** `click` the matching element; `fill` types the host's value for `value` into it; `choose` clicks the element whose
 * accessible name is exactly that value (an email in a list). Values come from the person's decisions and the intent's
 * email, resolved by the host; a model never sees or supplies them. */
export type AssistTarget={action:'click'|'fill'|'choose';roles:readonly string[];name?:RegExp;value?:AssistValueSource;when?:(c:AssistContext)=>boolean;semanticGoal?:string};
export type AssistContext={projectId?:string;decisions:AssistDecisions;email?:string};
export type AssistDestination={origin:string;path:RegExp;googleProjectId?:string};
export type AssistRecipeStep={id:string;title:string;kind:AssistStepKind;
 url?:(c:AssistContext)=>string|null;allow?:readonly AssistDestination[];targets?:readonly AssistTarget[];
 /** Seen on arrival or after the targets: the step's work is already in place. */
 done?:{roles:readonly string[];name:RegExp}|((c:AssistContext&{url:string})=>boolean);stopBefore?:RegExp;
 /** After arriving (and after the targets, if any), the person decides or confirms and presses 이어서 진행. */
 decision?:{reason:AssistWaiting['reason'];note:string;skip?:(c:AssistContext)=>boolean};
 /** Some official pages must go straight to the person, before reading any page content. */
 handOffBeforeObservation?:boolean;
 /** Reviewed button to point out after this step hands over. It never authorizes a click. */
 manualButton?:RegExp;
 /** The project this step works in must be known first. */
 needsProject?:boolean;exactGoogleProject?:boolean;human?:string;check?:AssistCheckId;app?:'google-client'|'google-login'|'cli-login'|'github-project'|'ai-login'|'install';
 /** Directions for an expected manual step. They never come from browser content. */
 clickGuide?:string;};
export type AssistRecipe={id:string;version:number;service:AssistService;support:AssistSupport;title:string;summary:{together:string;yours:string};
 /** The surfaces a person may still see after the help: what this recipe never sets up. */
 notIncluded:string;steps:readonly AssistRecipeStep[]};

const CONSOLE='https://console.cloud.google.com';
const consoleUrl=(path:string,projectId?:string)=>projectId&&!GOOGLE_PROJECT_ID.test(projectId)?null:CONSOLE+path+(projectId?'?project='+encodeURIComponent(projectId):'');
const consolePath=(path:RegExp):AssistDestination=>({origin:CONSOLE,path});
export const GOOGLE_PROJECT_CREATE_PAGE=consolePath(/^\/projectcreate\/?$/);
const GOOGLE_PROJECT_DASHBOARD=consolePath(/^\/(?:projectselector2\/home\/dashboard|home\/dashboard|welcome)\/?$/);
export function googleProjectFromDashboard(raw:string){return assistAllowed(raw,[GOOGLE_PROJECT_DASHBOARD])?googleProjectFromUrl(raw):null;}
/** The one value read from a Console address: its validated `project` parameter. No other query or fragment is read. */
export function googleProjectFromUrl(raw:string):string|null{
 try{const u=new URL(raw);if(u.origin!==CONSOLE)return null;const p=u.searchParams.get('project');return p&&GOOGLE_PROJECT_ID.test(p)?p:null;}catch{return null;}
}
/** Origin and path only — what a log, receipt or AI may see of an address. */
export function assistAddress(raw:string):string{try{const u=new URL(raw);return ['http:','https:'].includes(u.protocol)?(u.origin+u.pathname).slice(0,300):u.protocol;}catch{return '';}}
export function assistAllowed(raw:string,allow:readonly AssistDestination[]|undefined):boolean{
 if(!allow?.length)return false;try{const u=new URL(raw);return u.protocol==='https:'&&!u.username&&!u.password&&allow.some(d=>d.origin===u.origin&&d.path.test(u.pathname)&&(!d.googleProjectId||u.searchParams.get('project')===d.googleProjectId));}catch{return false;}
}
/** Sign-in, consent and challenge pages: the help stops before reading them and the person continues. */
const SIGN_IN_HOSTS=['accounts.google.com','accounts.youtube.com','myaccount.google.com','appleid.apple.com','login.microsoftonline.com','github.com/login','github.com/session','github.com/sessions','supabase.com/dashboard/sign-in','vercel.com/login'];
function knownSignInUrl(url:URL):boolean {
 if(url.protocol!=='https:'||url.username||url.password||url.port)return false;
 const hostPath=(url.hostname+url.pathname).toLowerCase();
 return SIGN_IN_HOSTS.some(page=>page.includes('/')?hostPath.startsWith(page):url.hostname===page);
}
/** A sign-in page recognizable from its official address, independently of its appearance. */
export function assistKnownSignInPage(raw:string):boolean {
 try{return knownSignInUrl(new URL(raw));}catch{return false;}
}
export function assistSignInPage(raw:string):boolean{
 try{const u=new URL(raw);return knownSignInUrl(u)||/\/(o\/)?oauth2?\b|\/signin\b|\/challenge\b|\/consent\b|\/authorize\b/i.test(u.pathname);}catch{return true;}
}
/** Text that means a secret is on screen (client secret, token). The observation is dropped before any model sees it. */
export const ASSIST_SECRET_TEXT=/GOCSPX-|client[_ -]?secret|클라이언트 보안 비밀|보안 비밀번호|ya29\.|1\/\/0[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{20,}|github_pat_|sbp_[a-f0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|"private_key"|refresh_token|access_token|one-time code|인증 코드|verification code/i;

/** A name that starts with one of the given labels, then ends or goes on after a space, `*`, `:` or `(`. No `\\b`: it
 * means nothing after a Korean letter. */
const label=(...names:string[])=>new RegExp(`^(?:${names.map(n=>n.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')})(?=$|[\\s*:(])`,'iu');
const exact=(...names:string[])=>new RegExp(`^(?:${names.map(n=>n.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')})$`,'iu');
const NEXT=exact('next','다음','continue','계속');
const hasApp=(c:AssistContext)=>!!c.decisions.appName,hasEmail=(c:AssistContext)=>!!c.email;
export const GWS_TARGETS={applicationType:label('application type','애플리케이션 유형','어플리케이션 유형'),desktop:exact('desktop app','데스크톱 앱','데스크톱 애플리케이션')};
function workspaceApiStep(name:string,api:GoogleWorkspaceApiId):AssistRecipeStep{
 const drive=api==='drive.googleapis.com';
 const escaped=api.replaceAll('.','\\.');
 return {id:drive?'api':'api-'+api,title:name+' API 사용 설정',kind:'browser',needsProject:true,exactGoogleProject:true,
  url:c=>consoleUrl('/apis/library/'+api,c.projectId),
  allow:[consolePath(new RegExp('^/apis/library/'+escaped+'/?$')),consolePath(new RegExp('^/apis/api/'+escaped+'(?:/[a-z-]+)?/?$'))],
  targets:[{action:'click',roles:['button','link'],name:exact('사용','사용 설정','enable'),semanticGoal:'Enable the '+name+' API on this project'}],
  done:{roles:['button','link'],name:exact('관리','manage','api 사용 설정됨','api enabled','disable api','api 사용 중지')},
  clickGuide:'Google Cloud → API 라이브러리 → '+name+' 페이지 제목 아래의 「사용」(Enable). 「관리」(Manage)가 보이면 이미 사용 중입니다.',
  ...(drive?{check:'console'}:{})};
}
const GWS:AssistRecipe={id:'gws-desktop-client',version:2,service:'google-workspace',support:'assisted',title:'Google Workspace 연결',
 summary:{together:'프로젝트 준비 → Drive 및 고른 API 사용 설정 → 정한 앱 이름·이메일·사용자 유형 입력 → 데스크톱 앱 클라이언트 입력 준비',yours:'새 프로젝트 정보 확인과 생성 승인, 로그인·추가 인증, Google 정책과 접근 권한 동의, 클라이언트 만들기·JSON 다운로드와 앱 첨부'},
 notIncluded:'이 지원은 Supabase Google 로그인, iPhone 로그인, 앱 데이터 저장소를 설정하지 않습니다. Mac 전체 로그인 전환도 하지 않습니다.',
 steps:[
  {id:'state',title:'현재 상태 확인',kind:'check',human:'gws 설치·저장된 클라이언트·연결된 계정을 읽기만 합니다.'},
  {id:'project',title:'Console 프로젝트',kind:'browser',
   url:c=>c.decisions.project?.mode==='new'?consoleUrl('/projectcreate'):consoleUrl('/home/dashboard',c.decisions.project?.mode==='existing'?c.decisions.project.id:undefined),
   allow:[GOOGLE_PROJECT_DASHBOARD,GOOGLE_PROJECT_CREATE_PAGE],
   done:c=>c.decisions.project?.mode==='existing'&&googleProjectFromDashboard(c.url)===c.decisions.project.id,
   targets:[{action:'fill',roles:['textbox'],name:label('project name','프로젝트 이름'),value:'project-name',when:c=>c.decisions.project?.mode==='new'}],stopBefore:exact('create','만들기','생성'),
   decision:{reason:'decision',note:'프로젝트 화면이 열리면 「직접 마쳤어요 · 이어서 진행」을 눌러 주세요. Google Cloud 첫 이용 약관이 나오면 내용을 읽고 실제 용도에 맞게 직접 답하세요.'}},
  workspaceApiStep('Drive','drive.googleapis.com'),
  {id:'branding',title:'동의 화면 · 앱 이름과 이메일',kind:'browser',needsProject:true,url:c=>consoleUrl('/auth/branding',c.projectId),allow:[consolePath(/^\/auth\/(branding|overview)\/?$/)],
   targets:[
    {action:'click',roles:['button','link'],name:exact('get started','시작하기'),semanticGoal:'Open the Google Auth Platform app setup form'},
    {action:'fill',roles:['textbox'],name:label('app name','앱 이름'),value:'app-name',when:hasApp},
    {action:'click',roles:['combobox','listbox','button'],name:label('user support email','사용자 지원 이메일'),when:hasEmail},
    {action:'choose',roles:['option','menuitem'],value:'support-email',when:hasEmail},
    {action:'click',roles:['button'],name:NEXT},
    {action:'click',roles:['radio'],name:label('external','외부'),when:c=>c.decisions.audience==='external'},
    {action:'click',roles:['radio'],name:label('internal','내부'),when:c=>c.decisions.audience==='internal'},
    {action:'click',roles:['button'],name:NEXT},
    {action:'fill',roles:['textbox'],name:label('email addresses','이메일 주소'),value:'contact-email',when:hasEmail},
    {action:'click',roles:['button'],name:NEXT},
   ],stopBefore:/^(?:create|만들기|생성|save|저장)$|user data policy|사용자 데이터 정책|i agree|동의합니다/iu,
   clickGuide:'Google 인증 플랫폼 → 브랜딩 → 마지막 「완료」(Finish) 단계에서 정책 동의 체크박스 → 「계속」 → 「만들기」(Create). 기존 설정을 편집한 경우에는 「저장」(Save).',
   decision:{reason:'decision',note:'앱 이름·이메일·사용자 유형을 확인하고 내용을 읽은 뒤 직접 진행하세요. 브랜딩이 이미 완료돼 있으면 「직접 마쳤어요 · 이어서 진행」을 눌러 주세요.'}},
  {id:'audience',title:'동의 화면 · 테스트 사용자',kind:'browser',needsProject:true,url:c=>consoleUrl('/auth/audience',c.projectId),allow:[consolePath(/^\/auth\/audience\/?$/)],
   targets:[
    {action:'click',roles:['button'],name:label('add users','사용자 추가','+ add users'),when:c=>hasEmail(c)&&c.decisions.audience!=='internal',semanticGoal:'Open the form for adding OAuth test users to the testing list'},
    {action:'fill',roles:['textbox','combobox'],name:label('email','이메일','add users','사용자 추가'),value:'test-user-email',when:c=>hasEmail(c)&&c.decisions.audience!=='internal'},
   ],stopBefore:exact('save','저장','publish app','앱 게시','게시'),
   manualButton:exact('save','저장'),
   clickGuide:'Google 인증 플랫폼 → 대상(Audience) → 테스트 사용자(Test users) → 사용자 추가(Add users). 이메일 입력 창 아래의 「저장」(Save).',
   decision:{reason:'policy',note:'외부 앱이 테스트 중이면 연결할 이메일을 목록에서 확인하세요. 내부 앱에는 테스트 사용자 추가가 필요하지 않습니다.'}},
  {id:'client',title:'데스크톱 앱 클라이언트 입력 준비',kind:'browser',needsProject:true,url:c=>consoleUrl('/auth/clients/create',c.projectId),allow:[consolePath(/^\/auth\/clients\/create\/?$/)],
   targets:[{action:'click',roles:['combobox','listbox','button'],name:GWS_TARGETS.applicationType},{action:'click',roles:['option','menuitem','radio'],name:GWS_TARGETS.desktop}],
   stopBefore:exact('create','만들기','생성'),
   clickGuide:'Google 인증 플랫폼 → 클라이언트 → 데스크톱 앱 유형과 이름 확인 → 양식의 「만들기」(Create) → 생성 결과의 「JSON 다운로드」(Download JSON).',
   decision:{reason:'secret',note:'파일을 받은 뒤 생성 결과 창을 닫고 「직접 마쳤어요 · 이어서 진행」을 누르세요. 받은 파일은 다음 단계의 「파일 선택」에서 첨부합니다.'}},
  {id:'attach',title:'JSON을 앱에 직접 첨부',kind:'app',app:'google-client',check:'client',human:'내려받은 데스크톱 앱 JSON을 아래 첨부 칸에 직접 선택하거나 끌어 놓으세요. 웹 클라이언트·서비스 계정 키는 받지 않습니다.'},
  {id:'login',title:'공식 Google 인증',kind:'app',app:'google-login',check:'login',human:'연결할 이메일로 「브라우저로 계정 연결」을 누르고 계정 선택·비밀번호·2단계 인증·권한 승인을 직접 마쳐 주세요.'},
  {id:'verify',title:'실제 연결 확인',kind:'verify',check:'connection',human:'연결한 계정으로 Drive 사용자 정보를 읽어 이메일을 확인합니다. 프로젝트를 골랐다면 해당 프로젝트 폴더에서 읽기를 실행합니다.'},
  {id:'return',title:'원래 화면으로',kind:'return'},
 ]};
const PLATFORM_SIGNUP_NOTES={
 github:'계정이 없다면 「Continue with Google」 또는 이메일로 GitHub 가입을 마치세요.',
 supabase:'GitHub 계정이 있다면 「Continue with GitHub」를 선택할 수 있습니다. 처음이면 「New organization」에서 「Free - $0/month」를 골라 조직을 준비하세요.',
 vercel:'Google 로그인 뒤 휴대전화 인증이 나오면 Vercel 화면에 문자 코드를 직접 입력하세요. 개인·비상업 용도라면 「Choose a plan」에서 기본 선택을 확인하고 「Hobby」를 직접 고르세요. 팀 메뉴에 Hobby 배지가 표시되는지 확인합니다.',
} as const;
const serviceRecipe=(service:keyof typeof PLATFORM_SIGNUP_NOTES,title:string):AssistRecipe=>({id:`${service}-account`,version:1,service,support:'guided',title,
 summary:{together:'공식 가입·로그인 화면 열기 → 기존 공식 CLI 로그인 연결 → 실제 계정 검사',yours:'가입·로그인·추가 인증·접근 승인'},
 notIncluded:'가입 화면을 연 것만으로 연결되지 않습니다. 실제 공식 로그인과 계정 검사가 끝나야 완료됩니다. 다른 프로젝트·이 Mac의 기본 로그인은 바꾸지 않습니다.',
 steps:[
  {id:'state',title:'현재 상태 확인',kind:'check',human:'CLI 설치와 이미 연결한 계정을 읽기만 합니다.'},
  {id:'signup',title:'공식 가입·로그인 화면',kind:'browser',url:()=>PLATFORM_SIGNUP_URLS[service],allow:[{origin:new URL(PLATFORM_SIGNUP_URLS[service]).origin,path:/^\/.*/}],
   decision:{reason:'sign-in',note:`${PLATFORM_SIGNUP_NOTES[service]} 계정이 이미 있다면 이 단계를 건너뛸 수 있습니다. 마치면 「이어서 진행」을 눌러 주세요.`}},
  {id:'login',title:'공식 CLI 로그인',kind:'app',app:'cli-login',check:'login',human:'아래 「브라우저에서 로그인」으로 공식 인증을 직접 마쳐 주세요. 추가한 계정은 처음 고른 적용 범위에만 쓰입니다.'},
  {id:'verify',title:'실제 계정 확인',kind:'verify',check:'connection'},
  {id:'return',title:'원래 화면으로',kind:'return'},
 ]});
const GITHUB_GUIDED:AssistRecipe={
 id:'github-guided-onboarding',version:1,service:'github',support:'guided',title:'GitHub 가입·연결',
 summary:{together:'저장된 계정 확인 → 아젠투지 브라우저에서 가입과 승인 안내 → 선택한 계정과 저장소 확인',yours:'가입 정보, 인증 메일, 보안 확인, 계정 승인'},
 notIncluded:'공식 인증이 끝나면 연결 정보가 키체인에 보호되어 저장됩니다. 다음 프로젝트에서도 이 계정을 사용할 수 있습니다.',
 steps:[
  {id:'state',title:'현재 상태 확인',kind:'check'},
  {id:'signup',title:'GitHub 공식 회원가입',kind:'browser',
   url:()=>PLATFORM_SIGNUP_URLS.github,allow:[{origin:'https://github.com',path:/^\/signup\/?$/}],
   decision:{reason:'sign-in',note:githubSignupHint(PLATFORM_SIGNUP_URLS.github)}},
  {id:'login',title:'GitHub 계정 승인·저장',kind:'app',app:'cli-login',check:'login',
   human:'저장된 GitHub 계정을 선택하거나 현재 브라우저에서 사용할 계정을 직접 승인해 주세요.'},
  {id:'bind-github',title:'이 프로젝트에 계정 적용',kind:'app',app:'github-project',human:'GitHub 저장소와 계정을 확인한 뒤 이 프로젝트에 적용하세요.'},
  {id:'verify',title:'실제 GitHub 연결 확인',kind:'verify',check:'connection'},
  {id:'return',title:'원래 화면으로',kind:'return'},
 ]};
export function githubSignupHint(raw:string){
 let path:string;
 try{
  const url=new URL(raw);
  if(url.origin!=='https://github.com'||url.username||url.password)return '';
  path=url.pathname.toLowerCase();
 }catch{return '';}
 if(/^\/account_verifications|^\/setup\/verify/.test(path))return 'GitHub 확인 메일이 도착한 받은편지함을 직접 확인하세요. 인증 링크나 코드는 GitHub 공식 화면에서 사용한 뒤 이 창으로 돌아오세요.';
 if(/^\/login|^\/session/.test(path))return 'GitHub 창에서 연결할 계정으로 로그인하고 추가 인증이 나오면 완료하세요.';
 if(/^\/signup/.test(path))return 'GitHub 회원가입 화면에서 「Continue with Google」로 가입할 Google 계정을 고르거나 이메일로 가입하세요. GitHub 사용자 이름·국가와 약관을 확인한 뒤 계정을 만듭니다. Google 로그인에는 GitHub용 비밀번호 입력이 필요하지 않습니다. 대시보드에 방금 만든 사용자 이름이 보이면 「이어서 진행」을 누르세요.';
 if(/^\/dashboard|^\/welcome|^\/settings/.test(path))return 'GitHub 계정 화면이 열렸습니다. 이 계정을 아젠투지에 연결하려면 이어서 진행하세요.';
 return 'GitHub가 연 화면에서 가입 또는 본인 확인을 진행하세요. 완료한 뒤 이 안내 창으로 돌아오세요.';
}
const aiRecipe=(service:'codex'|'claude',title:string):AssistRecipe=>({id:`${service}-cli`,version:1,service,support:'guided',title,
 summary:{together:'설치 상태 확인 → 공식 로그인 시작 → 공식 CLI 로그인 상태 확인',yours:'공식 로그인 화면의 계정 선택과 승인, 첫 요청으로 실제 응답 확인'},
 notIncluded:'다른 AI를 먼저 설치하라고 요구하지 않습니다. 설치와 로그인 상태는 각각 확인하지만, 모델의 실제 응답은 새 AI 호출이 되므로 이 도움에서 시험하지 않습니다.',
 steps:[
  {id:'state',title:'현재 상태 확인',kind:'check'},
  {id:'install',title:'프로그램 준비',kind:'app',app:'install',human:'필요한 항목을 고르고 「선택한 프로그램 준비」를 누릅니다. Mac 승인 창은 직접 확인해 주세요.'},
  {id:'login',title:'공식 로그인',kind:'app',app:'ai-login',check:'login',human:'공식 로그인 화면에서 계정을 고르고 승인해 주세요.'},
  {id:'verify',title:'실제 응답 확인 범위',kind:'verify',check:'connection'},
  {id:'return',title:'원래 화면으로',kind:'return'},
 ]});
const entryRecipe=(service:'agy'|'hermes'|'api-key'|'mobile-google',title:string,note:string):AssistRecipe=>({id:`${service}-entry`,version:1,service,support:'entry',title,
 summary:{together:'해당 준비 화면의 안내를 같은 지원 화면에서 보여 줍니다',yours:'공식 화면의 가입·발급·승인과 앱 입력'},notIncluded:note,
 steps:[{id:'guide',title:'안내 따라 직접 진행',kind:'app',human:note},{id:'return',title:'원래 화면으로',kind:'return'}]});

const CLOUDFLARE:AssistRecipe={
 id:'cloudflare-private-network',version:1,service:'cloudflare',support:'entry',title:'Cloudflare 사설망 준비',
 summary:{together:'Cloudflare 공식 가입 화면과 Zero Trust 대시보드를 차례로 엽니다.',yours:'가입·인증, 플랜 선택, 터널 설정, 휴대폰 연결 확인'},
 notIncluded:'마지막에는 Mac 화면 연결 안내로 돌아갑니다. 실제 확인은 셀룰러에서 Mac 화면을 열고 클릭을 한 번 해 보세요.',
 steps:[
  {id:'signup',title:'Cloudflare 공식 가입',kind:'browser',url:()=> 'https://dash.cloudflare.com/sign-up',
   allow:[{origin:'https://dash.cloudflare.com',path:/^\/(?:sign-up|login|[0-9a-f]{32}(?:\/home)?)?\/?$/i}],handOffBeforeObservation:true,
   decision:{reason:'sign-in',note:'가입 화면의 이메일·비밀번호, 사람 확인과 약관은 직접 처리하세요. 확인 이메일까지 마치거나 기존 계정에 로그인했다면 헬프데스크로 돌아와 「직접 마쳤어요 · 이어서 진행」을 누르세요.'}},
  {id:'zero-trust',title:'Cloudflare One에서 Zero Trust 조직 확인',kind:'browser',url:()=> 'https://one.dash.cloudflare.com/',
   allow:[{origin:'https://one.dash.cloudflare.com',path:/^\//},{origin:'https://dash.cloudflare.com',path:/^\/(?:(?:[0-9a-f]{32}\/)?one(?:\/|$)|login\/?$|$)/i}],handOffBeforeObservation:true,
   decision:{reason:'policy',note:'이미 설정한 Zero Trust 조직이 있으면 그 조직을 열어 주세요. 처음이면 플랜과 조직 이름을 직접 선택하세요. Free 플랜도 결제정보 입력 화면이 표시될 수 있습니다.'},
   clickGuide:'Cloudflare One → Get started with Zero Trust → Choose a plan에서 플랜을 확인하세요.'},
  {id:'return',title:'Mac 화면 연결 안내로 돌아가기',kind:'return'},
 ]};

export const ASSIST_RECIPES:readonly AssistRecipe[]=[GWS,CLOUDFLARE,serviceRecipe('github','GitHub 계정 연결'),serviceRecipe('supabase','Supabase 계정 연결'),serviceRecipe('vercel','Vercel 계정 연결'),
 aiRecipe('codex','Codex 준비'),aiRecipe('claude','Claude 준비'),
 entryRecipe('agy','Antigravity(agy) 준비','자동 진행과 실제 검사기는 아직 연결하지 않았습니다. 도구 준비 화면의 설치·로그인 결과를 확인하세요.'),
 entryRecipe('hermes','Hermes 준비','자동 진행과 실제 검사기는 아직 연결하지 않았습니다. Hermes 공식 설정과 앱의 상태 확인을 따로 진행하세요.'),
 entryRecipe('api-key','API 키 준비','공식 화면에서 직접 발급하고 앱의 보안 입력란에만 저장하세요. 키를 AI 대화에 넣지 않습니다. 저장 뒤 해당 기능의 연결 확인을 실행하세요.'),
 entryRecipe('mobile-google','모바일 Google 로그인 준비','웹 애플리케이션 클라이언트·Supabase Provider·허용 사용자·실제 폰 로그인은 각각 다른 확인입니다. 헬프데스크의 모바일 연결 화면을 이어서 사용하세요.')];
export function assistRecipe(intent:Pick<AssistIntent,'service'> & Partial<Pick<AssistIntent,'goal'>>,decisions?:AssistDecisions):AssistRecipe{
 if(intent.service==='github'&&intent.goal==='signup')return GITHUB_GUIDED;
 const r=ASSIST_RECIPES.find(x=>x.service===intent.service);
 if(!r)throw Error('이 서비스의 도움 레시피가 없습니다.');
 const selected=decisions?.workspaceApis;
 if(r!==GWS||!selected?.length)return r;
 const extra=GOOGLE_WORKSPACE_APIS.filter(([,id])=>id!=='drive.googleapis.com'&&selected.includes(id));
 if(!extra.length)return r;
 return {...r,version:r.version+1,steps:r.steps.flatMap(step=>step.id==='api'?[step,...extra.map(([name,id])=>workspaceApiStep(name,id))]:[step])};
}
/** A recipe step that may be automated must name its destinations; one without targets or a decision would hold control silently. */
export function validateRecipes(recipes:readonly AssistRecipe[]=[...ASSIST_RECIPES,GITHUB_GUIDED]):string[]{
 const problems:string[]=[];
 for(const r of recipes)for(const s of r.steps){
  if(s.handOffBeforeObservation&&(!s.decision||s.targets?.length||s.done))problems.push(`${r.id}/${s.id}: manual page requires a decision without observation or actions`);
  if(s.kind==='browser'&&!s.allow?.length)problems.push(`${r.id}/${s.id}: browser step without destinations`);
  if(s.kind==='browser'&&!s.targets?.length&&!s.decision)problems.push(`${r.id}/${s.id}: browser step with nothing to do`);
  if(s.kind==='browser'&&s.allow?.some(d=>!d.origin.startsWith('https://')))problems.push(`${r.id}/${s.id}: non-https destination`);
  for(const t of s.targets??[]){if(t.action==='choose'&&!t.value||t.action==='fill'&&!t.value||t.action!=='choose'&&!t.name)problems.push(`${r.id}/${s.id}: target without its value or name`);for(const w of ['create','만들기','save','저장'])if(s.stopBefore?.test(w)&&t.name?.test(w))problems.push(`${r.id}/${s.id}: target overlaps stopBefore`);}
 }
 return problems;
}
