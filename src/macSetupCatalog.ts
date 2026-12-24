export const MAC_SETUP_DISK_FULL='MAC_SETUP_DISK_FULL';

/** The two groups are deliberately independent: an AI executable is not a service login. */
export const MAC_SETUP_TOOLS = [
  {id:'codex-app', label:'Codex 앱', group:'앱', url:'https://developers.openai.com/codex/app/'},
  {id:'claude-app', label:'Claude 앱', group:'앱', url:'https://claude.com/download'},
  {id:'hermes-app', label:'Hermes 앱', group:'앱', url:'https://hermes-agent.nousresearch.com/desktop'},
  {id:'ego-app', label:'Ego Lite', group:'브라우저', url:'https://lite.ego.app/'},
  {id:'git', label:'Git', group:'기반 도구', url:'https://git-scm.com/download/mac'},
  {id:'node', label:'Node.js · npm', group:'기반 도구', url:'https://nodejs.org/en/download'},
  {id:'codex', label:'Codex CLI', group:'AI CLI', url:'https://developers.openai.com/codex/cli/'},
  {id:'claude', label:'Claude Code CLI', group:'AI CLI', url:'https://code.claude.com/docs/en/setup'},
  {id:'hermes', label:'Hermes CLI', group:'AI CLI', url:'https://hermes-agent.nousresearch.com/docs/getting-started/installation'},
  {id:'agy', label:'Antigravity CLI', group:'AI CLI', url:'https://antigravity.google/docs/cli/tutorial/'},
  {id:'github', label:'GitHub CLI', group:'서비스 CLI', url:'https://cli.github.com/'},
  {id:'vercel', label:'Vercel CLI', group:'서비스 CLI', url:'https://vercel.com/docs/cli'},
  {id:'supabase', label:'Supabase CLI', group:'서비스 CLI', url:'https://supabase.com/docs/guides/local-development/cli/getting-started'},
  {id:'google-workspace', label:'Google Workspace CLI', group:'서비스 CLI', url:'https://github.com/googleworkspace/cli'},
] as const;
export type MacSetupToolId = typeof MAC_SETUP_TOOLS[number]['id'];
export type MacSetupState = 'unknown'|'missing'|'installed'|'running'|'checking'|'installing'|'needs-action'|'failed'|'cancelled';
/**
 * The person's turn, shown at the top of the setup card: which screen, then one sentence of what to do there.
 * Only fixed sentences from MAC_SETUP_TURNS are stored — never installer output, a path or a credential.
 */
export interface MacSetupTurn {where:'Mac 화면';what:string;detail:string;later:boolean}
export interface MacSetupRow {id:MacSetupToolId;state:MacSetupState;message:string;checkedAt?:number;turn?:MacSetupTurn}
export interface MacSetupProgress {tools:MacSetupToolId[];pending:MacSetupToolId[]}
export interface MacSetupView {schemaVersion:1;recipe:1;revision:number;requestId:string|null;active:boolean;rows:MacSetupRow[];updatedAt:number;progress?:MacSetupProgress}
export interface MacSetupInventory {revision:number;rows:MacSetupRow[]}
export const macSetupToolId=(v:unknown):v is MacSetupToolId=>MAC_SETUP_TOOLS.some(t=>t.id===v);
export const macSetupPending=(v:MacSetupState)=>v==='checking'||v==='installing';
/** The two tools macOS installs as administrator. One password window covers both. */
export const MAC_SETUP_SYSTEM_TOOLS:readonly MacSetupToolId[]=['git','node'];
/** What must be ready first. Everything else is independent and is installed at the same time. */
export function macSetupDependencies(id:MacSetupToolId):MacSetupToolId[]{
  if(['codex','claude','vercel','google-workspace'].includes(id))return ['node'];
  if(id==='hermes')return ['git'];
  return [];
}
export const MAC_SETUP_TURNS={
  adminBoth:{where:'Mac 화면',what:'Mac 화면 가운데 뜬 암호 창에 이 Mac의 로그인 암호를 넣고 「확인」을 누르세요.',detail:'Apple 개발자 도구와 Node.js를 이 창 한 번으로 함께 설치해요. 암호는 macOS 창에만 들어가고 아젠투지는 받지 않아요. 끝나면 저절로 다음으로 넘어가요.',later:false},
  adminDeveloperTools:{where:'Mac 화면',what:'Mac 화면 가운데 뜬 암호 창에 이 Mac의 로그인 암호를 넣고 「확인」을 누르세요.',detail:'Apple 개발자 도구(Git 포함)를 설치 창 클릭 없이 설치해요. 암호는 macOS 창에만 들어가고 아젠투지는 받지 않아요. 끝나면 저절로 다음으로 넘어가요.',later:false},
  adminNode:{where:'Mac 화면',what:'Mac 화면 가운데 뜬 암호 창에 이 Mac의 로그인 암호를 넣고 「확인」을 누르세요.',detail:'Node.js(Codex·Claude Code에 필요)를 설치해요. 암호는 macOS 창에만 들어가고 아젠투지는 받지 않아요. 끝나면 저절로 다음으로 넘어가요.',later:false},
  developerToolsWindow:{where:'Mac 화면',what:'Mac 화면에 뜬 「명령어 라인 개발자 도구」 창에서 「설치」를 누르고, 이어서 뜨는 약관에서 「동의」를 누르세요.',detail:'받는 데 몇 분 걸려요. 끝나면 저절로 다음으로 넘어가요.',later:true},
  hermesSetup:{where:'Mac 화면',what:'Mac 화면에 열린 Hermes 설치 창에서 안내대로 「계속」을 눌러 끝까지 넘기세요.',detail:'설치가 끝나면 저절로 다음으로 넘어가요.',later:true},
} as const satisfies Record<string,MacSetupTurn>;
export const macSetupTurn=(v:unknown):v is MacSetupTurn=>!!v&&typeof v==='object'&&Object.values(MAC_SETUP_TURNS).some(t=>JSON.stringify(t)===JSON.stringify(v));
/** Before the press: what the AI will do and what the person will be asked to do, counted from rows that are really missing. */
export function macSetupPlanSummary(planned:MacSetupToolId[],state:(id:MacSetupToolId)=>MacSetupState):{ai:number;person:string[]}{
  const missing=planned.filter(id=>state(id)==='missing');
  const person:string[]=[];
  if(missing.some(id=>MAC_SETUP_SYSTEM_TOOLS.includes(id)))person.push('Mac 암호 창 1번');
  if(missing.includes('hermes-app'))person.push('Hermes 설치 창 넘기기');
  return {ai:missing.length,person};
}
export function macSetupPrerequisites(selected:MacSetupToolId[]):MacSetupToolId[]{
  const ids=new Set(selected);
  if(selected.some(id=>['codex','claude','vercel','google-workspace'].includes(id)))ids.add('node');
  if(ids.has('hermes'))ids.add('git');
  return MAC_SETUP_TOOLS.filter(t=>ids.has(t.id)).map(t=>t.id);
}
export function macSetupHandoff(view:MacSetupView):string {
  return `AgentsToZ Mac 준비 이어가기 · recipe ${view.recipe} · revision ${view.revision}\n앱의 ‘내 기기와 연결 → Mac 준비’에서 최신 상태와 같은 요청 ${view.requestId??'없음'}의 결과부터 확인하세요.\n${view.rows.map(r=>`${MAC_SETUP_TOOLS.find(t=>t.id===r.id)!.label}: ${r.state}`).join('\n')}\n설치·실행·로그인·프로젝트 권한은 별도로 확인합니다. 기존 설정과 계정을 보존하고 OS 승인·비밀번호·2FA는 사용자가 직접 처리합니다. JSON·토큰·키·비밀번호를 채팅으로 요청하지 마세요. 앱 데이터 저장소·작업용 CLI 기본 계정·iPhone/웹 허용 이메일은 별개입니다. 진행 중이거나 결과가 불확실한 설치와 인증을 다시 시작하지 마세요.`;
}
