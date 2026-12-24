// Spoken app names, shared by the Call parser and the installed-app lookup. Pure data: the dock imports it too.
export const normalizedAppName=(name:string)=>name.normalize('NFC').trim().toLowerCase();
export const spokenAppKey=(name:string)=>normalizedAppName(name).replace(/\s+/gu,'');
export const installedHandsAliases=new Map([
  ['사파리','safari'],['계산기','calculator'],['사진','photos'],['메모','notes'],
  ['음악','music'],['지도','maps'],['캘린더','calendar'],['미리보기','preview'],
  ['크롬','google chrome'],['구글크롬','google chrome'],['시계','clock'],['달력','calendar'],
  ['사전','dictionary'],['슬랙','slack'],['디스코드','discord'],['노션','notion'],['오르카','orca'],
  ['맥앱스토어','app store'],['퀵타임플레이어','quicktime player'],
  ['점프투데스크탑','jump desktop'],['점프투데스크톱','jump desktop'],
  ['점프데스크탑','jump desktop'],['점프데스크톱','jump desktop'],
  ['jumptodesktop','jump desktop'],
  ['점프데스크탑커넥트','jump desktop connect'],['점프데스크톱커넥트','jump desktop connect'],
  ['비주얼스튜디오코드','visual studio code'],['비쥬얼스튜디오코드','visual studio code'],['vscode','visual studio code'],
]);
// Usual spoken names for apps that declare no such name on macOS. Consulted last: an installed app that is
// really called "Word", by its filename or its own declared name, always wins over Microsoft Word.
export const usualHandsAppNames=new Map([
  ['브이에스코드','visual studio code'],['어사이드','aside'],['chrome','google chrome'],
  ['엣지','microsoft edge'],['edge','microsoft edge'],['마이크로소프트엣지','microsoft edge'],
  ['웨일','whale'],['네이버웨일','whale'],
  ['엑셀','microsoft excel'],['excel','microsoft excel'],['워드','microsoft word'],['word','microsoft word'],
  ['파워포인트','microsoft powerpoint'],['피피티','microsoft powerpoint'],['ppt','microsoft powerpoint'],['powerpoint','microsoft powerpoint'],
  ['아웃룩','microsoft outlook'],['outlook','microsoft outlook'],
  ['원노트','microsoft onenote'],['onenote','microsoft onenote'],['원드라이브','onedrive'],
  ['키노트','keynote'],['넘버스','numbers'],['페이지스','pages'],['엑스코드','xcode'],
  ['아이무비','imovie'],['개러지밴드','garageband'],['테스트플라이트','testflight'],
  ['챗지피티','chatgpt'],['챗gpt','chatgpt'],['지피티','chatgpt'],['클로드','claude'],['퍼플렉시티','perplexity'],
  ['코파일럿','copilot'],['안티그래비티','antigravity'],['커서','cursor'],['헤르메스','hermes'],['파세오','paseo'],['버즈','buzz'],
  ['피그마','figma'],['캔바','canva'],['이글','eagle'],['옵시디언','obsidian'],['조테로','zotero'],
  ['텔레그램','telegram'],['줌','zoom.us'],['zoom','zoom.us'],['구글드라이브','google drive'],
  ['도커','docker'],['포스트맨','postman'],['아이텀','iterm'],['깃허브데스크탑','github desktop'],['깃허브데스크톱','github desktop'],
  ['레이캐스트','raycast'],['렉탱글','rectangle'],['알트탭','alttab'],['테일스케일','tailscale'],['노드vpn','nordvpn'],
  ['플라우드','plaud'],['스피치파이','speechify'],['스크린스튜디오','screen studio'],['섀도우루프','shadowloop'],
  ['카톡','kakaotalk'],['카카오톡','kakaotalk'],['파인더','finder'],['터미널','terminal'],['앱스토어','app store'],['시스템설정','system settings'],
  ['맥설정','system settings'],['뮤직','music'],['애플뮤직','music'],['캘큘레이터','calculator'],['시스템환경설정','system settings'],['에고라이트','ego lite'],
]);
// Names that are a translation, a nickname or an old name. Plain transliterations need no entry: handsAppSound.ts hears them.
for(const [said,app] of [
  ['구글문서','google docs'],['구글독스','google docs'],['구글시트','google sheets'],['구글스프레드시트','google sheets'],['구글프레젠테이션','google slides'],['구글슬라이드','google slides'],['아이나','iina'],
  ['깃허브','github desktop'],['아틀라스','chatgpt atlas'],['한컴오피스','hancom office hwp'],['한컴','hancom office hwp'],['아래아한글','hancom office hwp'],
  ['한글뷰어','hancom office hwp viewer'],['밀리','millie'],['나무','namuh max'],['나무증권','namuh max'],['퀵타임','quicktime player'],
  ['주소록','contacts'],['책','books'],['북스','books'],['미리알림','reminders'],['리마인더','reminders'],['할일','reminders'],['스티커메모','stickies'],
  ['일기장','journal'],['티비','tv'],['애플티비','tv'],['게임','games'],['돋보기','magnifier'],['패스워드','passwords'],['메세지','messages'],['아이메시지','messages'],
  ['활성상태모니터','activity monitor'],['활성상태보기','activity monitor'],['작업관리자','activity monitor'],['환경설정','system settings'],
  ['아젠투지스크린','agentstoz screen'],['에이전츠투지스크린','agentstoz screen'],['아젠투지컨트롤','agentstoz control'],['에이전츠투지컨트롤','agentstoz control'],
  ['아젠투지유즈','agentstoz control'],['아젠투지뷰어','agentstoz viewer'],
] as const)usualHandsAppNames.set(said,app);
/** Apps whose file has another name: the Codex app is installed as ChatGPT.app. A file that really has the name wins. */
export const usualHandsBundles=new Map([['코덱스','com.openai.codex'],['codex','com.openai.codex']]);
const known=new Set([...[...installedHandsAliases,...usualHandsAppNames].flat(),...usualHandsBundles.keys()].map(spokenAppKey));
const withoutBrowser=(name:string)=>name.replace(/\s*(?:브라우저|browser)$/iu,'');
/** Names this Mac's Call recognises without the word 앱, so 켜 and 실행해 cannot capture 마이크 or 서버. */
export const isKnownHandsApp=(name:string)=>known.has(spokenAppKey(name))||known.has(spokenAppKey(withoutBrowser(name)));
/** Browsers whose named profiles can be opened, by the name a person uses. */
const profileBrowsers=new Set(['google chrome','ego lite','aside','microsoft edge','whale'].map(spokenAppKey));
export function isProfileBrowser(name:string){
  const key=spokenAppKey(withoutBrowser(name));
  return profileBrowsers.has(spokenAppKey(installedHandsAliases.get(key)??usualHandsAppNames.get(key)??key));
}
