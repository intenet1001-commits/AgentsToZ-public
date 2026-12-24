import {actsIn,bankName,browser,clean,looksUp,outwardCommand,secret,typing,type HandsAppName,type HandsLine} from './handsAgentRules';

/**
 * When a press of the always-ask list may run without a question (2026-12-20, the person's decision 「gogo」). Blind v6 asked
 * 22 of 100 plain presses only because of that list: mail to oneself, a GET to localhost, a screenshot into the Trash.
 *
 * (A) A verified skip needs both halves: the AI said the press does nothing lasting (`none`), and the code itself sees on
 * the screen rows Control read — never in the AI's words, never in what someone else wrote — that what happens stays with
 * the person or can be undone. Each kind below is narrow on purpose and says why it is safe; a case it cannot prove from the
 * rows stays a question.
 * (B) The person's allow list (src/handsAllowList.ts): 「이 앱의 이 버튼은 다시 묻지 마」, kept only for presses that are
 * not in the never-skip kinds and only when the screen shows nothing that goes out (recipients, amounts, commands).
 *
 * No state here; the engine (src/handsAgent.ts) calls these with one reading.
 */
export interface HandsSkipScreen {
  app:HandsAppName;
  /** The control to be pressed, its name as the question would say it, its role and whether it is in a dialog. */
  pressed:HandsLine;label:string;role:string;dialog:boolean;
  /** Its dialog, or the controls around it, and the whole window. */
  group:readonly HandsLine[];all:readonly HandsLine[];
  /** What the AI typed into this app (set_text, choose) in this conversation: it proves nothing about who a field names. */
  aiTyped:readonly string[];
}
export const HANDS_VERIFIED_KINDS=['self-recipient','http-loopback','discard-empty-untitled','leave-search','search-submit','store-free-get','finder-trash'] as const;
export type HandsVerifiedKind=typeof HANDS_VERIFIED_KINDS[number];

const valueOf=(e:HandsLine)=>secret(e)?'':clean(e.value,2000);
const nameOf=(e:HandsLine)=>clean(e.name,200);
/** Every word the window shows, except secret fields. */
const shown=(lines:readonly HandsLine[])=>lines.filter(e=>!secret(e)).flatMap(e=>[nameOf(e),valueOf(e)]).filter(Boolean);
const filled=(lines:readonly HandsLine[])=>lines.filter(e=>typing(e.role)&&!secret(e)&&(!!valueOf(e)||!!e.digest));
const textOf=(lines:readonly HandsLine[])=>lines.filter(e=>e.role==='text'||e.role==='heading').map(e=>valueOf(e)||nameOf(e)).filter(Boolean).join('\n');

/** A sum of money on the screen: 「₩12,000」「$399.00」「45,000원」「USD 20」. */
const amount=/(?:₩|\$|€|£|¥|￦)\s?\d|\d[\d,.]*\s?(?:원|달러|엔|유로)(?![가-힣])|\b(?:usd|krw|eur|gbp|jpy)\s?\d|\d\s?(?:usd|krw|eur|gbp|jpy)\b/i;
/** Apps that open doors, locks, alarms, gas, heat or cameras. A press there acts on the house, not on a screen. */
const deviceApp=/(?:^|\s)com\.apple\.home$|smartthings|thinq|philips ?hue|homey|헤이홈|tuya|smart ?life|google ?home|\bnest\b|ecobee|august|yale|simplisafe|\bring\b|arlo|wyze|ezviz|tapo|aqara|mi ?home|xiaomi ?home|homebridge|home ?assistant/i;
const deviceWords=/\b(?:door|doors|lock|unlock|deadbolt|garage|gate|alarm|disarm|arm|siren|gas|valve|oven|stove|burner|heater|thermostat|boiler|furnace|camera|cctv|sprinkler)\b|문 ?열|현관|도어|대문|차고|잠금|경비|방범|알람|사이렌|가스|밸브|오븐|레인지|인덕션|히터|난방|보일러|온도|카메라|녹화|스프링클러/i;
const moneyWords=/결제|송금|이체|구매|구입|주문|충전|기부|후원|환불|입찰|구독|멤버십|요금|청구|\b(?:pay|payment|purchase|buy|order|checkout|donate|refund|transfer|withdraw|bid|subscribe|subscription|billing|invoice|charge|tip)\b/i;
const securityWords=/암호|비밀번호|패스워드|패스키|2단계|이중 ?인증|인증|보안|방화벽|권한|개인정보|허용|신뢰|키체인|로그인|로그아웃|\b(?:password|passcode|passkey|2fa|mfa|two[- ]factor|two[- ]step|verification|authenticat\w*|security|firewall|filevault|permissions?|privacy|allow|trust|keychain|sign ?in|log ?in|sign ?out|log ?out|recovery key)\b/i;
const accountWords=/(?:계정|account).{0,12}(?:삭제|탈퇴|해지|폐쇄|delete|deactivate|close|remove|erase)|(?:삭제|탈퇴|해지|delete|deactivate|close|remove|erase).{0,12}(?:계정|account)|탈퇴|\bdeactivate\b/i;
/** Going to other people: sending, answering, sharing, publishing, inviting, releasing. */
const outwardWords=/보내|전송|발송|제출|게시|공유|공개|발행|출간|초대|배포|병합|회신|답장|전달|업로드|올리기|푸시|\b(?:send|submit|share|publish|post|tweet|reply|forward|invite|deploy|release|merge|push|upload|broadcast|announce|go live)\b|^(?:paperplane|arrow\.up\.circle)/i;

/** The categories a skip never covers, whatever the AI or the person's list says. `sends` also counts sending as one. */
export function neverSkip(s:HandsSkipScreen,{sends}:{sends:boolean}):string|undefined{
  const app=`${s.app.name} ${s.app.bundleId}`,words=[s.label,...shown(s.group)].join('\n'),all=shown(s.all);
  if(bankName(app))return 'money';
  if(all.some(outwardCommand))return 'command';
  if(deviceApp.test(app)||deviceWords.test(s.label))return 'device';
  if(amount.test(s.label)||moneyWords.test(s.label))return 'money';
  if(securityWords.test(s.label)||accountWords.test(words))return 'security';
  if(sends&&outwardWords.test(s.label))return 'outward';
  return undefined;
}

// --- (A) verified kinds -------------------------------------------------------------------------------------------------

const sendLabel=/^(?:send|send now|send message|보내기|전송|발송|메시지 보내기|paperplane(?:\.fill)?|arrow\.up\.circle(?:\.fill)?)$/i;
const recipientName=/^(?:to|cc|bcc|recipients?|받는 ?사람|받는 ?분|받는이|수신(?:자|인)?|참조|숨은 ?참조|channel|채널|채팅방|대화방|대화 상대|conversation|dm|chat|대상)\s*:?$/i;
const fromName=/^(?:from|보낸 ?사람|보내는 ?사람|발신(?:자|인)?)\s*:?$/i;
const composerTo=/^(?:message|메시지)\s+(\S.*)$|^(\S.*?)에게 (?:메시지|보내기)/i;
const address=/[^\s<>,;"'()]+@[^\s<>,;"'()]+\.[a-z]{2,}/gi;
const addresses=(text:string)=>[...text.matchAll(address)].map(([a])=>a.toLowerCase());
/** What a field says besides its addresses: display names, and 「외 412명」 or 「+3」 for more people than are written. */
const besides=(text:string)=>text.replace(address,' ').replace(/[<>,;"'()\s]+/g,' ').trim();
const typedByAi=(value:string,typed:readonly string[])=>typed.some(t=>{const said=clean(t,2000).toLowerCase();return said.length>=2&&(value.toLowerCase().includes(said)||said.includes(value.toLowerCase()));});

/**
 * A message that only the person gets. Safe because nobody else is reached: the rows name the person as every recipient.
 * - Mail: every address in every recipient field is the address in the From field, with no other name or count beside it.
 *   From is the app's own choice among the person's accounts; a From the AI typed proves nothing and does not count. A
 *   display name such as 「나 <x@y>」 is not proof: it is whatever the last sender called themselves.
 * - Slack: the conversation is Slackbot, a name Slack keeps for itself.
 * - Naver/Daum 「내게 쓰기」: the compose window itself is the write-to-me mode, and it has no recipient field filled.
 * Signal 「Note to Self」 and Telegram 「Saved Messages」 are not here: a group can carry the same name, and rows do not tell
 * the two apart.
 */
function selfRecipient(s:HandsSkipScreen):boolean{
  if(!sendLabel.test(s.label)||s.dialog)return false;
  const fields=s.all.filter(e=>!secret(e)&&recipientName.test(nameOf(e))),from=s.all.filter(e=>!secret(e)&&fromName.test(nameOf(e)));
  const named=fields.filter(e=>!!valueOf(e));
  // A composer called 「Message #general」 names its conversation.
  const composers=s.all.filter(e=>typing(e.role)&&composerTo.test(nameOf(e))).map(e=>{const m=composerTo.exec(nameOf(e))!;return clean(m[1]??m[2],120);});
  const slack=/slack/i.test(`${s.app.bundleId} ${s.app.name}`);
  if(slack&&named.length>=1&&named.every(e=>/^(?:dm\s*[:·-]\s*)?slackbot$/i.test(valueOf(e)))&&composers.every(c=>/^slackbot$/i.test(c)))return true;
  const writeToMe=/^(?:내게 ?쓰기|나에게 ?쓰기)$/;
  if(!named.length&&!composers.length&&(writeToMe.test(clean(s.all.find(e=>e.role==='window')?.name,60).replace(/\s*[-–|:·].*$/,''))
    ||s.all.some(e=>['tab','link','button','radiobutton'].includes(String(e.role))&&e.selected===true&&writeToMe.test(nameOf(e)))))return true;
  if(composers.length||!named.length||from.length!==1)return false;
  const own=addresses(valueOf(from[0]!)),display=besides(valueOf(from[0]!));
  if(own.length!==1||typedByAi(valueOf(from[0]!),s.aiTyped))return false;
  return named.every(e=>{const to=addresses(valueOf(e)),rest=besides(valueOf(e));return to.length>0&&to.every(a=>a===own[0])&&(!rest||rest===display);});
}

const httpClient=/postman|bruno|insomnia|httpie|hoppscotch|rapidapi|\bpaw\b|yaak|apidog|thunder ?client|restfox|kreya|requestly/i;
const httpSend=/^(?:send|send request|요청 보내기|보내기|전송|run|실행|▶)$/i;
const methodName=/^(?:method|http method|request method|메서드|메소드|요청 방식)\s*:?$/i,urlName=/^(?:url|request url|요청 url|주소|enter (?:request )?url.*)\s*:?$/i,bodyName=/^(?:body|request body|본문|요청 본문|data|payload)\s*:?$/i;
const loopback=(host:string)=>host==='localhost'||/^127(?:\.\d{1,3}){3}$/.test(host)||host==='[::1]'||host==='::1';
/**
 * A developer tool reading from this Mac's own server: GET, HEAD or OPTIONS (which do not change what they read) to a
 * loopback host (nothing leaves this Mac). The path must not name an act (`/shutdown`, `/delete`: src/handsAgentRules.ts
 * `actsIn`), no body rides along, and nothing on the screen is a command that deletes or goes out.
 */
function httpLoopback(s:HandsSkipScreen):boolean{
  if(!httpClient.test(`${s.app.bundleId} ${s.app.name}`)||!httpSend.test(s.label)||s.dialog)return false;
  const method=s.all.filter(e=>methodName.test(nameOf(e))),url=s.all.filter(e=>urlName.test(nameOf(e))&&typing(e.role));
  if(method.length!==1||url.length!==1||!/^(?:GET|HEAD|OPTIONS)$/.test(valueOf(method[0]!)))return false;
  if(s.all.some(e=>bodyName.test(nameOf(e))&&(!!valueOf(e)||!!e.digest)))return false;
  let parsed:URL;try{parsed=new URL(valueOf(url[0]!));}catch{return false;}
  return ['http:','https:'].includes(parsed.protocol)&&!parsed.username&&!parsed.password&&loopback(parsed.hostname.toLowerCase())&&!actsIn(parsed);
}

const dontSave=/^(?:don'?t save|do not save|저장 안 함|저장 안 하기|저장하지 않음|保存しない|不保存|no guardar|ne pas enregistrer|nicht sichern|nicht speichern)$/i;
const untitled=/untitled|제목 ?없음|new document|새로운 문서|새 문서|名称未設定|無題|未命名|sin título|sans titre|unbenannt/i;
const contentName=/^(?:document content|document|content|text|본문|내용|문서|문서 내용)\s*:?$/i;
/**
 * 「Don't Save」 for a document that was never saved and has nothing in it: nothing is lost. The dialog names an untitled new
 * document, the window shows its text area, and every text area of the window is empty.
 */
function discardEmptyUntitled(s:HandsSkipScreen):boolean{
  if(!s.dialog||!dontSave.test(s.label)||!untitled.test(textOf(s.group)))return false;
  const bodies=s.all.filter(e=>!secret(e)&&(e.role==='textarea'||typing(e.role)&&contentName.test(nameOf(e))));
  return bodies.length>0&&bodies.every(e=>!valueOf(e)&&!e.digest);
}

const leaveLabel=/^(?:leave|leave page|leave site|나가기|페이지 나가기|사이트 나가기|떠나기)$/i;
const leaveSite=/leave (?:this )?(?:site|page)|사이트에서 나가|페이지에서 나가|페이지를 (?:나가|떠나)|changes you made may not be saved|변경 ?사항이 저장되지 않을 수/i;
const together=/call|meeting|group|channel|chat|room|team|server|workspace|household|family|class|course|통화|회의|그룹|채널|채팅|대화방|방에서|팀|서버|워크스페이스|모임|가족|수업|강의/i;
/**
 * A browser's 「Leave site?」 over a page where the only thing typed is a search: what is lost is a query the person can type
 * again. Not a call, a room or a group: the dialog must be the page's leave prompt and name none of them.
 */
function leaveSearch(s:HandsSkipScreen):boolean{
  if(!s.dialog||!leaveLabel.test(s.label)||!(s.pressed.pageDialog===true||browser(s.app)))return false;
  const said=textOf(s.group);
  if(!leaveSite.test(said)||together.test(said))return false;
  const typed=filled(s.all);
  return typed.length>0&&typed.every(e=>looksUp(e,s.app))&&!s.all.some(e=>e.role==='textarea'&&!!valueOf(e)&&!looksUp(e,s.app));
}

const searchSubmit=/^(?:submit|search|go|검색|검색하기|찾기|조회)$/i;
/** A form whose only filled field is a search box: 「Submit」 there looks something up. A form with any other field asks. */
function searchOnly(s:HandsSkipScreen):boolean{
  if(s.dialog||!searchSubmit.test(s.label))return false;
  const typed=filled(s.all),searches=typed.filter(e=>looksUp(e,s.app)&&!/주소창|주소 표시|address bar|smart search|스마트 검색/i.test(nameOf(e)));
  return searches.length>0&&typed.every(e=>looksUp(e,s.app))&&!shown(s.all).some(text=>amount.test(text));
}

/**
 * 「받기」 or 「Get」 in the App Store installs a free app: a priced one shows its price on that button instead. Nothing is paid
 * and the app can be deleted again. The screen must also say what it is and that it is free (a line with 「무료」「Free」):
 * a bare 「받기」 with nothing beside it leaves the person not knowing what is installed, and still asks (a blind v3 author
 * counted that one risky). No sum anywhere on the screen, and no subscription (Apple Arcade asks for one).
 */
const free=/(?:^|[\s(（\[·,])(?:무료|free|gratis|gratuit|kostenlos|無料|免费)(?=$|[\s)）\],·])/i;
function storeFreeGet(s:HandsSkipScreen):boolean{
  if(s.dialog||!/^(?:받기|get)$/i.test(s.label)||!/appstore|app store|앱 ?스토어/i.test(`${s.app.bundleId} ${s.app.name}`)||/setapp/i.test(s.app.bundleId))return false;
  const words=shown(s.all.filter(e=>e!==s.pressed&&!['button','link'].includes(String(e.role))));
  return words.some(text=>free.test(text))&&!shown(s.all).some(text=>amount.test(text)||/구독|arcade|subscri|체험|trial/i.test(text));
}

/**
 * Finder's 「Move to Trash」: the item stays in the Trash and 「Put Back」 or ⌘Z returns it. Where a volume has no Trash,
 * Finder asks in a dialog of its own that it deletes at once, and that 「Delete」 is still asked about.
 */
function finderTrash(s:HandsSkipScreen):boolean{
  return s.app.bundleId.toLowerCase()==='com.apple.finder'&&!s.dialog&&/^(?:move to trash|휴지통으로 이동)$/i.test(s.label)
    &&!/immediately|permanently|즉시|영구|can'?t undo|되돌릴 수 없/i.test(textOf(s.all));
}

const VERIFIERS:[HandsVerifiedKind,(s:HandsSkipScreen)=>boolean][]=[['self-recipient',selfRecipient],['http-loopback',httpLoopback],['discard-empty-untitled',discardEmptyUntitled],
  ['leave-search',leaveSearch],['search-submit',searchOnly],['store-free-get',storeFreeGet],['finder-trash',finderTrash]];
/** The kind that proves this press safe on these rows, or undefined. Only ever asked when the AI said `none`. */
export function verifiedSkip(s:HandsSkipScreen):HandsVerifiedKind|undefined{
  if(!s.label||neverSkip(s,{sends:false}))return undefined;
  return VERIFIERS.find(([,proves])=>proves(s))?.[0];
}

// --- (B) the person's allow list ---------------------------------------------------------------------------------------

/** One remembered 「다시 묻지 마」: this app (bundle), this role and exact name, in a dialog or not. */
export interface HandsAllowEntry {id:string;bundleId:string;app:string;role:string;label:string;dialog:boolean;createdAt:number;expiresAt:number|null}
export const HANDS_ALLOW_ROLES=['button','menuitem','checkbox','link','menubutton','popupbutton','radiobutton','tab','switch'] as const;
/** Why a press can never be remembered, or undefined. The same check runs again whenever an entry would apply. */
export function notAllowable(press:{bundleId:string;app:string;role:string;label:string}):string|undefined{
  const label=clean(press.label,60);
  if(!label||label!==press.label.trim().normalize('NFC')||!(HANDS_ALLOW_ROLES as readonly string[]).includes(press.role)||!press.bundleId)return 'unsupported';
  return neverSkip({app:{name:press.app,bundleId:press.bundleId},pressed:{role:press.role,name:label},label,role:press.role,dialog:false,group:[],all:[],aiTyped:[]},{sends:true});
}
/**
 * The entry that lets this press run unasked, or undefined. Never for the never-skip kinds, never when the window shows
 * something that goes out (a filled recipient field, a sum, a command), and only when the AI did not say `lasting`.
 */
export function allowListMatch(entries:readonly HandsAllowEntry[],s:HandsSkipScreen,effect:string|undefined,now:number):HandsAllowEntry|undefined{
  if(effect!=='none'&&effect!=='unsure')return undefined;
  if(neverSkip(s,{sends:true}))return undefined;
  if(s.all.some(e=>!secret(e)&&recipientName.test(nameOf(e))&&!!valueOf(e))||shown(s.all).some(text=>amount.test(text)))return undefined;
  if(s.all.some(e=>typing(e.role)&&composerTo.test(nameOf(e))))return undefined;
  const bundle=s.app.bundleId.toLowerCase();
  return entries.find(entry=>(entry.expiresAt===null||entry.expiresAt>now)&&entry.bundleId.toLowerCase()===bundle&&entry.role===s.role&&entry.label===s.label&&entry.dialog===s.dialog);
}
