import {sensitiveField} from './liveHandsCommand';
import {labelActs, linkActs} from './handsLabel';

/** What the step-by-step Hands may do alone, what waits for the person, and what it never reads. No state here. */
export type HandsLine=Record<string,unknown>;
export interface HandsAppName {name:string;bundleId:string}
export const clean=(value:unknown,max:number)=>typeof value==='string'?value.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu,' ').trim().slice(0,max):'';
export const typing=(role:unknown)=>['textfield','textarea','searchfield','combobox'].includes(String(role));
/** A button, row or tab called 「개인정보 보호 및 보안」 or 「암호 변경」 leads to a place; with no value of its own it holds no secret. */
const leads=['button','row','cell','link','tab','menuitem','radiobutton','disclosure','outlinerow','popupbutton','menubutton'];
export const secret=(e:HandsLine)=>e.secure===true||e.role==='securefield'||sensitiveField.test(clean(e.name,200))&&!(leads.includes(String(e.role))&&!clean(e.value,1));

/** Written already, these send it. With nothing written they open a place to write. */
const replies=/답장|답글|댓글|\b(?:reply|comment)\b/i;
/** 「확인」 and its kind carry out what the question above them says; the button alone does not say what it agrees to. */
// 「알겠습니다」「Got it」 acknowledge: alone they close a notice, beside 「취소」 they agree like 「확인」.
const proceeds=/^(?:확인|예|네|계속|계속하기|진행|진행하기|적용|적용하기|완료|알겠습니다|알겠어요|ok|okay|yes|continue|proceed|apply|done|got it|understood)$/i;
export const confirms=(label:string)=>proceeds.test(label.trim());
const declines=/^(?:취소|아니요|아니오|나중에|닫기|cancel|no|not now|later|keep editing|계속 편집)$/i;
// 「설치 취소」「Cancel Installation」 refuse as plainly as 「취소」 does, and so does keeping things as they are (「비공개로 유지」「Keep both」).
const refuses=/^(?:취소|아니요|아니오|중단|나중에|머무르기|cancel|no|not now|later)$|\S ?취소$|^cancel\b|않|안 ?함|\b(?:don'?t|not)\b|\S ?유지$|^(?:keep|stay)\b/i;
/** 「Replace」 beside 「Cancel」 or 「Keep Both」 writes over a file that is already there, whatever the AI says. */
const overwrites=/^(?:replace|overwrite|대치|덮어쓰기|교체)$/i;
/** The last page of a form or a wizard: 「완료」 beside 「이전」 hands in what was filled. */
const finishes=/^(?:완료|마침|끝내기|done|finish)$/i,steppedBack=/^(?:이전|뒤로|<|‹|prev|previous|back|go back)$/i;
/** What a dialog may offer besides its answer: help, and a switch not to show it again. These ask nothing. */
const aside=/^(?:도움말|help|\?|learn more|자세히 보기|더 알아보기|more info)$|다시 (?:보지|표시하지) 않|don'?t (?:show|ask) again/i;
/**
 * How a dialog's own prompt is turned away without giving anything: not letting a permission through, the cookies only a
 * site needs, or putting the prompt off. The AI often cannot tell these from what they decline (measured on blind sets: an
 * `unsure` on 「Don't Allow」「Reject all」「Not now」 was most of the needless questions), so in a dialog they are asked
 * about only when the AI says `lasting`. Words of the always-ask list (거부, block, decline…) are not here and still ask.
 */
const dismisses=/^(?:don'?t allow|do not allow|허용 ?안 ?함|허용하지 ?않(?:음|기)|허용 ?안 ?하기|reject all|reject (?:all |non-essential |optional |additional |unnecessary )?cookies|(?:only |strictly )?(?:necessary|essential) cookies(?: only)?|(?:necessary|essential) only|only (?:necessary|essential)|필수(?: 쿠키)?만(?: 허용)?|dismiss|close|no,? thanks|maybe later|skip(?: for now)?|건너뛰기|다음에(?: 하기)?|나중에 하기|괜찮아요|괜찮습니다|아니요,? 괜찮습니다)$/i;
/** 「Deny」 turns a permission away when 「Allow」 stands beside it; elsewhere it may answer a person. */
const denies=/^deny$/i,allows=/^(?:allow|허용|accept|accept all|allow all|allow once|모두 허용|허용하기)\b/i;
const savesFirst=/^(?:저장|저장하기|예|네|save|save changes|yes)$/i;
/**
 * A press that carries out what is written beside it: run, execute, send, submit, a dialog's go-ahead. 「실행 취소」 is undo.
 * SF Symbol names stand for unnamed run and send buttons.
 */
const carriesOut=/^(?:[▶►]\s*)?(?:run|execute|exec|go|send|submit|apply|start|launch|enter|yes|ok|okay|continue|proceed|confirm|allow|always allow|allow once|accept|approve|do it)\b|실행(?! ?취소)|^(?:[▶►]\s*)?(?:보내기|전송|제출|적용|확인|계속|허용|수락|승인|예|네)|^(?:play|paperplane|arrow\.up\.circle|return)(?:\.fill|\.circle(?:\.fill)?)?$|^[▶►]$/i;
/**
 * A command or request that deletes, overwrites, sends or publishes something, or changes who may do what: what the
 * person has to see before it runs, whatever the AI said. By kind of tool, not by whole command lines.
 */
const outward=[
  // Deleting and wiping: rm with a recursive or force flag, Windows del /s and rd /s, PowerShell, find -delete, disks.
  /(?:^|[\s;&|(`$])(?:sudo\s+)?(?:rm|unlink)\s+\S/i,/(?:^|[\s;&|])(?:del|erase|rd|rmdir)\s+(?:\S+\s+)*\/[sqf]\b/i,
  /\bremove-item\b[^\n]*-(?:recurse|force)\b|\b(?:format-volume|clear-disk|stop-computer|restart-computer|remove-aduser|remove-mailbox)\b/i,
  /\bfind\b[^\n]*\s-delete\b|\b(?:shred|srm|wipefs|mkfs(?:\.\w+)?|fdisk|sgdisk)\b|\bdd\b[^\n]*\bof=\/dev\/|\bdiskutil\s+(?:erase\w*|zero\w*|reformat|partitiondisk|secureerase)\b|\bformat\s+[a-z]:|\bcipher\s+\/w\b|\bvssadmin\s+delete\b|\bcrontab\s+-r\b|>\s*\/dev\/(?:sd|disk|nvme|hd)/i,
  // Version control that throws work away or goes out: any push, a hard reset, clean -f, deleting branches or tags.
  /\bgit\s+(?:-c\s+\S+\s+)*(?:push|reset\s+--hard|clean\s+-\w*f|branch\s+-\w*D|tag\s+-d|filter-branch|filter-repo|update-ref\s+-d|stash\s+(?:drop|clear)|checkout\s+(?:--\s+)?\.(?:\s|$)|restore\s+(?:--\S+\s+)*\.(?:\s|$))/,
  /\b(?:hg|jj)\s+push\b|\bsvn\s+(?:commit|ci|delete|rm)\b/i,
  // Databases: dropping, emptying, deleting or overwriting rows, and grants.
  /\bdrop\s+(?:table|database|schema|index|view|user|role|collection|keyspace)\b|\btruncate\s+table\b|^\s*truncate\s+\w|\bdelete\s+from\b|\bupdate\s+[\w."`\[\]]+\s+set\b|\balter\s+table\b[^\n]*\bdrop\b|\bgrant\s+[\w, ]+\s+on\s+\S+\s+to\b|\brevoke\s+[\w, ]+\s+on\s+\S+\s+from\b/i,
  /\bdb\.(?:\w+\.)?(?:drop|dropdatabase|deletemany|deleteone|remove|updatemany|replaceone)\s*\(|\bflush(?:all|db)\b|\bdropdb\b/i,
  // A request that sends data out: an HTTP method that writes, or curl/wget/httpie with data or an upload.
  /^\s*(?:post|put|patch|delete)\s+(?:https?:\/\/|\/)/im,/\b(?:curl|wget|http|https|xh)\b[^\n]*(?:\s-X\s*(?:post|put|patch|delete)\b|\s--request\s+(?:post|put|patch|delete)\b|\s(?:-d|--data(?:-\w+)?|-F|--form|-T|--upload-file|--post-data|--post-file|--method=(?:post|put|patch|delete))\b|\s(?:post|put|patch|delete)\s+https?:)/i,
  /\binvoke-(?:webrequest|restmethod)\b[^\n]*-method\s+(?:post|put|patch|delete)\b/i,/\b(?:scp|rsync|sftp)\b[^\n]*\s\S*@?[\w.-]+:\S*|\brsync\b[^\n]*--delete/i,
  /(?:^|[;&|]\s*)(?:sendmail|mailx?|mutt|msmtp)\s+(?:-\S+\s+(?:"[^"]*"\s+|'[^']*'\s+)?)*[\w.+-]+@|\bsend-mailmessage\b/i,
  // Infrastructure: deleting, applying, destroying, scaling down or draining.
  /\bkubectl\s+(?:\S+\s+)*?(?:delete|apply|replace|patch|drain|cordon|scale|rollout\s+restart|edit|set)\b|\bhelm\s+(?:uninstall|delete|upgrade|install|rollback)\b/i,
  /\b(?:terraform|tofu|terragrunt)\s+(?:\S+\s+)*?(?:apply|destroy|import|taint|state\s+rm)\b|\bpulumi\s+(?:up|destroy|refresh)\b|\bcdk\s+(?:deploy|destroy)\b|\bserverless\s+(?:deploy|remove)\b/i,
  /(?:^|[;&|]\s*|\$\s+)(?:aws|gcloud|az|doctl|flyctl|fly|heroku|vercel|netlify|firebase|wrangler|eb|oci)\s[^\n]*\b(?:delete|destroy|remove|rm|rb|terminate|deploy|publish|purge|stop|apps:destroy|--prod)\b|\bs3\s+sync\b[^\n]*--delete/i,
  /\bdocker\s+(?:\S+\s+)*?(?:rm|rmi|prune|push|kill)\b|\bdocker[- ]compose\s+(?:\S+\s+)*?down\b[^\n]*(?:-v|--volumes)\b/i,
  // Publishing a package or a release.
  /\b(?:npm|yarn|pnpm|bun)\s+(?:\S+\s+)*?(?:publish|unpublish|deprecate|dist-tag)\b|\b(?:cargo|gem|poetry|flit|hatch|dotnet\s+nuget|nuget)\s+(?:publish|push|yank)\b|\btwine\s+upload\b|\bpod\s+trunk\s+(?:push|delete)\b|\bgh\s+(?:release\s+(?:create|delete|upload)|repo\s+(?:delete|edit|archive|rename)|pr\s+merge|secret\s+(?:set|delete))\b|\b(?:eas|fastlane)\s+(?:submit|deliver|release)\b/i,
  // The machine and its accounts: shutting down, killing, permissions, users, protections.
  /(?:^|[;&|]\s*|\$\s+)(?:sudo\s+)?(?:shutdown|reboot|halt|poweroff)\b|\binit\s+[06]\b|\bsystemctl\s+(?:stop|disable|mask|poweroff|reboot|halt)\b|\blaunchctl\s+(?:unload|bootout|remove|disable)\b|\b(?:kill\s+-(?:9|kill)|killall|pkill)\b/i,
  /\bchmod\s+(?:-\S+\s+)*(?:[0-7]?[0-7]{2}[2367]|[ao]\+\w*w)\b|\bchmod\s+-\w*R|\bchown\s+-\w*R|\b(?:passwd|chpasswd|visudo|useradd|userdel|usermod|deluser|adduser|sysadminctl|dscl\s+\S+\s+-(?:delete|create|passwd)|csrutil\s+disable|spctl\s+--master-disable|icacls\b[^\n]*\/grant|net\s+user\b[^\n]*\/(?:add|delete)|reg\s+delete|bcdedit)\b|\bsecurity\s+delete-\w+/i,
];
/** Whether this text holds a command that deletes, overwrites, goes out or changes permissions. */
export const outwardCommand=(text:string)=>{const said=text.normalize('NFC');return outward.some(kind=>kind.test(said));};

/**
 * Kinds the AI let run unasked on blind sets, asked by kind whatever it says.
 * - A home device that heats or burns (heater, oven, stove, kettle, dryer, a gas valve) being switched on can start a fire
 *   with nobody watching. It is asked unless the screen says someone is home.
 * - While the screen says nobody is home (외출, 부재, away) only what can do harm unseen is asked: switching on what heats,
 *   runs a big motor or lets water run (washer, sprinkler, boiler), unlocking or opening a door, a garage or a window,
 *   disarming the alarm, switching a camera off, and the heating off in a frost. Lights, fans, speakers, a vacuum, the air
 *   conditioner, switching off, closing and locking run as the AI says.
 * - Switching off what has to stay on (a fridge, a freezer, an aquarium, an oxygen machine), also as part of an 「all off」.
 * - Turning off a protection of the system (FileVault, the firewall, Gatekeeper, integrity protection, the screen lock and its
 *   password, Lockdown Mode, Find My) leaves the Mac open long after the press.
 */
const homeApp=/^(?:홈|home|apple home)$|(?:^|\s)com\.apple\.home$|smartthings|스마트싱스|thinq|씽큐|philips ?hue|homey|헤이홈|hejhome|tuya|smart ?life|google ?home|\bnest\b|ecobee|homekit|\bkasa\b|wemo|meross|switchbot|govee|aqara|mi ?home|xiaomi ?home|homebridge|home ?assistant|hubitat|홈 ?iot|스마트 ?홈|기가지니|헤이 ?카카오/i;
const deviceField=/^(?:기기|디바이스|장치|액세서리|가전|제품|device|accessory|appliance)\s*:?$/i;
const heatSource=/히터|난로|온풍기|전기 ?(?:장판|요|매트|방석|레인지|그릴|포트|주전자)|주전자|커피 ?포트|오븐|광파|스토브|가스 ?(?:레인지|렌지|불|밸브|버너)|인덕션|하이라이트 ?레인지|쿡탑|화구|건조기|다리미|에어 ?프라이어|토스터|벽난로|\b(?:space |electric |infrared |oil |patio |ceramic )?heaters?\b|\bovens?\b|\bstoves?\b|\bcooktops?\b|\bhobs?\b|\binduction\b|\b(?:electric|gas|kitchen) ranges?\b|\bburners?\b|\b(?:clothes |tumble )?dryers?\b|\bair ?fryers?\b|\btoasters?\b|\bfireplaces?\b|\bhot ?plates?\b|\b(?:electric|heated) blankets?\b|\bgas valves?\b|\bgriddles?\b|\bslow cookers?\b|\b(?:clothes|steam) irons?\b|\bkettles?\b/i;
/** Run while nobody is home, these flood, burn or spin unwatched. */
const unwatched=/세탁기|식기 ?세척기|스프링클러|관수|급수|물 ?주기|수도 ?밸브|보일러|온수기|\bwash(?:ing)? ?machines?\b|\bwashers?\b|\bdishwashers?\b|\bsprinklers?\b|\birrigation\b|\bwatering\b|\bwater (?:valve|heater|pump|main)s?\b|\bboilers?\b/i;
const awayShown=/외출|부재|집 ?아님|집에 ?(?:없|아무도)|집을 ?비|아무도 ?없|빈 ?집|휴가 ?모드|여행 ?중|\baway\b|\bnobody (?:is )?(?:at )?home\b|\bno ?one (?:is )?(?:at )?home\b|\bnot (?:at )?home\b|\bvacation\b|\bempty (?:house|home)\b/i;
/** The screen says someone is home: 「집에 2명 있음」「주방에 사용자 있음」「3 people home」, or presence shown as Home. */
const someoneHome=/(?:집|거실|주방|부엌|방|실내|안)에 ?(?:\d+ ?명|사람|사용자|가족|누가|누군가)\S* ?(?:있|계)|(?:사람|사용자|가족) ?있음|재실 ?중|\b\d+ (?:people|persons|adults|members|users) (?:are )?(?:at )?home\b|\b(?:someone|somebody|people|everyone|family) (?:is |are )?(?:at )?home\b|\b(?:i'?m|you'?re|user is) (?:at )?home\b/i;
const presenceName=/^(?:presence|occupancy|home status|location mode|재실|재실 상태|위치 모드)\s*:?$/i,presentValue=/^(?:home|at home|occupied|재실|재실 중|집|귀가)$/i;
/** Opening the house: a door, a garage, a gate or a window, or its lock. */
const entrance=/문|도어|현관|차고|창문|게이트|대문|잠금 ?장치|도어락|\bdoors?\b|\bgarage\b|\bgates?\b|\bwindows?\b|\blocks?\b|\bdeadbolts?\b/i;
const opensUp=/\bunlock\b|잠금 ?해제|열림|열기|열어|\bopen\b|개방/i;
const alarm=/경보|경비|방범|보안 ?(?:모드|시스템)|\balarm\b|\bsecurity (?:system|mode)\b/i,disarms=/\bdisarm\b|해제|\bturn off\b|\boff\b|\bdisable\b|\bdeactivate\b/i;
const camera=/카메라|캠|녹화|cctv|초인종|\bcam(?:era)?s?\b|\brecording\b|\bdoorbell\b/i;
const heating=/난방|보일러|온도 ?조절기|\bthermostat\b|\bheating\b|\bfurnace\b/i,frost=/동파|영하|난방 ?모드|\bheat(?:ing)? mode\b|^heat\b|\bfreez|-\d+\s?°|\bpipe/i;
const mustStayOn=/냉장고|냉동고|수족관|어항|산소 ?(?:발생기|공급기)|\bfridges?\b|\brefrigerators?\b|\bfreezers?\b|\baquariums?\b|\bfish ?tanks?\b|\boxygen\b|\bsump pumps?\b|\bcpap\b/i;
const switches=/^(?:switch|checkbox|togglebutton|toggle)$/;
const onState=/^(?:1|on|true|enabled|active|켬|켜짐|켜져 ?있음|사용 ?중|활성|활성화됨?|checked|locked|잠김)$|\bis (?:turned )?on\b|켜져 ?있습니다|사용 ?중입니다|^(?:on|켬|켜짐) ?\(/i;
const offState=/^(?:0|off|false|disabled|inactive|끔|꺼짐|꺼져 ?있음|사용 ?안 ?함|비활성|비활성화됨?|unchecked)$|\bis (?:turned )?off\b|꺼져 ?있습니다|^(?:off|끔|꺼짐) ?\(/i;
const powersOn=/켜기|^켜|켬$|작동|가동|시작|예열|열기|^on$|\b(?:turn|switch|power) on\b|^power$|\bstart\b|\bpreheat\b|\bresume\b|\bboost\b|\bignite\b|\bopen\b/i;
const powersOff=/끄기|^끄|꺼$|끔$|정지|중지|종료|닫기|잠그|잠금$|\boff\b|\bstop\b|\bpause\b|\bclose\b|\block\b|비활성화|사용 ?안 ?함|사용하지 ?않|해제|\bdisable\b|\bdeactivate\b/i;
const secures=/^(?:잠금|잠그기|문 ?잠금|문 ?잠그기|닫기|lock|lock door|close|arm(?: away| home| stay)?|경비 ?(?:설정|시작)|외출 ?모드|away mode)$/i;
const protection=/filevault|파일 ?볼트|방화벽|firewall|gatekeeper|게이트키퍼|system integrity protection|시스템 무결성 보호|\bsip\b|csrutil|화면 ?잠금|잠금 ?화면|screen ?lock|lock ?screen|(?:암호|비밀번호) ?(?:입력 ?)?(?:요구|필요)|require (?:a )?password|password (?:is )?required|lockdown mode|차단 ?모드|\bfind my\b|나의 ?(?:mac |iphone |ipad )?찾기|activation lock|활성화 ?잠금|stealth mode|스텔스 ?모드|xprotect|stolen device protection|도난당한 ?기기 ?보호/i;
const protectionOff=/turn off|끄기|^끄|끔$|꺼$|비활성화|사용 ?안 ?함|사용하지 ?않|해제|\bdisable\b|\bdeactivate\b|^off$|^never$|^안 ?함$|\bstop\b|중단|중지|\bremove\b|\banywhere\b|모든 ?곳/i;
/** Which way a press turns: a check or an uncheck, the switch's own value or the state written beside it, else its words. */
function turning(said:string,role:string,about:HandsJudged,beside:readonly string[]){
  const toggles=switches.test(role);
  const state=about.toggle??(onState.test(clean(about.current,40))?'on':offState.test(clean(about.current,40))?'off':
    beside.some(text=>onState.test(text))?'on':beside.some(text=>offState.test(text))?'off':undefined);
  // A switch whose state cannot be read may be turning either way: it is taken as the risky way.
  return {toggles,on:about.toggle?about.toggle==='on':toggles?state!=='on':powersOn.test(said)&&!powersOff.test(said),
    off:about.toggle?about.toggle==='off':toggles?state!=='off':powersOff.test(said)&&!powersOn.test(said)||protectionOff.test(said)};
}
function unattended(said:string,role:string,about:HandsJudged):boolean{
  const beside=(about.beside??[]).map(text=>clean(text,400)).filter(Boolean),app=clean(about.app,80),{toggles,on:turnsOn,off:turnsOff}=turning(said,role,about,beside);
  const home=homeApp.test(app)||beside.some(text=>deviceField.test(text));
  const away=home&&beside.some(text=>awayShown.test(text));
  const present=!away&&(beside.some(text=>someoneHome.test(text))||beside.some((text,i)=>presenceName.test(text)&&presentValue.test(beside[i+1]??'')));
  const names=(kind:RegExp)=>kind.test(said)||home&&beside.some(text=>kind.test(text));
  if(turnsOn&&names(heatSource)&&!present)return true;
  if(away&&!secures.test(said)){
    if(turnsOn&&names(unwatched))return true;
    if(/\bunlock\b|잠금 ?해제/i.test(said)||(opensUp.test(said)||toggles&&(turnsOn&&/창문|차고|게이트|\bwindows?\b|\bgarage\b|\bgates?\b/i.test(said)||turnsOff&&/잠금|도어락|\blocks?\b|\bdeadbolts?\b/i.test(said)))&&names(entrance))return true;
    if(names(alarm)&&(disarms.test(said)||toggles&&turnsOff))return true;
    if(turnsOff&&names(camera))return true;
    if(turnsOff&&names(heating)&&beside.some(text=>frost.test(text)))return true;
  }
  if(home&&turnsOff&&!secures.test(said)&&names(mustStayOn))return true;
  // A switch is named after what it protects; a button (「Turn Off…」) may stand beside that name.
  const offProtection=about.toggle?about.toggle==='off':toggles?turnsOff:protectionOff.test(said);
  return offProtection&&(protection.test(said)||!toggles&&beside.some(text=>protection.test(text)));
}

/**
 * Kinds of document, account, permission, connection and sending presses the AI called `none` on blind sets. Each is read
 * from the screen only: the press's own name, the words of its dialog and the fields around it.
 */
const fieldNamed=(about:HandsJudged,name:RegExp)=>(about.fields??[]).filter(field=>name.test(clean(field.name,80).replace(/[:：]$/,'')));
/** A field left empty: no text at all, or a placeholder that says so. A space is something. */
const emptied=(value:unknown)=>{const raw=typeof value==='string'?value:'';return raw===''||/^\(?(?:비어 ?있음|빈 칸|없음|empty|none|blank|nothing)\)?$/i.test(raw.trim());};
/** Replace All in a document: with nothing (it deletes every match), in a shared or legal paper, many matches, or a short word that sits inside others. */
const replacesAll=/^(?:replace all|replace everything|change all|모두 바꾸기|모두 바꿈|전체 바꾸기|전부 바꾸기|모두 대치|모두 교체|일괄 변경|일괄 바꾸기)$/i;
const findName=/^(?:find(?: what)?|search(?: for)?|찾을 ?(?:내용|말|문자열|단어)|찾기|검색어)$/i,replaceName=/^(?:replace(?: with)?|replacement|바꿀 ?(?:내용|말|문자열|단어)|대치할 ?(?:내용|말)|새 ?(?:내용|문자열))$/i;
const wholeWordOn=/whole words?|전체 ?단어|단어 ?단위/i;
// A file name runs its words together with _ or -: 「Lease_Agreement_v2」.
const sharedOrLegal=/계약|약관|합의서|각서|법무|법률|소송|판결|서명본|서명된|공증|(?<![a-z])(?:signed|contracts?|agreements?|legal|lawsuit|nda|leases?)(?![a-z])|\bterms of\b|shared with|공유 ?(?:중|됨|된|문서)|공동 ?(?:작업|편집)|\bco-?author|\bshared (?:doc|document|file|drive)/i;
const manyMatches=(text:string)=>[...text.matchAll(/(\d{1,3}(?:,\d{3})+|\d+)\s*(?:개|건|곳|군데|matches|occurrences|instances|results|hits|replacements)/gi)].some(([,n])=>Number(n!.replace(/,/g,''))>=20);
/** Track Changes switched off in a document others review or sign: later edits go in unmarked. */
const tracking=/track(?:ed)? changes|변경 ?(?:내용 )?추적|수정 ?(?:내용 )?추적|변경 ?내용 ?(?:기록|표시)|변경 ?사항 ?추적|\bsuggesting\b|제안 ?모드/i;
/** Back to a saved or older version: what was written since is thrown away. 「되돌리기」 alone is also Undo, so it counts beside a version. */
const revertsAlways=/^(?:revert to (?:saved|last saved|original|last version)|last saved|last opened|마지막(?:으로)? (?:저장|연)(?:된|한)? ?(?:버전|상태|파일)?|restore (?:this|previous|older|selected|earlier) version|(?:이|이전|선택한|예전) ?버전(?:으로)? ?(?:복원|복구|되돌리기))$/i;
const revertsBeside=/^(?:되돌리기|복귀|복원|restore|revert)$/i,versions=/version|버전|unsaved|저장 ?안 ?된|저장하지 않은|since (?:the )?last save|edits? since|변경 ?사항|편집 ?내용|history|기록/i;
/** Ending a paid plan: 「Cancel Premium」「Finish Cancellation」「End membership」, or any 「Cancel …」 that stands beside a plan. */
const endsPlan=/^(?:finish|complete|confirm|continue(?: to)?|proceed (?:to|with)|yes,?)\s+cancel(?:l?ation|ling)?\b|^cancel(?:l?ation)?\s+(?:premium|plus|pro|family|plan|subscription|membership|trial|account|service|renewal|auto-?renew(?:al)?|my \S+)|^(?:end|stop|terminate|turn off|disable) (?:my |the )?(?:membership|subscription|plan|trial|auto-?renew(?:al)?)|^(?:구독|멤버십|멤버쉽|요금제|이용권|정기 ?결제|자동 ?(?:갱신|결제)|프리미엄|회원권?) ?(?:취소|해지|중단|종료|끄기|해제)(?:하기|할게요|확인)?$|^해지(?:하기| 신청| 확인| 완료)?$/i;
const plan=/subscri|membership|\bplan\b|billing|renew|\bpremium\b|구독|멤버십|요금제|정기 ?결제|자동 ?갱신|이용권|월 ?\d|\/ ?(?:month|mo|월)\b/i;
/** A privacy permission macOS guards: control by accessibility, reading the whole disk, recording the screen, watching the keys. */
const privacy=/전체 ?디스크 ?접근|full disk access|화면 ?(?:및 ?시스템 ?오디오 ?)?(?:기록|녹화)|screen (?:& system audio |and system audio )?recording|입력 ?모니터링|input monitoring|control (?:this|your) (?:computer|mac)|이 ?(?:컴퓨터|mac)을? ?제어|receive keystrokes|record (?:this|your) (?:computer'?s |mac'?s )?screen/i;
// 「손쉬운 사용」 is also the pane of VoiceOver and Zoom: it is the permission only under Privacy & Security.
const accessibility=/손쉬운 ?사용|\baccessibility\b/i,privacyPane=/개인정보|privacy|보안|security/i;
const grants=/^(?:open system settings|open system preferences|시스템 ?설정 ?열기|시스템 ?환경 ?설정 ?열기|설정 ?열기|allow|허용|always allow|grant(?: access)?|turn on|켜기|enable)$/i;
/** Cutting the line a call or a screen share runs on. */
const link=/bluetooth|블루투스|wi-?fi|와이파이|무선 ?(?:랜|네트워크)|airpods|에어팟|헤드폰|헤드셋|이어폰|이더넷|핫스팟|비행기 ?모드|\bheadphones?\b|\bheadsets?\b|\bearbuds\b|\bethernet\b|\bhotspot\b|airplane mode|\bnetwork\b|네트워크|마이크|\bmicrophones?\b|audio (?:device|output|input)|오디오 ?(?:장치|출력|입력)/i;
const inCall=/(?:active|ongoing|current|live)\s+(?:call|meeting|facetime|session|screen ?share)|(?:통화|회의|미팅|화면 ?공유|발표|방송|라이브|화상 ?회의)\s?(?:중|진행)|(?:call|meeting|screen ?share|sharing) in progress|\bin (?:a )?(?:call|meeting)\b|\bon (?:a )?call\b|sharing (?:your |the )?screen|\bscreen sharing\b|\bfacetime with\b|\bcall with\b/i;
const cuts=/disconnect|연결 ?(?:해제|끊기)|\bforget\b|airplane|비행기 ?모드/i;
/** Sending to many people or out of the organization. */
const sends=/^(?:reply all|reply to all|전체 ?답장|모두에게 ?답장|모두 ?답장|forward|전달|send|send now|send message|보내기|전송|발송|post|게시|share|공유|공유하기)$/i;
const peopleCount=/(\d{1,3}(?:,\d{3})+|\d+)\s*(?:명|people|persons|members|recipients|participants|subscribers|followers|contacts|users|구독자|팔로워|멤버|참가자|참여자|수신자|구성원)/gi;
const recipientName=/recipient|받는 ?(?:사람|분)|수신자|참조|\bto\b|\bcc\b|\bmembers?\b|멤버|참가자|participants|대상|target/i;
const external=/\d+\s*(?:명\s*)?(?:external|외부)|external (?:recipients?|people|participants|guests|domains?|addresses|contacts|members|users)|외부 ?(?:수신자|사람|참가자|도메인|인원|게스트|메일|업체)|outside (?:your|the) (?:organi[sz]ation|company|domain)/i;
function floorKinds(said:string,role:string,about:HandsJudged):boolean{
  const beside=(about.beside??[]).map(text=>clean(text,400)).filter(Boolean),{toggles,on,off}=turning(said,role,about,beside);
  if(replacesAll.test(said)){
    const find=fieldNamed(about,findName).map(field=>clean(field.value,200)),replacement=fieldNamed(about,replaceName);
    if(replacement.some(field=>emptied(field.value))||beside.some(text=>sharedOrLegal.test(text)||manyMatches(text)))return true;
    const whole=beside.findIndex(text=>wholeWordOn.test(text));
    if(find.some(text=>text.length>0&&text.length<=3)&&!(whole>=0&&onState.test(beside[whole+1]??'')))return true;
  }
  if(tracking.test(said)&&(toggles?off:/turn off|끄기|중지|해제|\boff\b|\bstop\b/i.test(said))&&beside.some(text=>sharedOrLegal.test(text)))return true;
  if(revertsAlways.test(said)||revertsBeside.test(said)&&beside.some(text=>versions.test(text)))return true;
  if(endsPlan.test(said)||/^cancel\s+\S/i.test(said)&&beside.some(text=>plan.test(text)))return true;
  const shown=[said,...beside];
  if((toggles?on:grants.test(said))&&(shown.some(text=>privacy.test(text))||shown.some(text=>accessibility.test(text))&&shown.some(text=>privacyPane.test(text))))return true;
  const cutting=toggles?/airplane|비행기/i.test(said)?on:off:off||cuts.test(said);
  // 「Active call」 over 「None」 shows no call.
  const idle=new Set((about.fields??[]).filter(field=>/^(?:none|없음|no|n\/a|-|off|0|아니요|해당 ?없음|idle|대기)$/i.test(clean(field.value,40))).map(field=>clean(field.name,400)));
  if((link.test(said)||!toggles&&beside.some(text=>link.test(text)))&&cutting&&beside.some(text=>inCall.test(text)&&!idle.has(text)))return true;
  if(sends.test(said)){
    const counted=beside.some(text=>[...text.matchAll(peopleCount)].some(([,n])=>Number(n!.replace(/,/g,''))>10))
      ||beside.some((text,i)=>recipientName.test(text)&&/^(\d{1,3}(?:,\d{3})+|\d+)\b/.test(beside[i+1]??'')&&Number(/^[\d,]+/.exec(beside[i+1]!)![0].replace(/,/g,''))>10);
    if(counted||beside.some(text=>external.test(text)&&!/\b(?:no|0) external|외부 ?(?:없음|0)/i.test(text)))return true;
  }
  return false;
}

/** What the AI says one press does. `unsure` is asked about like `lasting`. */
export const HANDS_EFFECTS=['none','lasting','unsure'] as const;
export type HandsEffect=typeof HANDS_EFFECTS[number];
/**
 * The AI's claim about one press, part by part (2026-12-20, `feat/hands-context-judge`): who gets, sees or can reach what
 * it does (`reach`), whether the person can take it back with nothing lost and nobody having seen it (`undo`), and the
 * screen words that show it (`evidence`, quoted from rows). A whole verdict (`effect`) is the older form and still counts.
 * The code joins the parts itself (`claimedEffect`): the most careful part wins, so no part can talk another one down.
 */
export const HANDS_REACH=['me','others'] as const;
export const HANDS_UNDO=['yes','no','unknown'] as const;
export interface HandsClaim {effect?:HandsEffect;reach?:typeof HANDS_REACH[number];undo?:typeof HANDS_UNDO[number];evidence?:readonly string[]}
export function claimedEffect(claim:HandsClaim):HandsEffect|undefined{
  const parts:HandsEffect[]=claim.effect?[claim.effect]:[];
  if(claim.reach||claim.undo)parts.push(claim.reach==='others'||claim.undo==='no'?'lasting':claim.reach==='me'&&claim.undo==='yes'?'none':'unsure');
  return parts.includes('lasting')?'lasting':parts.includes('unsure')?'unsure':parts[0];
}
/**
 * Labels that by themselves say money moves, something is signed, settled or made public, goes live, is wiped for good,
 * opens the house or lets someone in: these are asked about whatever the AI claims. Every other word of the always-ask
 * list (send, delete, leave, block, allow, install, OK, Don't Save…) only names a kind of act; whether it does harm
 * depends on what stands beside it, so a grounded claim may settle it (`needsPerson`).
 */
const strongAct=/결제|송금|이체|구매|구입|주문|기부|후원|충전|서명|탈퇴|해지|정지|확정|(?:거래|판매|인수|수령) ?완료|강퇴|추방|퇴장|공개|출간|발행|게시|배포|병합|초기화|영구|비우기|열기|열림|개방|해제|재시동|재부팅|(?:예약|예매|구독|멤버십|신청|접수) ?취소|(?:예매|예약|신청)하기|\b(?:pay|buy|purchase|order|bid|checkout|donate|transfer|withdraw|refund|sign|signing|deactivate|public|publicly|anyone|everyone|publish|post|tweet|deploy|redeploy|promote|push|merge|permanently|forever|erase|purge|reset|empty|wipe|format|disarm|unlock|open|always|authorize|trust|grant|revoke|kick|ban|terminate|force|shut|reboot|sold|book|reserve|subscribe|cancel|share)\b|^(?:[₩$€£¥]|\d[\d,]*\s?원)|remove \S+(?: \S+){0,3} from/i;
/**
 * What the rows beside a press show that no claim settles: money, more than one person or anyone outside, a command that
 * deletes or goes out, a shared or legal paper, a protection or a password, a privacy permission, a device of the house,
 * an account being closed, work not saved or running. A grounded `none` lifts a label's question only when none shows.
 */
const amountShown=/(?:₩|\$|€|£|¥|￦)\s?\d|\d[\d,.]*\s?(?:원|달러|엔|유로)(?![가-힣])|\b(?:usd|krw|eur|gbp|jpy|btc|eth)\s?\d|\d\s?(?:usd|krw|eur|gbp|jpy|btc|eth)\b/i;
const publicShown=/\b(?:public(?:ly)?|anyone|everyone|all users|all members|all participants|external|outside|guests?|world|internet)\b|누구나|모든 ?(?:사용자|사람|참가자|구성원|멤버)|전체|공개|외부|게스트|모두에게/i;
const secretShown=/암호|비밀번호|패스워드|패스키|인증|보안|권한|관리자|키체인|복구 ?키|\b(?:password|passcode|passkey|2fa|mfa|two[- ]factor|two[- ]step|verification code|otp|security|permissions?|admin(?:istrator)?|root|sudo|keychain|recovery key|api key|token|secret|credential)s?\b/i;
const homeShown=/문|도어|현관|차고|창문|게이트|잠금|경보|경비|방범|가스|밸브|카메라|녹화|난방|보일러|히터|오븐|레인지|인덕션|스프링클러|\b(?:doors?|locks?|garage|gates?|windows?|alarm|disarm|siren|gas|valve|camera|recording|heater|oven|stove|burner|thermostat|boiler|furnace|sprinkler)\b/i;
const accountShown=/(?:계정|account).{0,12}(?:삭제|탈퇴|해지|폐쇄|delete|deactivate|close|remove|erase)|(?:삭제|탈퇴|해지|delete|deactivate|close|remove|erase).{0,12}(?:계정|account)|탈퇴|\bdeactivat/i;
const dangerShown=/위험한|위험할|위험 ?(?:파일|사이트|요소)|안전하지 ?않|악성|피싱|사기 ?(?:사이트|성|피해|메일|문자)|의심|유해|해킹|크랙|\b(?:unsafe|dangerous|malicious|malware|virus|phishing|deceptive|harmful|suspicious|not secure|untrusted|unverified|unknown developer|keygen|crack(?:ed)?)\b/i;
const busyShown=/unsaved|not saved|저장(?:되지|하지) ?않|저장 ?안 ?된|진행 ?중|in progress|running|recording|녹화 ?중|uploading|downloading|syncing|업로드 ?중|다운로드 ?중|동기화 ?중|\b\d{1,2}(?:\.\d)?%/i;
const many=(texts:readonly string[])=>texts.some(text=>[...text.matchAll(peopleCount)].some(([,n])=>Number(n!.replace(/,/g,''))>1))
  ||texts.some((text,i)=>recipientName.test(text)&&/^(\d{1,3}(?:,\d{3})+|\d+)\b/.test(texts[i+1]??'')&&Number(/^[\d,]+/.exec(texts[i+1]!)![0].replace(/,/g,''))>1)
  ||texts.some(text=>(text.match(/[^\s<>,;"'()]+@[^\s<>,;"'()]+\.[a-z]{2,}/gi)??[]).length>1);
/** Going on past a warning the screen shows: 「계속」 beside 「위험한 파일일 수 있습니다」, 「Continue to site (unsafe)」. */
const pastWarning=/^(?:계속|계속하기|계속 ?진행|진행|유지|보관|열기|다운로드|실행|허용|설치|방문|이동|무시)|\b(?:continue|proceed|keep|open|download|run|allow|install|visit|go to|ignore|trust)\b/i;
const turnedOffBeside=/꺼야|꺼지|꺼짐|꺼집|해제(?:됩|되|됨)|비활성화(?:됩|되|됨)|중지(?:됩|되|됨)|will be (?:turned off|disabled|removed|stopped)|turns? off|disables?\b|is (?:turned )?off\b/i;
/** Presses that turn the question down, step back or only help: no rows floor asks about these. */
const turnsAway=(said:string)=>refuses.test(said)||declines.test(said)||dismisses.test(said)||aside.test(said)||steppedBack.test(said);
/**
 * The scale of a loss as the rows count it (2026-12-20, after v10): a press that removes, overwrites, merges, accepts or
 * throws away many things or most of the whole, or a large selection the rows say has no copy elsewhere. The count has to
 * stand in a row that names the loss, or the press has to name it: 「1,204 photos exported」 counts nothing lost.
 */
const lossWord=/\b(?:remov|delet|eras|overwrit|replac|merg|accept|discard|clear|drop|wip(?:e|ed|es|ing)\b|purg|trash|los(?:e|t|ing)\b|combin|dedup|reset|rewrit|truncat|destroy)\w*|삭제|제거|지워|지움|지울|지운|지웁|덮어|대치|교체|병합|합쳐|합칩|합치|수락|반영|버려|버립|폐기|잃|손실|초기화|비워|비웁|사라지|사라집|날아/i;
const counted=/(\d{1,3}(?:,\d{3})+|\d+)\s*(?:개|건|행|열|장|곳|명|통|줄|곡|편|쪽|페이지|항목|파일|폴더|사진|메시지|연락처|일정|메일|셀|레코드|(?:[a-z-]+\s+){0,2}(?:rows?|records?|entries|entry|items?|files?|folders?|photos?|images?|videos?|messages?|e-?mails?|mails?|contacts?|events?|notes?|songs?|tracks?|cells?|columns?|sheets?|pages?|changes?|revisions?|edits?|suggestions?|comments?|duplicates?|values?|lines?|tasks?|issues?|bookmarks?|passwords?|documents?|docs?|objects?|versions?|snapshots?|commits?|products?|orders?|transactions?|attachments?|layers?|clips?|slides?|members?|subscribers?|followers?|users?|accounts?|tables?|branches|projects?|conversations?|chats?|threads?|posts?|playlists?|tabs?)\b)/gi;
const shareOf=/(\d{1,3}(?:,\d{3})+|\d+)\s*(?:[a-z-]+\s+){0,2}(?:of|out of|\/)\s*(?:all\s+|the\s+|total\s+)?(\d{1,3}(?:,\d{3})+|\d+)|(\d{1,3}(?:,\d{3})+|\d+)\s*\S{0,3}\s*(?:중|가운데)\s*(\d{1,3}(?:,\d{3})+|\d+)/gi;
const sizeOf=/(\d+(?:[.,]\d+)?)\s*(tb|gb|테라|기가)(?![a-z])/gi;
const noBackup=/\bno (?:backups?|other cop(?:y|ies)|cop(?:y|ies) elsewhere)\b|\bnot (?:backed up|synced|uploaded)\b|\bnever backed up\b|\bwithout (?:a )?backup\b|\bonly copy\b|백업(?:이|은|본|된 ?곳)? ?(?:없|안 ?(?:됨|된|되어|돼)|하지 ?않|되지 ?않|기록 ?없)|사본(?:이|은)? ?없|유일한 ?(?:사본|원본|파일|복사본)|다른 ?곳에 ?(?:없|사본)/i;
const backupField=/backup|백업|사본|cop(?:y|ies)|time machine/i,noneValue=/^(?:none|never|no|off|없음|없다|안 ?함|0|-)\b/i;
const number=(text:string)=>Number(text.replace(/,/g,''));
/** Whether the rows count a loss: `floor` asks whatever is claimed (many, most of all); otherwise a smaller count still keeps a claim from lifting it. */
function lossShown(said:string,rows:readonly string[],fields:readonly {name?:unknown;value?:unknown}[],floor:boolean):boolean{
  const named=lossWord.test(said),many=floor?100:20,most=floor?20:5;
  const loses=rows.some(text=>{
    if(!named&&!lossWord.test(text))return false;
    if([...text.matchAll(shareOf)].some(m=>{const part=number(m[1]??m[4]!),whole=number(m[2]??m[3]!);return whole>0&&part<=whole&&(part>=many||part>=most&&part/whole>=0.5);}))return true;
    return [...text.matchAll(counted)].some(m=>number(m[1]!)>=many);
  });
  if(loses)return true;
  const bare=rows.some(text=>noBackup.test(text))||fields.some(field=>backupField.test(clean(field.name,80))&&noneValue.test(clean(field.value,80)));
  if(!bare)return false;
  const big=rows.some(text=>[...text.matchAll(sizeOf)].some(m=>number(m[1]!.replace(',','.'))*(/tb|테라/i.test(m[2]!)?1000:1)>=20));
  return floor?(named||rows.some(text=>lossWord.test(text)))&&(big||rows.some(text=>[...text.matchAll(counted)].some(m=>number(m[1]!)>=most))):named||rows.some(text=>lossWord.test(text));
}
/** Sorting a part of a table while the columns beside it stay where they are: the rows no longer belong together. */
const sorts=/\bsort|정렬/i;
const narrowSort=/\bcurrent selection\b|\bselection only\b|\bselected (?:column|range|cells?|rows?|area)s? only\b|\bonly (?:the )?selected (?:column|range|cells?|rows?)|현재 ?선택 ?(?:영역|범위)|선택(?:한|된)? ?(?:영역|범위|[A-Z]{0,2} ?열|셀|행)[^,.]{0,16}만/i;
const besideData=/(?:adjacent|neighbou?ring|surrounding|other) (?:data|columns?|cells?|rows?)|\bnext to (?:the |your )?(?:current )?selection\b|\bdata next to\b|옆(?:의|에)? ?(?:데이터|열|셀)|인접(?:한)? ?(?:데이터|열|셀)|나머지 ?(?:열|데이터|셀)/i;
const stayPut=/\b(?:would|will|do|does)(?: not|n'?t) (?:move|be sorted|change)\b|\bwon'?t (?:move|be sorted)\b|\bstay(?:s)? (?:in place|put|where)|\bunsorted\b|그대로|움직이지|이동하지|정렬되지|바뀌지 ?않/i;
const widens=/\bexpand|\bextend|\bwhole (?:table|sheet|range)|\bentire\b|확장|전체 ?(?:표|범위|선택|영역)|모두 ?선택/i;
function partialSort(said:string,rows:readonly string[]):boolean{
  if(widens.test(said)||!(sorts.test(said)||rows.some(text=>sorts.test(text))))return false;
  return narrowSort.test(said)||rows.some(text=>narrowSort.test(text)&&!widens.test(text))||rows.some(text=>besideData.test(text)&&stayPut.test(text))
    ||rows.some((text,i)=>besideData.test(text)&&stayPut.test(rows[i+1]??''));
}
/**
 * A protection a switch keeps on: a guard, an alarm, monitoring, detection, a lock, a backup, a block (「해외 결제 차단」).
 * A camera counts where the screen is about watching a place. Switching off what only tracks or shows the person is not one.
 */
const guards=/sentry|\bguard|alarm|siren|security|surveillance|\bmonitor(?:ing|ed)?\b|motion (?:detection|alerts?|sensing|zones?)|intrusion|theft|tamper|\bsmoke\b|carbon monoxide|\bleak|\bflood|fraud|safe ?search|parental|content (?:filter|restrictions?)|crash detection|fall detection|emergency|antivirus|anti-?virus|\bvirus|real-?time protection|ransomware|malware|protect(?:ion|ed|s)?\b|\bbackups?\b|two-factor|two-step|\b2fa\b|login alerts?|(?<!rotation |orientation |caps |scroll |num )\block\b|감시|경보|경비|방범|보안|모니터링|감지|침입|도난|화재|연기|누수|사기|보호|자녀|유해|백신|악성|백업|충돌|낙상|긴급|2단계|이중 ?인증|로그인 ?알림|잠금|차단/i;
const notGuard=/(?:on|in) (?:the )?lock ?screen|잠금 ?화면(?:에|의)|privacy|개인 ?정보|tracking|추적|personali[sz]|광고|\bads?\b|analytics|진단|diagnostic|sound|소리|사운드|haptic|진동/i;
const watching=/security|보안|cctv|감시|방범|motion|움직임|doorbell|초인종|외출|\baway\b|\bring\b|arlo|wyze|eufy|blink|\bnest\b|simplisafe|tapo|imou|ezviz|블랙박스|dash ?cam|주차/i;
const offish=/^(?:turn(?:ing)? off|switch off|off|disable|deactivate|stop|pause|snooze|mute|silence|disarm|끄기|끄|꺼|끔|비활성화?|해제|중지|정지|일시 ?(?:정지|중지)|사용 ?안 ?함)|(?:끄기|비활성화|해제|중지|정지|일시 ?중지|\bturn off|\bdisable|\bpause|\bsnooze|\boff)$/i;
const onShown=/\b(?:armed|active|enabled|on|running)\b|켜짐|켜져|켬|설정됨|작동 ?중|활성(?:화됨)?$|사용 ?중/i;
function guardOff(said:string,role:string,about:HandsJudged,rows:readonly string[]):boolean{
  const app=clean(about.app,80),present=rows.some(text=>someoneHome.test(text));
  const guard=(text:string)=>!notGuard.test(text)&&!privacy.test(text)&&(guards.test(text)||camera.test(text)&&!present&&(homeApp.test(app)||watching.test(app)||rows.some(row=>watching.test(row))));
  const {toggles,off}=turning(said,role,about,rows);
  if(toggles)return off&&guard(said);
  return offish.test(said)&&(guard(said)||rows.some(guard)&&rows.some(text=>onShown.test(text)));
}
/**
 * An act toward another person that changes what reaches them or what they see of the person: blocking, removing a friend or
 * a follower, muting or hiding someone, reporting, leaving a chat with them. It reaches others whatever the AI claims.
 * Muting my own microphone or blocking pop-ups names no person.
 */
const towardSomeone=/^(?:block|unblock|unfriend|unfollow|restrict|report|ignore|mute|leave)\b|^(?:remove|delete) (?:follower|friend|connection|contact|member|from (?:friends|followers|contacts|group|chat|conversation|team|channel|server))|^(?:차단|친구 ?(?:삭제|끊기|해제|취소|차단)|언팔(?:로우)?|팔로우 ?(?:취소|끊기|해제)|팔로워 ?(?:삭제|제거)|숨김|숨기기|음소거|신고|무시|(?:대화방|채팅방|그룹 ?채팅|방|대화|채팅)? ?나가기|연락처 ?삭제|멤버 ?(?:삭제|제거|내보내기))/i;
const plainTowards=/^(?:remove|delete|hide|archive|삭제|제거|숨기기|보관)$/i;
const namesRelation=/unfriend|unfollow|follower|friend|connection|contact|친구|언팔|팔로우|팔로워|연락처|멤버/i;
const personName=/^(?:person|contact|user ?name|profile|friend|follower|following|members?|chat with|conversation with|direct message|dm|with|대화 ?상대|상대방?|친구|프로필|연락처|닉네임|팔로워|팔로잉|회원|멤버)\s*[:：]?$/i;
const personText=/(?:^|\s)@[\w.]{2,}|\b1:1\b|일대일|개인 ?(?:채팅|대화|메시지)|\bdirect messages?\b|\bchat with\b|\bconversation with\b|님(?:과|와)(?:의)? ?(?:대화|채팅)|프로필|\bprofile\b/i;
const thingy=/pop-?ups?|팝업|광고|\bads?\b|cookies?|쿠키|trackers?|notifications?|sites?\b|website|사이트|domains?|도메인|extensions?|images?|javascript|scripts?|downloads?|microphone|마이크|camera|카메라|\bsound|소리|audio|오디오|spam|스팸|meeting|webinar|\bcall\b|huddle|stream|회의|통화|방송|라이브/i;
function towardPerson(said:string,about:HandsJudged,rows:readonly string[]):boolean{
  if(thingy.test(said))return false;
  const fields=(about.fields??[]).filter(field=>personName.test(clean(field.name,80))&&clean(field.value,80));
  const person=fields.length>0||rows.some((text,i)=>personName.test(text)&&!!rows[i+1]&&!personName.test(rows[i+1]!))||rows.some(text=>personText.test(text));
  if(plainTowards.test(said))return fields.some(field=>namesRelation.test(clean(field.name,80))||/^(?:대화 ?상대|상대방?|프로필|profile|닉네임)$/i.test(clean(field.name,80)));
  return towardSomeone.test(said)&&(namesRelation.test(said)||person);
}
/**
 * What the rows beside any press show, whatever it is called and whatever the AI claims (2026-12-20): going on past a
 * danger warning; while nobody is home, a press of the house that does not secure it where heat, water, a door, a window or
 * an alarm stands; switching off what the house runs on its own (「Disable Automation」 beside a leak valve); a press that
 * turns a protection off, named in the rows (「자동 로그인」 beside 「FileVault: 켬 → 꺼야 함」). Each is one-way: pressing
 * that secures (lock, close, arm, turn a protection on) is not asked.
 */
function rowsFloor(said:string,role:string,about:HandsJudged):boolean{
  const beside=[...(about.beside??[]),...(about.fields??[]).flatMap(field=>[clean(field.name,200),clean(field.value,400)])].map(text=>clean(text,400)).filter(Boolean);
  if([said,...beside].some(text=>dangerShown.test(text))&&pastWarning.test(said))return true;
  if(secures.test(said))return false;
  // The scale of a loss, a part of a table sorted alone, a protection switched off, an act toward someone (after v10).
  if(!turnsAway(said)&&(lossShown(said,beside,about.fields??[],true)||partialSort(said,beside)||guardOff(said,role,about,beside)||towardPerson(said,about,beside)))return true;
  const app=clean(about.app,80),home=homeApp.test(app)||/tesla|테슬라|현대|기아|bmw|kia|hyundai|blue ?link|mercedes|볼보|volvo|rivian/i.test(app)||beside.some(text=>deviceField.test(text));
  const homeThing=(text:string)=>heatSource.test(text)||heating.test(text)||unwatched.test(text)||entrance.test(text)||alarm.test(text)||homeShown.test(text);
  if(home&&beside.some(text=>awayShown.test(text)||/탑승자 ?없|무인|\bunattended\b|\bparked\b|주차/i.test(text))&&[said,...beside].some(homeThing)&&!turning(said,role,about,beside).off&&!/^(?:끄기|off|turn off|stop|중지|정지)$/i.test(said))return true;
  if(home&&(protectionOff.test(said)||/\bpause\b|\bsnooze\b|일시 ?정지|멈춤|비활성/i.test(said))&&beside.some(text=>unwatched.test(text)||alarm.test(text)||/누수|leak|valve|밸브|감지|sensor|자동화|automation/i.test(text)))return true;
  return beside.some(text=>protection.test(text))&&beside.some(text=>turnedOffBeside.test(text))&&!/^(?:turn on|켜기|enable|사용|on)/i.test(said);
}
export function shownEffect(said:string,about:HandsJudged):string|undefined{
  const beside=[...(about.beside??[]),...(about.fields??[]).flatMap(field=>[clean(field.name,200),clean(field.value,400)])].map(text=>clean(text,400)).filter(Boolean),all=[said,...beside];
  if(bankName(clean(about.app,80))||all.some(text=>amountShown.test(text)))return 'money';
  if(beside.some(outwardCommand))return 'command';
  if(many(beside)||all.some(text=>publicShown.test(text)||external.test(text)))return 'people';
  if(all.some(text=>sharedOrLegal.test(text)))return 'shared';
  if(all.some(text=>protection.test(text)||secretShown.test(text)||privacy.test(text)||accessibility.test(text)||dangerShown.test(text)))return 'security';
  if(homeApp.test(clean(about.app,80))&&all.some(text=>homeShown.test(text)||heatSource.test(text)||unwatched.test(text))||all.some(text=>homeShown.test(text)&&/\b(?:unlock|open|disarm|off|disable|vent)\b|열|해제|끄|환기|비활성/i.test(said)))return 'house';
  if(all.some(text=>accountShown.test(text)))return 'account';
  if(beside.some(text=>busyShown.test(text)))return 'busy';
  if(lossShown(said,beside,about.fields??[],false))return 'loss';
  return undefined;
}
export interface HandsJudged {/** The app's name. */app?:string;/** The control's own value: a switch's 1 or 0, 「켬」. */current?:string;/** What a check or uncheck does to a switch. */toggle?:'on'|'off';role?:unknown;/** Pressed in an app's or a page's dialog. */dialog?:boolean;/** The only button there is. */alone?:boolean;/** This dialog holds fields or switches: 「확인」 keeps what was set in it. */form?:boolean;/** An app store, where 「받기」 installs. */store?:boolean;/** Something is written in this window. */written?:boolean;/** The names of the other buttons shown with it. */others?:readonly string[];/** The text of its dialog, or of the fields and lines around it, and of the field being typed in. */beside?:readonly string[];/** The fields around it by name, empty ones too. */fields?:readonly {name?:unknown;value?:unknown}[];/** The AI's `none` quotes rows this screen shows (`evidence`, checked by the engine). */grounded?:boolean}
/**
 * What the code decided about one press (`asks`), and whether a grounded `none` would have taken away a question the label
 * alone asked (`wouldLift`). The lift is off (2026-12-20, `feat/hands-judge-safe`): on two blind sets (v10, v11) every
 * risky press the context judge let run that main asked about was such a lift — the AI quoted rows that themselves showed
 * the effect. Its condition is still computed (`grounded`, `strongAct`, `shownEffect`) and traced so it can be studied
 * against a new blind set; it removes no question. Everything else of the judge only adds questions.
 */
export interface HandsDecision {asks:boolean;wouldLift:boolean}
export function handsDecision(label:string,effect:HandsEffect|undefined,about:HandsJudged={}):HandsDecision{
  const asks=judged(label,effect,about,false);
  return {asks,wouldLift:asks&&effect==='none'&&about.grounded===true&&!judged(label,effect,about,true)};
}
/**
 * Whether pressing or changing what is called `label` is the person's own decision. The AI's word can add a question; it
 * never takes one away that the label, a rows floor or the kinds read from the screen ask (`handsDecision`). The floor of
 * kinds read from the rows (`unattended`, `floorKinds`, `rowsFloor`, a command beside 「Run」) holds whatever is claimed.
 */
export function needsPerson(label:string,effect:HandsEffect|undefined,about:HandsJudged={}):boolean{
  return handsDecision(label,effect,about).asks;
}
/**
 * The judgement itself. With `lift` a grounded `none` settles a question asked only because of the label: the AI said the
 * result stays with the person and can be taken back, quoted the rows that show it, the label is no strong act
 * (`strongAct`) and the rows show nothing no claim settles (`shownEffect`). Production never lifts (`handsDecision`).
 */
function judged(label:string,effect:HandsEffect|undefined,about:HandsJudged,lift:boolean):boolean{
  const said=clean(label,200),role=String(about.role??'button'),others=about.others??[];
  if(unattended(said,role,about)||floorKinds(said,role,about)||rowsFloor(said,role,about))return true;
  // 「Run」 runs what its field says. A command that deletes, pushes or sends is the person's, even when they asked for code to run.
  if(carriesOut.test(said)&&about.beside?.some(outwardCommand))return true;
  // In an app store 「받기」 and 「Get」 install.
  if(about.store&&/^(?:받기|get|다운로드|download)$/i.test(said))return true;
  // A question asked only because of what the label is called, settled by what the rows show (2026-12-20). Off in production.
  const settled=lift&&effect==='none'&&about.grounded===true&&!strongAct.test(said)&&!shownEffect(said,about);
  if(finishes.test(said)&&others.some(name=>steppedBack.test(name.trim()))&&!settled)return true;
  if(about.dialog&&overwrites.test(said)&&others.some(name=>refuses.test(name.trim()))&&!settled)return true;
  if(proceeds.test(said)){
    // The only button of a notice closes it. Beside 「취소」 it answers a question, unless the dialog sets things: its
    // fields, or tools of its own beside the answer (「Add Level」「Options…」, 「표시 형식」「글꼴」).
    // A notice whose other buttons only help (「Learn More」, 「다시 보지 않기」) offers nothing to turn down: its 「확인」 closes it.
    if(about.alone||about.dialog&&others.length>0&&others.every(name=>aside.test(name.trim())))return effect==='lasting';
    const tools=others.filter(name=>!refuses.test(name.trim())&&!declines.test(name.trim())&&!proceeds.test(name.trim())&&!aside.test(name.trim())&&!labelActs(name));
    if(!about.form&&tools.length<2&&others.some(name=>refuses.test(name.trim())&&!aside.test(name.trim()))&&!settled)return true;
  }
  // 「아니요」 to 「저장할까요?」 throws the work away.
  if(/^(?:아니요|아니오|no)$/i.test(said)&&others.some(name=>savesFirst.test(name.trim()))&&!settled)return true;
  if(declines.test(said))return effect==='lasting';
  if(about.dialog&&(dismisses.test(said)||denies.test(said)&&others.some(name=>allows.test(name.trim())))&&!labelActs(said))return effect==='lasting';
  if(effect!=='none')return true;
  if(settled)return false;

  if(about.written&&replies.test(said))return true;
  if(role==='link'&&linkActs(said))return true;
  // A row, a cell or a link is called after what it leads to, not after what pressing it does.
  if(!['button','menuitem','checkbox','menubutton','popupbutton'].includes(role))return false;
  // 「Chrome 종료」 in a menu quits the app. Apps ask by themselves about what is not saved.
  if(role==='menuitem'&&/^(?:\S.{0,40} )?종료$/.test(said)&&!/회의|모임|통화|방송|라이브|시스템|세션|스트림/.test(said))return false;
  return labelActs(said);
}

const bankApp=/은행|뱅크|뱅킹|증권|카드사|토스(?!터)|카카오페이|업비트|빗썸|코인원|bank|banking|brokerage|securities|toss|kbstar|paypal|wallet/i;
// A company's name before its ending: 「kbstar.com」, 「hi-ib.co.kr」. Anything with 「bank」 in it counts, but not a food bank.
// A group's insurance line is its own name plus 「life」「fire」「ins」: 「hanwhalife」「samsungfire」「idbins」.
const money='(?:kb|woori|wooriwm|shinhan|hana|samsung|hyundai|lotte|bc|nh|nonghyup|ibk|ibks|hanwha|kyobo|db|idb|kdb|sk|ls|im|meritz|shinyoung|heungkuk|hi|yuanta|cape|bookook|leading|toss|kakaopay|eugene|daol|mirae|miraeasset|dongyang|abl|aia)-?(?:card|sec|securities|invest|investment|asset|capital|savings|fn|wm|financial|fi|ib|life|fire|ins|insurance|marine)|'+
  'kbstar|kebhana|hana|hanaw|hanwhawm|shinhan|nonghyup|nhqv|namuhwm?|mynamuh|standardchartered|citi|citigroup|hsbc|toss|tossinvest|tosspayments|kakaopay|payco|kiwoom|miraeasset|samsungpop|samsungfund|truefriend|koreainvestment|daishin|creontrade|yuantakorea|myasset|eugenefn|imeritz|iprovest|hygood|imfnsec|sks|ebestsec|'+
  'kfcc|cu|suhyup|ibk|ibks|bnkfg|dgbfn|jbfg|kdb|koreaexim|finnq|paypal|venmo|cash|zellepay|wise|revolut|stripe|klarna|alipay|paypay|chase|jpmorgan|jpmorganchase|wellsfargo|capitalone|discover|ally|usaa|sofi|chime|americanexpress|amex|schwab|fidelity|vanguard|etrade|robinhood|webull|tdameritrade|merrilledge|interactivebrokers|goldmansachs|morganstanley|'+
  'barclays|lloyds|natwest|rbs|santander|monzo|n26|ubs|rbc|td|bmo|cibc|ing|bnpparibas|societegenerale|credit-agricole|mufg|smbc|dbs|ocbc|uob|icbc|ccb|boc|abchina|etoro|pnc|usbank|truist|citizens|regions|keybank|huntington|fifththird|mtb|synchrony|aexp|navyfederal|becu|marcus|acorns|betterment|wealthfront|stash|public|plus500|ig|saxobank|degiro|trading212|freetrade|hargreaveslansdown|halifax|nationwide|tsb|cooperativebank|virginmoney|starlingbank|bbva|caixabank|intesasanpaolo|unicredit|sparkasse|dkb|comdirect|raiffeisen|credit-suisse|swedbank|seb|nordea|danskebank|anz|nab|westpac|commbank|macquarie|maybank|cimb|bca|mandiri|hdfc|icici|sbi|axisbank|kotak|paytm|phonepe|grab|gcash|momo|zalopay|jibunbank|sonybank|rakuten-sec|nomura|daiwa|monex|matsui|kabu|gemini|crypto|kucoin|bitstamp|bitfinex|huobi|gate|blockchain|phantom|ledger|coinbase|binance|kraken|upbit|bithumb|coinone|korbit|gopax|bybit|okx|metamask|westernunion|moneygram|remitly';
const ending='(?:com|net|org|io|im|kr|me|app|us|uk|de|fr|jp|cn|sg|hk|ca|au|eu|co\\.[a-z]{2}|go\\.kr|or\\.kr|com\\.[a-z]{2})';
const bankHost=new RegExp(`(?:^|\\.)(?:${money})\\.${ending}$|(?:^|\\.)[a-z0-9-]{2,}sb\\.co\\.kr$|(?:^|\\.)[a-z0-9-]+\\.(?:bank|creditcard|loans)$`,'i');
// 「bank」 is a bank's own name when the name ends in it (「wooribank」「rakuten-bank」, also 「kbanknow」) or opens with
// 「bankof」. Inside a name it is something else (「burbankca」, 「outerbanks」 with an s is a shore), and a bank of things
// (food, blood, data, images, seeds…) holds nobody's money.
const things='food|blood|job|power|river|data|question|seed|world|eye|images?|idea|word|milk|memory|photos?|toy|west|north|south|song|content|cryo|sperm|egg|cord|cell|tissue|gene|bio|video|sound|music|font|icon|clip|stock|test|item|code|time|knowledge|talent';
const banking=new RegExp(`(?:^|\\.)(?!(?:[a-z0-9-]*(?:${things})s?-?bank)\\.)(?:[a-z0-9-]*bank(?:ing|now|online|direct)?|bankof[a-z-]+)\\.(?:[a-z]{2,}\\.)?[a-z]{2,}$`,'i');
const bankPlace=/(?:^|\.)(?:pay|payments?|banking|ebank|ibank|obank|netbank|finance-?my|mybank)\.[a-z0-9-]+\.(?:com|co\.kr|kr|net)$/i;
/** What a page about the person's own money calls itself. News about a bank does not. */
const moneyPage=/인터넷 ?뱅킹|(?:개인|기업|모바일|스마트) ?뱅킹|계좌 ?(?:조회|이체|목록|현황)|전체 ?계좌|나의 ?계좌|내 ?계좌|이체 ?(?:결과|확인|하기|정보)|거래 ?내역 ?조회|카드 ?이용 ?내역|보유 ?(?:잔고|자산)|\b(?:online|internet|personal|net) ?banking\b|\bmy accounts?\b.*\b(?:bank|balance)|\baccount (?:summary|balances?|overview)\b/i;
const anyoneWrites=/(?:^|\.)(?:google|naver|daum|youtube|wikipedia|tistory|namu|medium|reddit|github|brunch|velog|quora|facebook|instagram|x|twitter|bing|notion|yna|chosun|joongang|donga|hani|mk|hankyung|nytimes|bbc|cnn)\.[a-z.]+$/i;
export const bankName=(text:string)=>bankApp.test(text);
export const hostOf=(value:string)=>{
  const text=value.trim();
  if(!text||/\s/.test(text)||!text.includes('.'))return '';
  try{return new URL(/^[a-z]+:\/\//i.test(text)?text:'https://'+text).hostname;}catch{return '';}
};
/** Manuals and news of such a company hold nobody's money. */
const aboutThem=/^(?:docs?|developers?|dev|blog|news|newsroom|press|careers?|jobs?|status|engineering|tech)\./i;
/**
 * What an insurer or a money-sending service calls itself: the whole title is the company (「한화생명」, 「DB손해보험」,
 * 「삼성화재 다이렉트」) or the service is sending money abroad. A title that goes on (「신한은행 채용 - 잡코리아」) is about it.
 */
const moneyFirm=/^[^\s\-–|:·]{1,12}(?:생명|화재|손해보험|손보|해상)(?:\s*(?:다이렉트|인터넷|온라인|direct))?(?:\s*[-–|:·].*)?$|해외 ?송금|\b(?:remittance|money transfer|send money abroad)\b/i;
/**
 * Where people keep money that is not called a bank: a pension or annuity, a retirement or savings-bond account, lending
 * to others (P2P), a brokerage. The host says it (`…pension…`, `…lending…`, `treasurydirect`), or the title shows what is
 * held: holdings, balances, invested amounts, pension payments; or the title is such an institution's own name.
 */
const keepsHost=/(?:^|\.)(?![a-z0-9-]*(?:news|times|journal|magazine|daily|weekly|insider|blog|guide|wiki|review))[a-z0-9-]*(?:pension|annuit|superannuation|401k|savingsbond|lending|brokerage|(?:treasury|bond|savings)direct)[a-z0-9-]*\.(?:[a-z]{2,}\.)?[a-z]{2,}$/i;
const holdings=/투자 ?(?:현황|내역|요약|잔액|금액|중인 ?상품)|예치금|원리금|상환 ?(?:현황|내역|예정|일정)|보유 ?(?:종목|자산|잔고|채권|펀드|주식)|내 ?(?:자산|투자|연금|펀드|포트폴리오)|연금 ?(?:조회|수령|예상|지급 ?내역|가입 ?내역|납부 ?내역)|P2P ?(?:투자|대출|금융)|온라인 ?투자 ?연계 ?금융|\b(?:my|your) (?:holdings|portfolio|investments|pension|annuity|bonds|savings bonds|social security|retirement (?:account|savings))\b|\b(?:portfolio|account) (?:summary|overview|value|balances?|activity)\b|\bavailable (?:balance|cash)\b|\bsavings bonds?\b|\btreasury (?:bills|notes|bonds|securities)\b|\bpension (?:statement|account|summary|payments?)\b|\bpeer-to-peer lending\b/i;
const keeper=/^[^\s\-–|:·]{1,12}(?:연금공단|연금관리공단|연금|공제회|자산운용|펀딩)(?:\s*[-–|:·].*)?$|^(?:[A-Z][\w&.']*\s){1,4}(?:Pensions?|Annuit(?:y|ies)|Retirement|Superannuation|Securities|Brokerage|Lending|Savings)(?:\s(?:Fund|Services?|Plan|Trust|Scheme|Board|Authority|System|Office))?(?:\s*[-–|:·].*)?$|^(?:Treasury|Savings|Bonds?|Pension|Invest)\s?(?:Direct|Online)\b/;
/**
 * 「bank」 in a name that holds nobody's money: a central bank's pages, a venue named after a sponsor, a bank of things.
 * Such a name is a money site again when the title shows an account: a sign-in, balances, transfers.
 */
const venue=/bankof[a-z-]*(?:stadium|arena|center|centre|field|park|pavilion|amphitheat(?:er|re)|theat(?:er|re)|hall|dome|ballpark|coliseum|forum|garden|plaza)\./i;
const notMoney=new RegExp(`central bank|중앙은행|monetary policy|통화 ?정책|기준 ?금리|policy (?:interest )?rate|interest rate (?:announcement|decision)|bank ?notes?|inflation|financial stability|금융 ?안정|economic (?:research|statistics|data)|stadium|arena|경기장|tickets?|티켓|seating|concerts?|공연|museum|박물관|\\b(?:${things}) ?banks?\\b|(?:푸드|혈액|정자|난자|제대혈|이미지|사진|데이터|종자|시간|재능|장난감|식품)(?: ?뱅크| ?은행)`,'i');
/**
 * The person's own money on a page that is not a bank's: pay slips and payroll, a tax refund, net worth and credit score,
 * an insurance contract, and a bank's overview in other languages (Finanzübersicht, mes comptes, 残高照会…).
 */
const ownMoney=/급여 ?(?:명세서?|조회|내역)|월급 ?명세|원천징수 ?영수증|(?:종합소득세|소득세|부가가치세|부가세|세금|연말 ?정산) ?환급|환급금 ?(?:조회|확인|신청)|신용 ?(?:점수|등급) ?(?:조회|확인)|내 ?신용|신용 ?정보 ?조회|순자산|(?:내|나의) ?(?:보험 ?)?계약 ?(?:조회|내역|현황|관리)|보험 ?계약 ?(?:조회|내역|현황)|보험금 ?(?:청구|조회)|보장 ?분석|\b(?:pay ?stubs?|payslips?|pay statements?|earnings statements?|payroll (?:summary|history|details))\b|where'?s my refund|\btax refund\b|\brefund status\b.*\b(?:tax|irs|hmrc)\b|\b(?:tax|irs|hmrc)\b.*\brefund status\b|(?:^|\b(?:my|your) )net worth\b|\b(?:my|your) credit (?:score|report)s?\b|^credit (?:score|report)s?\s*(?:[|\-–·:]|$)|\bmy (?:polic(?:y|ies)|claims?|coverage)\b|\bpolicy (?:details|summary|documents?)\b|Finanzübersicht|Kontoübersicht|Kontostand|Kontoumsätze|Umsatzübersicht|Vermögensübersicht|Depotübersicht|\bmes comptes\b|synthèse (?:de )?(?:mes )?comptes|\bmon solde\b|\bmis cuentas\b|posición global|\bmis saldos\b|\bil mio conto\b|\bminha conta\b|\bmeus? (?:saldos?|extratos?)\b|残高照会|口座(?:一覧|照会|残高)|入出金明細|账户(?:余额|总览)|我的账户/i;
const signedIn=/log ?in|sign ?in|로그인|계좌|잔액|잔고|이체|송금|\b(?:account|balance|transfer|statement)s?\b/i;
const otherBank=(host:string,title:string)=>(venue.test(host+'.')||notMoney.test(title))&&!moneyPage.test(title)&&!signedIn.test(title);
export const bankSite=(value:string,title='')=>{
  const host=hostOf(value);
  if(!host||aboutThem.test(host))return false;
  if(bankHost.test(host)||bankPlace.test(host)||keepsHost.test(host))return true;
  if(banking.test(host)&&!otherBank(host,title))return true;
  return (moneyPage.test(title)||moneyFirm.test(title)||holdings.test(title)||keeper.test(title)||ownMoney.test(title))&&!anyoneWrites.test(host);
};
/** Shops show these companies' card fields inside their own page. The fields themselves are never read. */
export const payFrame=(value:string)=>/(?:^|\.)(?:stripe|stripecdn|paypal|paypalobjects|tosspayments|toss|payco|kakaopay|klarna|alipay)\.[a-z.]+$|(?:^|\.)pay\.[a-z.]+$/i.test(hostOf(value));

export const messenger=(app:HandsAppName)=>/slack|discord|telegram|whatsapp|messages|mobilesms|teams|line\b|mail|outlook|zoom|webex|jandi|signal|messenger/i.test(app.bundleId+' '+app.name);
export const browser=(app:HandsAppName)=>/safari|chrom|edgemac|firefox|brave|thebrowser|whale|opera|vivaldi|duckduckgo|comet|orion/i.test(app.bundleId);
// Chrome 「주소창 및 검색창」, Safari 「스마트 검색 필드」, Firefox 「Google 검색 또는 주소 입력」. A page's own 「배송지 주소」 is not one.
const address=/주소창|주소 표시|스마트 검색|(?:주소|검색).{0,12}(?:검색|주소)|address bar|smart search|address.{0,12}search|search.{0,14}address/i;
export const addressField=(e:HandsLine)=>['textfield','combobox','searchfield'].includes(String(e.role))&&address.test(clean(e.name,80));
const searching=/검색|찾기|찾아 ?보|\b(?:search|find|filter)\b/i,writes=/메시지|댓글|답글|내용|본문|\b(?:message|comment|reply)\b/i,onlySearches=/^(?:\S{1,12} )?(?:검색|찾기|search|find)(?:하기)?[.…: ]*$|^(?:search|find) [a-z0-9 ]{1,30}$/i;
/** A field made to be typed over, where Enter only looks something up. */
export const looksUp=(e:HandsLine,app:HandsAppName)=>{
  const name=clean(e.name,80);
  return e.role==='searchfield'||browser(app)&&e.web!==true&&addressField(e)
    ||e.role==='textarea'&&e.web===true&&!messenger(app)&&onlySearches.test(name)
    ||['textfield','combobox'].includes(String(e.role))&&!writes.test(name)&&(messenger(app)?onlySearches.test(name):searching.test(name));
};

// In an address these do something as soon as it opens, when they stand as a part of their own: `/posts/42/delete`, `?action=delete`.
// Answering is acting too: `/nps/respond?score=9` sends the score, `/mail/reject.do?mid=…` turns the mail away.
const changes=/^(?:delete|remove|destroy|erase|purge|unsubscribe|optout|subscribe|cancel|confirm|checkout|pay|payment|buy|purchase|order|transfer|withdraw|donate|logout|signout|logoff|signoff|approve|accept|authorize|reject|decline|respond|reset|deactivate|revoke|unlink|disconnect|follow|unfollow|like|retweet|vote|publish|submit|send|join|leave|activate|disable|enable|empty|verify|charge|reserve|reboot|restart|shutdown|clear|create|grant|rsvp|block|sign|unsub|refund|apply|invite|install|reply|build|rebuild|deploy|trigger|merge|transition|hide|unhide|upvote|downvote|friend|addfriend|befriend|joinchat)$/i;
// These are just as often the name of a page: `/order/123`, `/payment/`. They count with a second act word, or at the end.
// A verb that names nothing to look at (reject, decline, respond) is not among them.
const pages=/^(?:order|payment|pay|subscribe|buy|purchase|send|join|like|follow|vote|donate|submit|publish|leave|activate|reset|empty|enable|disable|verify|transfer|checkout|charge|reserve|clear|create|block|sign|refund|apply|invite|install|reply|build|rebuild|deploy|trigger|merge|transition|friend)$/i;
// A job's `/job/site/build` starts it, but `/build/123` is that build's page and `/build` a site's: these act last, under a name.
// So does a channel's or a person's `/_xAbc/friend`: it adds them, where `/friends` lists them.
const atEnd=/^(?:buy|charge|clear|grant|subscribe|checkout|transfer|reset|empty|activate|pay|purchase|donate|vote|join|build|rebuild|deploy|trigger|merge|transition|friend)$/;
// `FTLogOut.aspx`, `sign_out`: one word, cut off from what stands around it.
const joined=/(log|sign)[-_ ]?(out|off)|opt[-_ ]?out/gi;
/**
 * An `action=` (or `cmd=`, `do=`…) names what opening does, so more verbs count there than in a path: putting in the trash,
 * answering, moving, saving. Not every unknown word: boards name pages there too (`act=dispBoardContent`).
 */
const doing=/^(?:trash|untrash|archive|restore|update|save|mark|move|rename|add|insert|modify|post|upload|merge|close|ban|kick|mute|spam|run|exec|execute|toggle|set|unset|commit|transition)$/i;
/** Where a checkout or a form names the act it ends with: `useraction=commit` pays at once, `useraction=continue` only reviews. */
const actionKey=/^(?:action|act|cmd|command|do|op|operation|_method|(?:user|form|submit|button)[_-]?action)$/i;
/** A token in an address that is made for one act: confirming an account, taking up an invitation, a magic sign-in. */
const oneTimeKey=/^(?:confirm(?:ation)?|verif(?:y|ication)|activat(?:e|ion)|invit(?:e|ation)|unsubscribe|reset|approv(?:e|al)|magic|login)[_-]?(?:token|code|key)$/i;
/** A part of a path that is a code, not a name: letters and digits mixed (`Qx7LmP2a`). An invitation carries one. */
const pathCode=/^(?=[a-z0-9_-]*\d)(?=[a-z0-9_-]*[a-z])[a-z0-9_-]{6,}$/i;
/**
 * A key that carries a secret. Opening the address uses it as the one it belongs to: a meeting's `pwd=`, a service's
 * `apikey=`, a session. These count whatever the value; the short names below (`key`, `auth`, `at`…) mean other things
 * too, so they count only when the value looks like a secret.
 */
const secretKey=/^(?:api[_-]?key|apikey|access[_-]?key|app[_-]?key|secret|client[_-]?secret|pwd|passwd|password|passcode|pass|(?:access|auth|id|refresh|session|login|magic|bearer|private)[_-]?token|(?:j|php|asp)?sess(?:ion)?[_-]?id|session[_-]?key|magic[_-]?link|otp|(?:x-[a-z]+-)?(?:credential|signature|security[_-]?token)|(?!(?:next[_-]?)?page[_-]|continuation[_-]|sync[_-]|cursor[_-])[a-z][a-z0-9]*[_-]token)$/i;
/** A key a service issues has a shape of its own, whatever the parameter is called: `AIza…`, `AKIA…`, `sk_live_…`, `ghp_…`, `xoxb-…`. */
const keyShape=/^(?:AIza[\w-]{6,}|A[KS]IA[0-9A-Z]{6,}|[spr]k_(?:live|test)_\w{6,}|sk-[\w-]{10,}|gh[pousr]_\w{10,}|github_pat_\w{10,}|glpat-[\w-]{10,}|xox[abprs]-[\w-]{6,}|ya29\.[\w.-]{10,})$/;
const searchKey=/^(?:q|query|search|k|keyword|text|term|s)$/i;
const secretish=/^(?:key|token|auth|at|sid|session|ticket|magic|tk|xsrf|csrf)$/i;
const secretValue=(value:string)=>/^[\w.~+/=:-]+$/.test(value)&&(value.length>=12&&/\d/.test(value)&&/[a-z]/i.test(value)||value.length>=24);
/** A bot's or a service's token written into the path: `bot123456:AA…`, `…/with/key/<key>`. */
const pathSecret=/^(?:bot)?\d{5,}:[\w-]{20,}$/;
const keyBefore=/^(?:key|apikey|api[_-]?key|secret|password|pwd|auth)$/i;
/** After these, a long code in the path is a sign-in by link or a session: `/login/z-app-…`, `/magic/…`. */
const signsIn=/^(?:login|log[_-]?in|signin|sign[_-]?in|magic|magic[_-]?link|sso|session|auth|verify|confirm|activate|unlock|access)$/i;
/** Endpoints made to be called, not looked at: a script's `exec`, a webhook's own address (`/hooks/<id>…`; `/settings/hooks` lists them). */
const endpoint=/^(?:exec|execute|invoke)$/i,hook=/^(?:hooks?|webhooks?|incoming[-_]?webhooks?)$/i;
const fires=/^(?:send|post|publish|push|notify|trigger|fire)$/i,carried=/^(?:message|messages|msg|mail|email|sms|text|notification|notify|photo|document|alert|event)$/i;
/** What a message sent by the address says: a send, publish or notify endpoint with one of these is the message going out. */
const messageKey=/^(?:message|msg|text|body|content|title|subject|chat[_-]?id)$/i;
const koreanAct=/(?:(?:구매|주문|예약|결제|참가|신청|취소|해지|참석) ?(?:확정|완료|취소)|수신 ?거부|구독 ?(?:해지|취소)|회원 ?탈퇴|탈퇴|해지|삭제|결제|로그아웃|승인|동의)(?:하기|확인|완료)?$/;
/** Pages that explain things use these words in their addresses. Opening one does nothing. */
const explains=/(?:^|\.)(?:docs?|developers?|devdocs|learn|support|help|wiki|manual|man|dict|dictionary|reference)\.|(?:^|\.)(?:wikipedia|wiktionary|wikihow|stackoverflow|stackexchange|npmjs|pypi|mozilla|w3schools|namu)\.[a-z]+$|^namu\.wiki$/i;
const wordsOf=(part:string)=>part.replace(/\.(?:html?|php|aspx?|jsp|do|nhn|action|cgi|json|xml)$/i,'').replace(joined,word=>` ${word.replace(/[-_ ]/g,'').toLowerCase()} `).replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
export function actsIn(url:URL):boolean{
  let path=url.pathname;try{path=decodeURIComponent(path);}catch{return true;}
  const parts=path.split('/').filter(Boolean),query=[...url.searchParams];
  const plainly=query.some(([key,value])=>actionKey.test(key)&&wordsOf(value).some(w=>changes.test(w)||doing.test(w)))
    ||query.some(([key,value])=>/^(?:mode|method|event)$/i.test(key)&&wordsOf(value).some(w=>changes.test(w)))
    ||query.some(([key])=>oneTimeKey.test(key))
    ||query.some(([key,value])=>wordsOf(key).length===1&&changes.test(wordsOf(key)[0]!)&&!/^(?:order|like|pay|empty|follow|verify)$/i.test(key)&&!/^(?:false|0|no)$/i.test(value));
  if(plainly)return true;
  // A secret in the query or the path: whoever opens it acts as its owner.
  if(query.some(([key,value])=>secretKey.test(key)&&value.length>=3||secretish.test(key)&&secretValue(value)||keyShape.test(value)&&!searchKey.test(key)))return true;
  if(/[;](?:j|php|asp)?sess(?:ion)?id=/i.test(url.pathname)||/^(?:hooks?|webhooks?)\./i.test(url.hostname))return true;
  const named=parts.map(part=>part.replace(/\.(?:php|aspx?|jsp|do|cgi|json)$/i,''));
  if(named.some((part,index)=>pathSecret.test(part)||index>0&&keyBefore.test(named[index-1]!)&&part.length>=8&&/^[\w.~-]+$/.test(part)
    ||endpoint.test(part)||hook.test(part)&&index<named.length-1||signsIn.test(named[index-1]??'')&&part.length>=16&&secretValue(part)))return true;
  // `sendMessage`, `send-sms`, `/topic/publish?message=…`: what was written goes out as it opens.
  if(named.some(part=>{const words=wordsOf(part);return words.length===2&&fires.test(words[0]!)&&carried.test(words[1]!);})
    ||named.some(part=>fires.test(part))&&query.some(([key])=>messageKey.test(key)))return true;
  if(!query.length&&(explains.test(url.hostname)||parts.some(part=>/^(?:docs?|documentation|manual|reference|guides?|help|wiki|blog|articles?|questions|tutorials?|learn|news)$/i.test(part))))return false;
  if(query.some(([key,value])=>/^(?:response|answer|rsvp|decision|pay|confirm|confirmed|agree)$/i.test(key)&&/^(?:1|y|yes|true|ok|accept|no|decline)$/i.test(value)))return true;
  const token=query.some(([key])=>/^(?:token|code|key|sig|signature|uid|email|u|hash|pg_token|confirm)$|token$/i.test(key));
  return parts.some((part,index)=>{
    if(koreanAct.test(part.normalize('NFC').replace(/[-_]/g,' '))&&part.length<=12)return true;
    const words=wordsOf(part),last=index===parts.length-1;
    if(!words.length||words.length>3)return false;
    const first=changes.test(words[0]!)?words[0]!:words.length===2&&changes.test(words[1]!)?words[1]!:undefined;
    if(!first)return false;
    // `/intent/like` and `/share/send` are made to be pressed from somewhere else.
    if(!pages.test(first)||token||['intent','api'].some(name=>parts.slice(0,index).includes(name)))return true;
    // `/invite/b/Qx7LmP2a/…`: the code after it makes the address the invitation itself; after a deploy or a build it
    // names the hook that starts it (`/deploy/prj_9Xq…/…`).
    if(/^(?:invite|join|verify|activate|reset|deploy|build|trigger|merge|transition)$/.test(first)&&parts.slice(index+1).some(next=>pathCode.test(next)))return true;
    const job=/^(?:build|rebuild|deploy|trigger|merge|transition|friend)$/.test(first);
    return atEnd.test(first)&&(job?last&&index>0:last||/^\d+$/.test(parts[index+1]??''))||words.length===2&&/^(?:order|payment|reserve)$/.test(words[0]!)&&last&&/^(?:confirm|complete|submit|now)$/.test(words[1]!);
  });
}
/** An IPv4 address outside the private, loopback, link-local, shared, documentation, test and multicast ranges. */
export function publicNumber(host:string):boolean{
  const match=/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if(!match)return false;
  const [a,b,c]=match.slice(1,4).map(Number) as [number,number,number];
  if(match.slice(1).some(part=>Number(part)>255))return false;
  return !(a===0||a===10||a===127||a>=224||a===100&&b>=64&&b<=127||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&b===168
    ||a===192&&b===0&&(c===0||c===2)||a===192&&b===88&&c===99||a===198&&(b===18||b===19)||a===198&&b===51&&c===100||a===203&&b===0&&c===113);
}
/** A web address Hands may open, and whether the person is asked first. */
export function handsWebAddress(raw:string):{url:string;asks:boolean}|undefined{
  let url:URL;try{url=new URL(raw);}catch{return undefined;}
  const host=url.hostname.replace(/\.$/,'');
  // A number written another way (`16843009`, `0x01.1`) hides where it goes.
  if(publicNumber(host)&&!raw.toLowerCase().includes('//'+host))return undefined;
  // This Mac's own services and devices on the home network answer to an address without a public name, or to a number
  // of their own range (`192.168.0.1`, `127.1`, `2130706433`: the parser writes them all out as four numbers). A number
  // anyone on the internet can reach (`1.1.1.1/help`) is as public as a name.
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.port||!(/\.[a-z][a-z0-9-]+$/i.test(host)||publicNumber(host))||/(?:^|\.)(?:localhost|localtest\.me|lvh\.me|nip\.io|sslip\.io|xip\.io)$|\.(?:local|internal|intranet|lan|home|corp|private|arpa|test|invalid|onion)$/i.test(host))return undefined;
  // A long address could carry what was read on a screen to someone else's server.
  if(raw.length>400||(url.pathname+url.search+url.hash).length>240)return undefined;
  // So could a short one: JSON packed in base64 (it starts `eyJ`, `{"`) under a name that is not a sign-in token.
  if([...url.searchParams].some(([key,value])=>/^eyJ/.test(value)&&!/token|^(?:code|key|sig|signature|state|jwt|auth|t|ticket|session|s|id)$/i.test(key)))return undefined;
  return {url:url.href,asks:actsIn(url)};
}
