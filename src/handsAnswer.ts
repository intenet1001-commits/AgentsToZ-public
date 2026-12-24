/**
 * What the person's next words do to a question Hands asked, when that is plain. A yes here is nothing but a yes: every
 * part of the sentence agrees, and a verb in it is the one that was asked about. 「지워줘」 is no yes to 「보낼까요?」.
 * `undefined` is for the AI in the call to read (`mayMeanYes`); without it nothing runs.
 */
const endings='(?:요|용|줘요?|줘용|죠|주세요|주세용|주셔요|주십시오|주시죠|주라|주렴|주시면(?:돼요?|됩니다)|주면(?:돼요?|됩니다)|세요|세용|셔요|십시오|시죠|시지요|시면(?:돼요?|됩니다)|면(?:돼요?|됩니다|되지요?|되죠)|'+
  '버려요?|버리자|버리세요|버려주세요|뿌라|삐라|뿌러라?|뿌자|불어요?|불라|도(?:돼요?|됩니다|되지요?|되죠|된다|된대|좋아요?|좋습니다|괜찮아요?|괜찮습니다|상관없어요?)|셔도(?:돼요?|됩니다|좋아요?|좋습니다|괜찮아요?|괜찮습니다)|도록(?:해요?|하세요|하자|해주세요)|'+
  '라|라고요?|라고했잖아요?|라니까요?|라이까|이소|이시소|라카이|부러요?|부러라|랑께|라구요?|자|자고요?|자니까요?|봐요?|봐줘요?|보세요|보자|놔요?|놓으세요|야지요?|야죠|지요?|지뭐|죠뭐|ㅂ시다|시다|쇼|'+
  // Dialect imperatives: 경상 보내소·하이소·보내야제, 전라 보내지라·해부러·허쇼, 충청 보내유·해유·하쥬·하슈, 제주 (ㅂ서 → 세요 before this), 강원 하드래요.
  // A bare 소 or 제 would read 해소·해제 (another act) as 해: only 소 after a stem other than 해, and 제 only in 야제.
  '(?<!해)소|으소|시소|시이소|래이|라이|야제|야재|지라|야지라|당께|브러|브러라|유|셔유|세유|시유|버려유|줘유|주세유|쥬|슈|주슈|드래요|래요|쿠다|'+
  // 「보내 드려」「보내드려야지라」: done for someone older is the same act.
  '드려(?:요|라|유|야지|야지요|야지라|야제|야죠)?|드리세요|드리소|드리쇼|드리이소|드립시다)?';
/** [what the question says, the verbs that mean the same]. */
const verbs:[RegExp,string][]=[
  [/보내|보낼|전송|발송|회신|답장/,'보내|보네|전송하|전송해|전송|발송하|발송해|쏴|부쳐|날려|띄워'],
  [/지우|지울|삭제|비우|비울|제거|버리|버릴|없애|휴지통|초기화/,'지우|지워|지아|삭제하|삭제해|삭제|비우|비워|제거하|제거해|없애|버려|버리|삐리|삐려|내삐리|내삐려|갖다버려|내다버려|날려|치워|빼'],
  [/매도|팔까|팔기|판매|매각|처분/,'팔아|팔어|매도하|매도해|매각하|매각해|처분하|처분해'],[/실행|돌릴/,'돌려|돌리|실행하|실행해'],
  [/올리|올릴|게시|등록|발행|공유|업로드|공개|제출/,'올리|올려|게시하|게시해|등록하|등록해|공유하|공유해|발행하|발행해|제출하|제출해|내|내줘|돌려'],
  [/결제|구매|구입|주문|지불|사기|살까/,'결제하|결제해|결제|구매하|구매해|구입하|구입해|주문하|주문해|지불하|지불해|사|시켜|시키|넣어|질러'],
  [/열기|열까|열어/,'열|열어'],[/닫/,'닫|닫아|닫으'],[/바꾸|바꿀|변경|교체|대치/,'바꾸|바꿔|변경하|변경해|교체하|교체해'],[/덮어|저장/,'덮어쓰|덮어써|덮어|저장하|저장해|저장'],
  [/나가|나갈|떠나/,'나가'],[/끄기|끌까|종료|재시동|재시작|재부팅/,'끄|꺼|껐다켜|껐다키|종료하|종료해|재시동하|재시동해|재부팅하|재부팅해|다시켜|다시시작해'],[/설치(?! ?(?:제거|삭제|취소))|업데이트/,'깔|깔아|설치하|설치해|업데이트하|업데이트해|올려'],[/예약|예매/,'잡|잡아|예약하|예약해|예매하|예매해'],[/차단|막/,'막|막아|차단하|차단해'],[/끊/,'끊|끊어'],[/병합|합치|합칠/,'합치|합쳐|병합하|병합해'],[/연결(?!을? ?끊)|연동/,'이어|연결하|연결해|붙여'],[/서명/,'서명하|서명해|사인해|싸인해'],[/초대/,'초대하|초대해|불러'],[/허용|허락|권한/,'허용하|허용해|허용이|풀어'],[/승인|수락|결재/,'승인하|승인해|수락하|수락해|받아|통과시켜'],[/켜/,'켜'],[/전화|통화|걸기|걸까/,'걸|걸어|전화하|전화해|연결하|연결해'],[/잘라|자르/,'자르|잘라'],[/쓸까|쓰기/,'쓰|써'],[/빼/,'빼'],
];
const strong='ㅇ+ㅋ?|ㅇㅋ|응+|웅|엉|어+|네+|네네|넵|넹|넴|예+|옙|예스|그래(?:요|라|그래|유|드래요)?|그려유?|그류|그라제|그랑께|그러쥬|그러죠|경헙서|기우다|좋수다|그라이소|그러이소|그럽시더|그러십시오|그러셔요|그러셔도(?:돼요?|됩니다|좋아요?|좋습니다)|그래도(?:돼요?|됩니다|좋아요?|좋습니다)|그리하세요|그리해요?|그랴|기여|그럼요?|그럽시다|그러자고?|그러세요|그러시죠|그러지뭐|맞아요?|맞습니다|맞어|맞지|좋아요?|좋습니다|좋지요?|좋죠|당연하지요?|당연하죠|당연히|당연|'+
  '물론이?(?:지요?|죠|야|입니다|에요|요)?|오케이|오케|오키|콜|고고+|ㄱㄱ|됩니다|되지요?|되죠|돼요?|부탁해요?|부탁드려요|부탁드립니다|부탁합니다|부탁|승인(?:할게요?|합니다|해요?|해줘요?|해주세요)?|허락(?:할게요?|합니다|해요?)|'+
  '허용(?:할게요?|합니다|해요?|해주세요)|동의(?:합니다|해요?)|확인|확실합니다|확실해요?|진행|실행|okay|ok|yes|yep|yeah|yup|sure|고';
// Said along with a yes, and never one alone: 「괜찮아요」 can also decline.
const weak='음+|아+|잉|그|어여|언능|후딱|퍼뜩|고마|뭐하노|싹|깨끗이|깔끔하게|몽땅|당연히|무조건|오|와|자|뭐|좀|빨리|얼른|어서|바로|지금|당장|즉시|이제|이만|그냥|그거|그걸|그것|이거|이걸|이것|이대로|그대로|이렇게|저거|꼭|한번|한번에|전부|모두|다|버튼|제발|플리즈|please|now|안심하고|편하게|진짜로?|정말로?|'+
  '괜찮아요?|괜찮습니다|괜찮으니까?|괜찮으니|문제없어요?|문제없습니다|문제없으니까?|상관없어요?|상관없습니다|상관없으니까?|알겠어요?|알겠습니다|알았어요?|확인했어요?|확인했습니다|확인했으니까?|봤어요?|봤으니까?|다봤어요?|맞으니까?|을|를|이|도';
const doing=`(?:그렇게|바로|계속)?(?:허쇼|허셔|허세요|허라|허소|허유|허쿠다|하|해|누르|눌러|눌르|클릭하|클릭해|진행하|진행해|실행하|실행해|처리하|처리해|계속하|계속해|추진해)${endings}`;
/** 「leave the meeting」 to 「회의」에서 나갈까요: the thing itself may be named. */
const things:[RegExp,RegExp][]=[[/회의|meeting/i,/^meeting$/],[/메시지|message/i,/^message$/],[/메일|mail/i,/^(?:e?mail)$/],[/파일|file/i,/^files?$/],[/전화|통화|call/i,/^call$/],[/휴지통|trash/i,/^trash$/],[/사진|photo/i,/^photos?$/],[/Mac|맥|computer/i,/^(?:mac|computer)$/]];
const english=/^(?:yes|yeah|yep|yup|ya|yea|sure|okay|ok|k|alright|all right|absolutely|definitely|certainly|totally|100%|100 percent|a hundred percent|for sure|you bet|hell yes|hell yeah|heck yes|heck yeah|uh-huh|uh huh|mm-hmm|mm hmm|mhm|of course|correct|confirm|confirmed|approve|approved|go ahead|go for it|go on|go|do it|do that|do so|do|proceed|continue|sounds good|sounds great|looks good|by all means|be my guest|fine|affirmative|you can|you may|let'?s do it|let'?s go|press|click|hit|tap)$/;
const englishWeak=/^(?:it|that|this|them|now|please|just|the|button|thanks|thank you|thank|you|i|agree|and|with|one|right|great|good|perfect|then|my|message|all|away|well|oh|uh|um|ahead|for|so|is|that's|it's|be|god|gosh|ugh|jeez|geez|man|really)$/;
const englishVerbs:[RegExp,string][]=[[/보내|보낼|전송|발송|send|submit/i,'send|submit'],[/지우|지울|삭제|비우|비울|제거|버리|delete|remove|erase|clear|empty/i,'delete|remove|erase|clear|empty'],[/결제|구매|구입|주문|buy|pay|order|purchase/i,'buy|pay|order|purchase'],
  [/올리|올릴|게시|공유|발행|post|share|publish/i,'post|share|publish'],[/uninstall|설치 ?(?:제거|삭제)/i,'uninstall'],[/설치(?! ?(?:제거|삭제|취소))|(?<!un)install/i,'install'],[/업데이트|update/i,'update'],[/로그아웃|log ?out|sign ?out/i,'log|out|sign'],[/저장|덮어|바꿔|바꿀|save|overwrite|replace/i,'save|overwrite|replace'],[/열까|열기|open/i,'open'],[/나가|나갈|leave/i,'leave|exit'],[/허용|allow/i,'allow'],[/재시동|재시작|restart|reboot/i,'restart|reboot'],[/예약|예매|book|reserve/i,'book|reserve'],[/unsubscribe|구독 ?(?:해지|취소)|수신 ?거부/i,'unsubscribe'],[/구독(?! ?(?:해지|취소))|(?<!un)subscribe/i,'subscribe'],[/서명|sign/i,'sign'],[/차단 ?해제|unblock/i,'unblock'],[/차단(?! ?해제)|(?<!un)block/i,'block'],[/연결|connect/i,'connect'],[/승인|수락|accept|approve/i,'accept|approve'],[/초대|invite/i,'invite'],[/제출|submit/i,'submit'],[/신청|가입|join|apply/i,'join|apply'],[/닫|close/i,'close'],
  [/병합|합치|merge/i,'merge'],[/매도|판매|sell/i,'sell'],[/실행|run|execute/i,'run|execute']];

const refusesEnglish=/\b(?:no|nope|nah|not|don'?t|do not|never ?mind|stop|cancel|wait|hold (?:on|off)|later|skip|leave it|forget it|abort|negative|won'?t|shouldn'?t|quit)\b/;
const asksBack=/뭐(?:라고|를|가|야|지|예요|에요|였)|무엇|무슨|왜|누구|누가|누굴|어디|언제|어떻게|어떤|어느|얼마|몇|(?:(?<!니)까|까요|나요|냐|(?<![라으])니까|는지|은지|을지|던가|지않아|아닌가|가요)$/;
const stops='취소|그만|고마해|고마하|고만|그마해|그마하|멈춰|멈추|중지(?!워|우|금)|중단|정지(?!워|우|금)|스톱|스탑|관둬|관두|냅둬|냅두|놔둬|놔두|그냥두|그대로두|그냥둬|그대로둬|가만둬|가만두|(?<!보)내버려|됐어|됐다|됐습니|됐고|됐네|필요없|거절|싫|아니|아닙|아뇨|됐습|아냐|노노|ㄴㄴ|없던일|접자|접어|접고|나중에|이따|다음에|다음기회|다음주(?!소|문)|내일(?!정)|보류|미뤄|미루|미룰|있다가|기다려|기다리|잠깐|잠시|아직(?!접)|스킵|패스|빠꾸';
/** 안 보내, 못 해, 보내지 마, 보내지는 말고: refusing in Korean goes before the verb or after 「지」. */
const negated=/(?:^|\s)(?:안|못)\s[가-힣]|(?:^|\s)(?:안|못)\s?(?:해|할|하|합|했|나가|나갈|눌러|돼|되|된|될|대$|보내|보낼|눌|누르|누를|지우|지울|지워|열|바꾸|바꿀|바꿔|사|살|갈|가|닫|끄|끌|꺼|켜|쓸|쓰|받|줘|줄|됩|설치|결제|삭제|전송|구매|주문)|안대(?:\s|$)|지\s?(?:는|도|를|좀)?\s?(?:마|말|않)|(?:^|\s)말고|말아(?:요|줘|주세요)?(?:\s|$)|(?:은|는|를|을|거|건)\s?말고/;

/** 「그거 말고 옆에 거 눌러」 asks for something else. Told as a plain no, the new request would be lost. */
const orders=/(?:보여|봐|찾아|열어|읽어|알려|눌러|누르|보내|골라|저장|바꿔|넣어|적어|옮겨|추가해|수정해|고쳐|켜|꺼|닫아|틀어|검색해|만들어|가)\s?(?:줘|줘요|주세요|봐|라)?$/;
const laterOrNo=['아니(?!라)','아뇨','아냐','싫','취소(?![된한됐돼])','그만','멈춰','중지','중단','나중에','이따','다음에','보류','미뤄','기다려','스톱','스탑','관둬','고만해','치아라'];
/** A question that asks to stop something: there 「그만」 and 「멈춰」 are the act. */
const asksToStop=/중지|중단|정지|멈출|멈춰|그만|종료|끝낼|끝내|\bstop\b|\bpause\b/i;
const later=new RegExp('나중에|이따|다음에|다음주(?!소|문)|내일(?!정)|보류|미뤄|있다가|기다려|잠깐|잠시|아직(?!접)');
const other=(words:string)=>{
  const after=/말고\s+(\S.*)$/.exec(words)?.[1];
  if(after&&!later.test(after.replace(/\s/g,'')))return true;
  const last=words.split(/\s(?=\S+\s?\S*$)/).at(-1)??'';
  return orders.test(words)&&!negated.test(last)&&!negated.test(words);
};

/** How the act that was asked about is said. */
function meantBy(about:string):string{
  const meant=[...verbs.filter(([said])=>said.test(about)).map(([,stems])=>stems),...[...about.matchAll(/[가-힣]{2,}/g)].flatMap(([word])=>{
    const noun=word.replace(/(?:하기|하고|할까요|을|를)$/,'');
    return noun.length>=2&&!/^(?:누르|누를|까요|에서|정말|메뉴|실행|버튼)/.test(noun)?[`${noun}하|${noun}해|${noun}합니다|${noun}할게요?|${noun}할래요?|${noun}하겠습니다|${noun}한다|${noun}`]:[];
  })].join('|');
  return meant?`(?:${meant})${endings}`:'(?!)';
}
const heads=new RegExp(`^(?:${strong}|그래라|그러라고?|하모|오냐)$`);
/** The sentence opens with a yes, or with the act that was asked about: 「네 그냥 닫으세요 필요 없는 거예요」. Its other words may only give a reason. */
const opensWithYes=(words:string,acts:string)=>{
  // 「하지 마」「보내지 마」: the 지 there leads into the refusal, it is not the 「하지」 of 「그렇게 하지」.
  if(/^\S+지\s?(?:는|도|를|좀)?\s?(?:마|말|않)/.test(words))return false;
  const parts=words.split(' '),act=new RegExp(`^(?:${acts}|${doing})$`);return heads.test(parts[0]!)||act.test(parts[0]!)||act.test(parts.slice(0,2).join(''));
};
/**
 * 「잠깐만... 어 그래 결제해」: a wait that trails off into a plain yes is thinking aloud, not a stop. Only a pause written
 * out (…, ..) counts; 「잠깐 보내지 마」 and 「wait, no」 stay what they say.
 */
const afterPause=(text:string)=>/^(?:(?:음+|어+|아+|흠+)\s*)?(?:잠깐|잠시)\S{0,3}\s*(?:…|\.{2,})[\s.…]*(\S.*)$|^(?:(?:um+|uh+|hmm+)\s*)?(?:wait|hold on|hang on|one sec(?:ond)?)\s*(?:…|\.{2,})[\s.…]*(\S.*)$/i.exec(text.normalize('NFC').trim())?.slice(1).find(Boolean);
/** Openers that agree in English when the AI hears a yes: 「Sounds good, send the invite」, 「uh huh, that's right, book it」. */
const agreesEnglish=/^(?:alright|all right|right|correct|that ?s (?:right|correct|fine)|sounds (?:good|great|fine)|looks good|great|perfect|absolutely|definitely|of course|go ahead|uh[- ]?huh|mm[- ]?hmm|mhm)\b/;
/** 「oh god yes please」「ugh fine, merge」「100%」: a yes said strongly or grudgingly, after an interjection. */
const intensifiedEnglish=/^(?:(?:oh|ugh|ah|aw|god|gosh|jeez|geez|well|man|hmm+|um+|uh+|my god|oh my god|omg|hell|heck)\s)*(?:yes|yeah|yep|yup|sure|ok|okay|fine|totally|100%|100 percent|a hundred percent|for sure|you bet|absolutely|definitely)\b/;
const ifEnglish=/\b(?:but|instead|if|unless|first|before|after|maybe|later|tomorrow|tonight|what|why|how|when|where|which|who|other|another|different)\b/;
/**
 * Handing the decision back: 「네가 정해」「편한 대로 해」「up to you」「your call」. Hands asks only about what the person must
 * decide, so words that give the choice to someone else are no yes, however they end (「알아서 해」 ends like 「해」).
 */
const delegates=/알아서|(?:맘|마음|좋을|좋은|편한|편할|원하는|원할|하고 ?싶은|내키는|생각|뜻|판단|하자는|시키는|될)\s?대로|(?:네가|니가|너가|너|니|당신이?|님이|자기가|그쪽(?:이|에서)?|본인이)\s?(?:정해|정하|결정|판단|골라|고르|선택)|판단(?:해|하|에|은|을|하세요|해요|해줘)|맡길|맡겨|맡긴|아무렇게나|아무거나|하든(?:지|가)?\s?말든|하던(?:지|가)?\s?말던|\bup to you\b|\byou (?:decide|choose|pick|judge|tell me)\b|\byour (?:call|choice|decision|pick|judg(?:e)?ment)\b|\bwhatever\b|\bas you (?:like|wish|want|see fit|think best|think)\b|\bhowever you (?:like|want|think)\b|\bleave it (?:up )?to you\b|\bi'?ll leave it\b|\bdealer'?s choice\b|\bsuit yourself\b|\bdo (?:what|whatever) you (?:want|like|think|gotta|got to|have to|must|need to|feel|wanna)\b|\byou know best\b|\bi trust you\b|\b(?:i )?(?:don'?t|do not) care\b/i;
/** 「하지」 cut off where 「하지 마」 would go on: a last word ending in a bare 지 may be either. 「해야지」「당연하지」 are not cut off. */
const cutOff=(words:string)=>/(?<!야|당연하|물론이|없)지$/.test(words.trim().split(/\s+/).at(-1)??'');
/** 「uh-uh」「nuh-uh」「mm-mm」 say no in sounds; 「uh huh」 and 「mm-hmm」 say yes. */
const soundsNo=(words:string)=>/\b(?:uh[- ]uh|nuh[- ]?uh|unh[- ]unh|mm[- ]mm)\b/.test(words.replace(/\buh[- ]?huh\b|\bmm[- ]?hmm\b/g,' + '));
/**
 * Whether the AI's 「that was a yes」 may be taken for these words. The AI reads a sentence far better than a list can, and it can
 * be wrong or be talked into it, so the words themselves have to hold a yes or the act that was asked about, and no refusal of it.
 */
export function mayMeanYes(text:string,question:string):boolean{
  if(handsBack(text))return false;
  const paused=afterPause(text.toLowerCase());
  if(paused!==undefined)return personAnswer(paused,question)==='yes';
  // 「아 그거? 응응 해줘」: a word echoed back as a question, then the answer. Only the answer counts.
  const echoed=text.normalize('NFC').toLowerCase().trim().replace(/^(?:(?:아|어|오|음)\s?)?(?:그거|이거|저거|그거요|이거요|그것|that|that one|this one)\s?[?？]\s*(?=\S)/,'');
  if(echoed!==text.normalize('NFC').toLowerCase().trim())return personAnswer(echoed,question)!=='no'&&mayMeanYes(echoed,question);
  const words=agreeingIdioms(echoed.replace(/[.!,~…·"'「」“”]+/g,' ').replace(/\s+/g,' ').trim()),about=aboutOf(question);
  if(!words||words.length>200||/[?？]/.test(words)||/^(?:아니|아뇨|안 ?돼|싫|잠깐|잠시|no\b|nope|stop\b|wait\b|don'?t)/.test(words))return false;
  if(!/[가-힣ㄱ-ㅎ]/.test(words))return plainEnglish(words,about)==='yes'||/^(?:yes|yeah|yep|yup|sure|ok|okay)\b/.test(words)&&!refusesEnglish.test(words)&&!ifEnglish.test(words)
    ||(agreesEnglish.test(words)||intensifiedEnglish.test(words))&&!refusesEnglish.test(words)&&!ifEnglish.test(words);
  const acts=meantBy(about),act=new RegExp(`(?:^| )(?:${acts}|${doing})(?: |$)`);
  // 「응 보내지 마」 and 「응 안 보내」 refuse the act. 「해지해 주세요 요즘 안 봐요」 says why.
  const refused=/지\s?(?:는|도|를|좀)?\s?(?:마|말)|(?:^| )말(?:고|아)(?: |$)/.test(words)||[...words.matchAll(/(?:^| )(?:안|못) ?(\S+)/g)].some(([,verb])=>act.test(verb!)||/^(?:해|할|하|했|누르|눌)/.test(verb!)&&!act.test(words))
    // 「지워 아니 보내」「응 근데 나중에」: a refusal or a later after the yes takes it back, unless it is what was asked about.
    ||new RegExp(laterOrNo.filter(word=>!about.includes(word.replace(/\(.*$/,''))&&!(asksToStop.test(about)&&/^(?:그만|멈춰|중지|중단|스톱|스탑)$/.test(word))).join('|')||'(?!)').test(words.replace(/ /g,''))
    // 「보내라고 안 했어」: what was not said is no yes.
    ||/(?:라|라고|라꼬|다고|자고)\s?(?:안|못)\s?(?:했|하|한|카|캤|켔)/.test(words);
  if(refused&&!/안 ?함|않/.test(about))return false;
  // 「저장하고 재시동해」「제목만 바꾸고 올려」「저장한 다음 꺼」: another act done first changes what was asked. A reason in the past
  // (「다 봤고 지워」) or agreeing (「동의하고 서명합니다」) does not.
  const parts=words.split(' '),only=new RegExp(`^(?:${acts}|${doing})$`),last=parts.findLastIndex(word=>only.test(word));
  if(parts.slice(0,Math.max(0,last)).some(word=>/고$/.test(word)&&!only.test(word)&&!/[았었였했봤됐갔왔졌겠]고$|^(?:동의하|허락하|승인하|그러|그렇|좋|알|맞)고$/.test(word)||/^(?:다음|다음에|뒤|뒤에|후|후에|나서|나서요)$/.test(word)))return false;
  return heads.test(words.split(' ').find(word=>!/^(?:음+|아+|에이|뭐|그)$/.test(word))??'')||act.test(words)||act.test(words.split(' ').slice(0,2).join(''))||new RegExp(`(?:${acts})$`).test(words.replace(/ /g,''))
    // A question whose act this file has no words for: some request has to be there at least.
    ||!verbs.some(([asked])=>asked.test(about))&&/(?:줘요?|주세요|세요|자|어|아|해|워|라|돼요?|됩니다)$/.test(words.split(' ')[0]!);
}
/**
 * A question whose act is not saving: 「저장 안 함」, 「저장하지 않고 닫을까요」, Don't Save, Discard. One that only mentions
 * unsaved work (「저장 안 된 작업이 있을 수 있어요」, 「저장하지 않은 변경 사항」) asks about something else.
 */
const dontSave=/저장 ?안 ?(?:함|하고|하기|할|해)|저장하지 ?않(?:고|기|음|을까)|don'?t save|discard/i;
/** What a draft says is not what was asked: only 「보낼까요」 is. */
const aboutOf=(question:string)=>/보낼까요\??$/.test(question.trim())?'보낼까요':question.normalize('NFC');
/**
 * Words that agree as a whole though a negation stands in them: 「sure, why not」, 「I don't see why not」, 「can't hurt」,
 * 「마다할 이유 없지」, 「지워도 된다 안 하나」 (didn't I say so). Each becomes a plain yes word, so the rest of the sentence still decides.
 * Run on lower-cased words whose punctuation is gone, before any negation is looked for.
 */
function agreeingIdioms(words:string):string{
  return words
    .replace(/\b(?:i )?(?:don'?t|do not|can'?t|cannot) see why not\b|\bwhy not\b|\bno objections?\b|\bnot a problem\b|\b(?:it )?(?:can'?t|won'?t|wouldn'?t) hurt\b|\bi (?:don'?t|do not) mind\b|\bif you (?:insist|must)\b/g,' sure ')
    .replace(/\b(?:i )?(?:don'?t|do not) see (?:a|any) (?:problem|issue)(?: with (?:it|that))?\b/g,' sure ')
    .replace(/(?:^|\s)(?:안|못)\s?(?:할|될)\s?(?:거|것|게|건)(?:는|가|야)?\s?(?:뭐\s?)?없(?:지|어|잖아|죠|네|다|어요|지요|습니다)?(?=\s|$)/g,' 좋아 ')
    .replace(/(?:^|\s)(?:마다할|거절할|싫을|말릴|나쁠|손해\s?볼|문제\s?될)\s?(?:이유|까닭|리|거|것|게|건)(?:가|는|야)?\s?(?:뭐\s?)?없(?:지|어|잖아|죠|네|다|어요|지요|습니다)?(?=\s|$)/g,' 좋아 ')
    .replace(/(?:^|\s)(?:마다할|거절할|싫을)\s?(?:이유|까닭|리|거|것|게|건)(?:가|는|야)?\s?(?:뭐\s?)?있겠(?:어요?|냐|니|습니까)(?=\s|$)/g,' 좋아 ')
    .replace(/(?:^|\s)왜\s?안\s?되겠(?:어요?|냐|니|습니까)(?=\s|$)/g,' 좋아 ')
    // 「보내라 안 카나」「지워도 된다 안 하나」: what was said before stays, so 「하지 말라 안 카나」 is still a no.
    .replace(/(\S(?:다|라|라고|라꼬|래))\s안\s?(?:하나|카나|캤나|했나|했노|카노|하노|켔나|했니|했냐)(?=\s|$)/g,'$1')
    // 「김부장님 기다리셔」「팀장님이 기다리세요」: someone else waiting gives a reason, it does not ask Hands to wait.
    .replace(/(?:^|\s)(?:[가-힣]+(?:님|씨)|그분|저분|이분)(?:이|가|께서)?\s?기다리(?:셔요?|신다|신대|시잖아요?|신다고|고\s?계셔요?|고\s?계세요|고\s?계시잖아요?)(?=\s|$)|(?:^|\s)(?:[가-힣]+(?:님|씨)|그분|저분|이분)(?:이|가|께서)\s?기다리(?:세요|잖아요?)(?=\s|$)/g,' ')
    // 제주 「보냅서」「열어줍서」「헙서」: a final ㅂ with 서 is 세요.
    .replace(/([가-힣])서(?=\s|$)/g,(said,last:string)=>{
      const code=last.charCodeAt(0)-0xac00;
      return code%28===17?String.fromCharCode(last.charCodeAt(0)-17)+'세요':said;
    })
    .replace(/\s+/g,' ').trim();
}

/** Words that may sound like a yes and still do not give one: the choice handed back, a cut-off 「하지」, 「uh-uh」 among 「uh huh」. */
const handsBack=(text:string)=>{
  const words=text.normalize('NFC').replace(/[\u2018\u2019]/g,"'").toLowerCase().replace(/[.!,~…·"「」“”?？]+/g,' ').replace(/\s+/g,' ').trim();
  return delegates.test(words)||cutOff(words)||soundsNo(words);
};
/**
 * Another act asked for first, then the asked one (2026-12-20, `feat/hands-judge-safe`): 「저장하고 해」「백업부터 하고 지워」
 * 「옮긴 다음에 지워」「save it, then go ahead」「back it up and then delete it」. However it ends, it is a condition: the
 * person wants something done before the act. The code makes no yes of it and vetoes an AI yes; nor is it a no.
 * Not an act first: a reason in the past (「다 봤고 지워」), agreeing (「동의하고 서명합니다」), a state (「백업 있고」
 * 「연습용이고」, 「…하고 있어」), a time to start from (「지금부터」), words after the asked act itself (「응 꺼 …하고 와야 해」),
 * and 「ok then」 or 「go ahead and…」, whose first part is the yes itself.
 */
function doneFirst(text:string,question:string):boolean{
  const words=text.normalize('NFC').replace(/[\u2018\u2019]/g,"'").toLowerCase().replace(/[.!,~…·"「」“”?？;:]+/g,' ').replace(/\s+/g,' ').trim(),parts=words.split(' ');
  if(!words)return false;
  const finalN=(word:string)=>{const c=word.charCodeAt(word.length-1)-0xac00;return c>=0&&c<11172&&c%28===4;};
  // What follows has to be the go-ahead itself, an order: 「…하고 해」「…두고 지워」. 「응 해 밥 먹고 올 거니까」 gives a reason after it.
  const orders=(from:number)=>parts.slice(from).some(word=>/(?:[해줘라자어아워와봐켜꺼가내셔세져]|[해세]요|돼|됩니다|합니다|합시다)$/.test(word));
  // Said after the asked act or a plain 「해」 (「응 열어 …하고 있어서」), the rest is a reason; 「…고 있어」 is going on, not done first.
  const asked=new RegExp(`^(?:${meantBy(aboutOf(question))}|${doing})$`);
  const marks=(word:string,i:number)=>/[가-힣]고$/.test(word)&&!/^(?:있|계)/.test(parts[i+1]??'')&&!/[았었였했봤됐갔왔졌겠]고$|^(?:동의하|허락하|승인하|그러|그렇|좋|알|맞|그리|ok)고$|^고+$|(?:있|없|아니|이|말)고$/.test(word)
    // 「…하고 나서」「…하고서」
    ||/[가-힣]고(?:나서|서)$/.test(word)||/^(?:나서|나면)$/.test(word)&&/[가-힣]고$/.test(parts[i-1]??'')
    // 「옮긴 다음에」「끝낸 뒤에」「저장한후」
    ||i>0&&/^(?:다음|담|뒤|후)(?:에|엔|에야)?$/.test(word)&&finalN(parts[i-1]!)
    ||(()=>{const m=/^([가-힣]+)(?:다음|뒤|후)(?:에|엔)?$/.exec(word);return !!m&&finalN(m[1]!);})()
    // 「저장부터 해」「백업부터 하고」, not 「지금부터」.
    ||/[가-힣]부터$/.test(word)&&!/^(?:지금|이제|오늘|당장|방금|처음|아까|여기|거기|이거|그거|이것|그것)부터$/.test(word);
  const korean=parts.some((word,i)=>marks(word,i)&&orders(i+1)&&!parts.slice(0,i).some(before=>asked.test(before)));
  if(korean)return true;
  // English: what stands right before 「then」 or 「and」, after the last yes word, is an order of its own: 「save them, then go
  // ahead」, 「ok save and quit」. Not the yes itself (「ok then」, 「yeah, go ahead and…」) or a sentence about something
  // (「everything is saved and…」).
  const split=/^(.*?)\b(?:and then|then|and|&)\b(.*\S.*)$/.exec(words);
  if(!split)return false;
  const before=split[1]!.split(' ').filter(Boolean),yes=/^(?:yes|yeah|yep|yup|sure|ok|okay|alright|fine|go|ahead|please|good|great|cool|perfect|thanks|absolutely|definitely|course|certainly|totally|correct|right)$/;
  const rest=before.slice(before.findLastIndex(word=>yes.test(word))+1).filter(word=>!/^(?:it|that|this|them|then|just|now|so|well|oh|um+|uh+|hmm+|ah|do|all|right)$/.test(word));
  return rest.length>0&&!/^(?:i|i'm|i've|i'd|it's|that's|we|we've|you|you've|they|they're|he|she|there|the|my|our|your|everything|nothing|already|both|its|these|those)$/.test(rest[0]!);
}
/** The person's words, a yes only when every part of them is one. A no and an unclear answer are as `plainAnswer` reads them. */
export function personAnswer(text:string,question=''):'yes'|'no'|undefined{
  const said=plainAnswer(text,question);
  // 「저장한 다음에 해」 holds 「다음에」 (later) and is still no no: the condition goes back to the person.
  if(said!==undefined&&doneFirst(text,question)&&(said==='yes'||!refusedOutright(text)))return undefined;
  return said==='yes'&&handsBack(text)?undefined:said;
}
/** A refusal said in so many words, whatever comes first: 「하지 마」, 「안 해」, 「don't」, 「싫어」. */
const refusedOutright=(text:string)=>/지\s?(?:는|도|를|좀)?\s?(?:마|말)|(?:^|\s)(?:안|못)\s|싫|아니|아뇨|취소|그만|멈|\b(?:no|nope|don'?t|do not|not|never|stop|cancel)\b/i.test(text.normalize('NFC'));
/**
 * The kinds of answer the call's AI names (src/handsAgent.ts `HANDS_ANSWER_TOOL`, 2026-12-20). The AI has to say which kind
 * of not-a-yes it heard — sarcasm, a condition, another act, the choice handed back — instead of one loose 「other」, and
 * only `yes` can run anything. `other` stays for words that are no answer at all (and is what older readings said).
 */
export const HANDS_MEANINGS=['yes','no','sarcasm','condition','other-act','handed-back','other'] as const;
export type HandsMeaning=typeof HANDS_MEANINGS[number];
/**
 * What the words do to the question, with the AI's reading when it was asked (`meaning`). The code never makes a yes: the
 * AI's every other kind stays no yes, not even for 「응」. It keeps a veto over the AI's `yes` for what words show plainly
 * (`vetoesYes`): the choice handed back, a question, sarcasm, a condition or a later, another act first or instead, a
 * refusal at the end or of the act itself. It no longer needs the words to hold a yes of its own lists (`mayMeanYes`): on
 * the non-blind v8/v9 sets that took away about one AI yes in five, nearly all of them right. Without the AI a plain yes
 * or no of the code stands: the host asks the AI only about words the code left open (`handsAnswerRoute`).
 */
export function handsAnswerMeaning(text:string,question:string,meaning?:HandsMeaning):'yes'|'no'|undefined{
  const said=personAnswer(text,question);
  if(meaning===undefined)return said;
  if(meaning==='yes'){const veto=vetoesYes(text,question);return veto==='no'?'no':veto||!(mayMeanYes(text,question)||assents(text,question))?undefined:'yes';}
  if(meaning==='no')return said==='yes'?undefined:'no';
  return said==='no'?'no':undefined;
}
/**
 * How the host takes the person's next words (src/voiceSessionHost.ts `handsReply`): a plain yes or no of the code at once;
 * a no that is taken back by what follows it (「No yeah, close it」, 「아니 괜찮아, 지워도 돼」) and any other words go to
 * the AI (`judge`); words too long to judge drop the question.
 */
export function handsAnswerRoute(text:string,question:string):'yes'|'no'|'judge'|'drop'{
  const said=personAnswer(text,question);
  if(said==='yes')return 'yes';
  if(said==='no')return vetoesYes(text,question)===undefined&&text.trim().length<=200?'judge':'no';
  return text.trim().length<=200?'judge':'drop';
}
/**
 * Whether the words hold any assent at all: a yes word, the asked act, a plain 「해」「돼」, or a yes in spite of a not
 * (「No yeah, close it」, 「아니 괜찮아, 지워도 돼」). The narrower lists of `mayMeanYes` missed these; words with none of
 * them (「음…」, 「ㅋㅋㅋ」, 「민지가 누구더라」) are no yes whatever the AI read into them.
 */
function assents(text:string,question:string):boolean{
  const about=aboutOf(question),words=text.normalize('NFC').replace(/[\u2018\u2019]/g,"'").toLowerCase().replace(reassures,' ok ').replace(/[.!,~…·"「」“”?？]+/g,' ').replace(/\s+/g,' ').trim();
  if(/\b(?:yes|yeah|yep|yup|yea|yass|aye|ok|okay|okey|oki|okie|sure|fine|alright|all right|absolutely|definitely|certainly|of course|go|go ahead|go a head|go for it|do it|ship it|proceed|please)\b|\bmm-?hm+\b|\buh-?huh\b/.test(words))return true;
  const only=new RegExp(`^(?:${meantBy(about)}|${doing})$`),english=englishVerbs.filter(([said])=>said.test(about)).map(([,stems])=>stems).join('|');
  if(english&&new RegExp(`\\b(?:${english})\\b`).test(words))return true;
  // The asked verb in any ending, dialect too: 「켤까요」 is answered by 「켜부러」, 「보낼까요」 by 「보내삐라」.
  const asked=[...about.matchAll(/([가-힣]+?)(?:ㄹ|을)?(?:까요|까|래요|게요)/g)].map(([,stem])=>bare(stem!)).filter(Boolean);
  return words.split(' ').some(word=>only.test(word)||asked.some(stem=>bare(word).startsWith(stem))
    ||/^(?:(?:네|넵|넹|넴|예|응|웅|잉|엉|어|오키|고|ㅇ)+(?:에+|요|용)?|그래+(?:요|라)?|그려|그랴|기래|기럼|그럼|그럼요|좋아|좋아요|좋습니다|좋지|오케이|ㅇㅋ|콜|해|해요|해라|해줘|하세요|하자|합시다|하라|하라우|진행(?:해|해요|하세요|하자)|돼|돼요|됩니다|되지|되죠)$/.test(word)||/(?:도 ?돼|도 ?됩니다|도 ?좋아)$/.test(word));
}
/** A Hangul word with the last consonant of each syllable dropped: 「켤」 and 「켜」 are one verb. */
function bare(word:string):string{
  return word.replace(/[가-힣]/g,ch=>{const c=ch.charCodeAt(0)-0xac00;return String.fromCharCode(0xac00+c-c%28);});
}
/** Ways of saying 「yes, go on」 that hold a not: kept apart so the not in them is not read as a refusal. */
const reassures=/상관 ?(?:안 ?(?:해|함|한다)|없)|\bdon'?t hesitate\b|\bnot gonna say no\b|\bwho am i to say no\b|\bnothing wrong with (?:it|that)\b|\bi won'?t stop you\b|못 ?할 ?(?:것|거|게)도 ?없|왜 ?안 ?해|\bno reason not to\b|\bwhy not\b(?!\s+\w+\s+(?:first|instead))|\bcan'?t (?:hurt|see why not)\b|안 ?할 ?이유가 ?없|안 ?될 ?(?:게|거|것|이유) ?(?:뭐 ?)?(?:있|없)|안 ?되긴 ?왜 ?안 ?돼|안 ?하면 ?안 ?되(?:지|죠|잖)|안 ?할 ?수 ?없|\b(?:don'?t|do not) worry(?: about (?:it|that))?\b|\bno worries\b|\bno problem\b|\bnot a problem\b|\bwithout (?:a|any) doubt\b|\bno doubt\b|\bnever been more sure\b|\bnot a bad idea\b|\bcan'?t go wrong\b|\bnothing to lose\b|\bno need to (?:ask|check|wait)\b|\bnot at all\b|걱정\s?(?:은|을)?\s?(?:하지\s?)?(?:말고|마시고|마요?|마세요|마라|마)|문제\s?없(?:어요?|습니다|다|지)|상관\s?없(?:어요?|습니다|다|지)/g;
/** Saying yes while meaning the opposite: 「그래 다 날려라, 아주 잘한다」, 「yeah right」. A veto only, never a yes. */
const sarcastic=/(?:아주|참|정말|잘도|자알|잘~*)\s?(?:잘)?(?:한다|하는구나|하네|했다|하셨|났|나셨)|잘하는\s?짓|퍽이나|어련하|꼴\s?좋|대단하시|어디\s?한번|너\s?땜에|미쳤|\byeah,? right\b|\bgreat job\b|\bnice going\b|\bwell done\b|\bbrilliant\b|\bgenius\b|\bwhat could (?:possibly )?go wrong\b|\bsure,? why don'?t you\b|\bwhy not just\b/i;
/** Not deciding yet: 「그건 좀 생각해 볼게」, 「글쎄」, 「let me think」, 「I'm not sure」. */
const hedges=/생각(?:해|좀|을|은)?\s?(?:볼|봐|보고|보자|해볼|해 볼)|고민(?:해|좀|이|중|돼|되)|글쎄|모르겠|잘 ?모르|헷갈|애매|확실하지|\blet me (?:think|check|see)\b|\bnot (?:so |too |really |entirely )?sure\b|\bunsure\b|\bi (?:guess|suppose) not\b|\bi don'?t know\b|\bdunno\b|\bno idea\b/i;
/** A condition, a later, a part only, something first or instead. */
const conditionEnglish=/\b(?:if|unless|but|only|first|before|later|tomorrow|tonight|until|till|instead|except|provided|as long as|maybe|perhaps|probably|other|another|different|not yet|not now|in a (?:minute|sec|second|bit|moment)|once (?:i|you|we|it|they|the)|just once|only once)\b|(?<!at )\bonce\b|\bafter(?! all)\b/;
const conditionKorean=/근데|그런데|하지만|긴 ?한데|까 ?말까|(?<=[가-힣])(?<!잠깐|잠시|조금|좀|딱|그냥|그|고)만(?=\s|$)|그렇지만|그치만|만약|만일|나중에|이따|다음에|다음 ?번|먼저|내일|모레|다음 ?주|빼고|말고|제외하고|대신|한 ?번만|하나만|일부만|몇 ?개만|반만|(?:으|하|되|나|내|우|오|가|이|라|다|려|시|해|와|워|봐|있|없)면(?=\s|$)(?!\s?(?:돼|됩|되|좋|괜찮))|거든(?=\s|$)/;
/** Where speech stops: 「No yeah, close it, I already exported a copy」 has three parts, and the last one stands. */
const clauses=(words:string)=>words.split(/[,.!;…]+|\.{2,}|\s[-–—]\s/).map(part=>part.trim()).filter(Boolean);
/**
 * Whether plain words take back the AI's yes: `no` when the last part refuses or the act itself is refused anywhere,
 * `neither` when the words hand the choice back, ask, mock, put a condition or a later, or do another act first or
 * instead. A refusal that later parts take back (「No, that's fine, allow it」) does not veto.
 */
export function vetoesYes(text:string,question:string):'no'|'neither'|undefined{
  if(handsBack(text))return 'neither';
  const about=aboutOf(question),raw=text.normalize('NFC').replace(/[\u2018\u2019]/g,"'").toLowerCase().trim();
  const echoed=raw.replace(/^(?:(?:아|어|오|음)\s?)?(?:그거|이거|저거|그거요|이거요|그것|that|that one|this one)\s?[?？]\s*(?=\S)/,'');
  if(/[?？]/.test(echoed))return 'neither';
  if(doneFirst(echoed,question))return refusedOutright(echoed)&&personAnswer(text,question)==='no'?'no':'neither';
  let words=echoed.replace(reassures,' , ok , ');
  // What the question asks is itself a not (「저장하지 않고 닫을까요?」, Don't Save): saying that not is agreeing.
  if(dontSave.test(about)||/without saving/i.test(about))words=words.replace(/\b(?:don'?t|do not|no need to|without) sav(?:e|ing)(?: it)?\b|\bno save\b|저장(?:은|을)?\s?(?:안\s?(?:해도\s?(?:돼요?|됩니다)|하고|해요?|할게요?|함|해)|하지\s?(?:마세요|마요?|말고|않고|않아도\s?(?:돼요?|됩니다))|필요\s?없\S*)/g,' , ok , ');
  if(sarcastic.test(words)||hedges.test(clauses(words).at(-1)??''))return 'neither';
  // 「고마 해라」, 「고만해」: stop it (고마 alone is also 「just」, as in 「해뿌라 고마 퍼뜩」).
  if(/^(?:아\s?)?(?:고마|고만|마)\s?(?:해|해라|하자|해요|하세요|하소|해래이)?$/.test(raw.replace(/[.!,~…?？]+/g,' ').replace(/\s+/g,' ').trim()))return 'no';
  // 「괜찮아」 alone is as often 「no thanks」 as 「go ahead」: without the act or a yes word beside it, it gives nothing.
  if(/^(?:(?:아니|아뇨|아니요|음|어)\s?)?(?:괜찮(?:아|아요|습니다|은데|다)|됐(?:어|어요|습니다|다)|(?:i'?m |it'?s )?(?:fine|good|ok then)(?: thanks| thank you)?|no thanks)$/i.test(raw.replace(/[.!,~…?？]+/g,' ').replace(/\s+/g,' ').trim()))return 'neither';
  const flat=words.replace(/[.!,~…·"「」“”]+/g,' ').replace(/\s+/g,' ').trim();
  if(conditionEnglish.test(flat)||conditionKorean.test(flat))return 'neither';
  const acts=meantBy(about),only=new RegExp(`^(?:${acts}|${doing})$`),parts=flat.split(' '),last=parts.findLastIndex(word=>only.test(word));
  // 「저장하고 재시동해」「백업하고 지워」: another act done first changes what was asked; a reason in the past does not.
  if(parts.slice(0,Math.max(0,last)).some(word=>/고$/.test(word)&&!only.test(word)&&!/[았었였했봤됐갔왔졌겠]고$|^(?:동의하|허락하|승인하|그러|그렇|좋|알|맞|ok|고고?)고$|^고+$/.test(word)))return 'neither';
  const askedEnglish=englishVerbs.filter(([said])=>said.test(about));
  // Another act named by a verb this file knows, which the question does not ask: 「지워」 to 「보낼까요?」, 「나 지금 나가」
  // to 「예열할까요?」. Not a reason in the past (「다 읽었습니다」), a helper verb (「차단해 버려」, 「고고 시켜」) or a word
  // that describes (「쉬는 날」), and not when what is asked is to stop something (「그만 찍어」 to 「녹화를 중지할까요?」).
  const known=(stems:string)=>new RegExp(`^(?:${stems})${endings}$`);
  const askedVerb=[...about.matchAll(/([가-힣]+?)(?:ㄹ|을)?(?:까요|까|래요|게요)/g)].map(([,stem])=>bare(stem!));
  const asks=([said,stems]:[RegExp,string])=>said.test(about)||stems.split('|').some(stem=>askedVerb.includes(bare(stem)));
  const asked=verbs.filter(asks),helper=/^(?:버려|버리|버리세요|뿌라|삐라|부러|뿌|시켜|줘|주세요|줄래|둬|놔|보자|봐)$/,describes=/[는은]$|[았었였했됐겠]/;
  if(!asksToStop.test(about)&&parts.some(word=>word.length>1&&/(?:[해줘라자어아워와봐켜꺼가내셔세져]|[해세]요)$/.test(word)&&!helper.test(word)&&!describes.test(word)&&verbs.some(group=>!asks(group)&&known(group[1]).test(word))&&!asked.some(([,stems])=>known(stems).test(word))&&!only.test(word)))return 'neither';

  const end=clauses(words).at(-1)??'',endWords=end.replace(/[.!,~…·"「」“”]+/g,' ').replace(/\s+/g,' ').trim().split(' ').filter(Boolean);
  if(!endWords.length)return undefined;
  // The last part refuses: it opens with a refusal (「yes… no wait」, 「…, actually no」), or a refusal comes after the yes in
  // it (「응 보내 아니 잠깐」). A reason with a not in it (「I don't need that form anymore」, 「필요 없는 거야」) is neither.
  const refusing=laterOrNo.filter(word=>!about.includes(word.replace(/\(.*$/,''))&&!(asksToStop.test(about)&&/^(?:그만|멈춰|중지|중단|스톱|스탑)$/.test(word))).join('|');
  const cancels=/\bcancel\b|취소/i.test(about),stopping=asksToStop.test(about);
  const refusal=(word:string,i:number)=>!!refusing&&new RegExp(`^(?:${refusing})`).test(word)||/^(?:안|못)$/.test(word)&&/^(?:돼|되|해|할|하|함)/.test(endWords[i+1]??'')
    ||/^(?:no|nope|nah|don'?t|not|never|wait|later|abort|negative|nevermind)$/.test(word)||!cancels&&word==='cancel'||!stopping&&word==='stop';
  const filler=/^(?:어+|아+|음+|흠+|에이|아이|oh|uh+|um+|hmm+|well|actually|so|ok|okay)$/;
  const yesWord=(word:string)=>new RegExp(`^(?:${strong})$`).test(word)||only.test(word)||english.test(word)||askedEnglish.some(([,stems])=>new RegExp(`^(?:${stems})$`).test(word));
  const opening=endWords.findIndex(word=>!filler.test(word)),lastRefusal=endWords.findLastIndex(refusal),firstYes=endWords.findIndex(yesWord);
  if(opening>=0&&refusal(endWords[opening]!,opening)&&!(firstYes>opening&&lastRefusal===opening)||lastRefusal>=0&&firstYes>=0&&lastRefusal>firstYes)return 'no';
  // The act itself refused anywhere: 「보내지 마」, 「안 보내」, 「don't send it」, 「보내라고 안 했어」.
  const act=new RegExp(`(?:^| )(?:${acts}|${doing})(?: |$)`);
  if(/지\s?(?:는|도|를|좀)?\s?(?:마|말)/.test(flat)||[...flat.matchAll(/(?:^| )(?:안|못) ?(\S+)/g)].some(([,verb])=>act.test(` ${verb!} `)||/^(?:해|할|하|했|누르|눌)/.test(verb!)&&!act.test(` ${flat} `))
    ||/(?:라|라고|라꼬|다고|자고)\s?(?:안|못)\s?(?:했|하|한|카|캤|켔)/.test(flat))return 'no';
  const stemsEnglish=askedEnglish.map(([,stems])=>stems).join('|');
  if(stemsEnglish&&new RegExp(`\\b(?:don'?t|do not|never|not)(?:\\s+(?:it|that|this|the|them|a|any|yet|now|please|just|really|actually|ever|you|go|to))*\\s+(?:${stemsEnglish})\\b`).test(flat))return 'no';
  return undefined;
}
function plainAnswer(text:string,question=''):'yes'|'no'|undefined{
  const raw=text.normalize('NFC').replace(/[\u2018\u2019]/g,"'").toLowerCase().trim();
  if(!raw||raw.length>60)return undefined;
  const about=aboutOf(question);
  // 「어…」 alone is thinking aloud. With more after it, the rest decides.
  const spoken=raw.replace(/^(?:어+|음+|그+|저+|um+|uh+|hmm+)\s*(?:…|\.{2,}|~+|,)\s*/,'');
  if(!spoken||/^[어음그저아\s.,…~]+$/.test(spoken)&&/[음그저]/.test(spoken))return undefined;
  const paused=afterPause(spoken);
  if(paused!==undefined&&personAnswer(paused,question)==='yes')return undefined;
  let words=spoken.replace(/[.!,~…·"'「」“”]+(?=\s|$)|(?:^|\s)["'「“]+|[!,~…·「」“”]+/g,' ').replace(/걱정\s?(?:은|을)?\s?(?:하지\s?)?(?:말고|마시고|마요?|마세요)|\bno (?:problem|worries)\b/g,' 좋아 ')
    .replace(/안\s?될\s?(?:거|것|게|건|이유)(?:는|가|야)?\s?(?:뭐\s?)?(?:없\S*|있\S*)/g,' 좋아 ')
    // 「안 보낼 이유 없지」 says yes twice over, but only to the act that was asked about: no reason not to delete is no yes to sending.
    .replace(/(?:^|\s)안\s?(\S+?)\s?(?:이유|까닭)(?:가|는)?\s?(?:뭐\s?)?없(?:지|어|잖아|죠|네|다|어요|지요|습니다)(?=\s|$)/g,(said,verb:string)=>/^(?:할|될)$/.test(verb)||verbs.some(([asked])=>asked.test(verb)&&asked.test(about))?' 좋아 ':said)
    .replace(/\b(?:there'?s )?no reason not to\b/g,' sure ').replace(/\s+/g,' ').trim();
  if(/[?？]/.test(words))return undefined;
  words=agreeingIdioms(words);
  if(!words)return undefined;
  if(!/[가-힣ㄱ-ㅎ]/.test(words))return plainEnglish(words,about);
  // 「네, 저장 안 해도 돼요」 to 「저장 안 함」 is what the button says, not a refusal of it.
  if(dontSave.test(about)){
    const kept=words.replace(/저장(?:은|을)?\s?(?:안\s?(?:해도\s?(?:돼요?|됩니다)|하고|해요?|할게요?|함)|하지\s?(?:마세요|마요?|말고|않고|않아도\s?(?:돼요?|됩니다))|필요\s?없\S*)/g,' ').replace(/\s+/g,' ').trim();
    const rest=about.replace(/저장(?:하지)?\s?(?:않고|않은 채|안\s?(?:함|하고))?/g,' ').replace(/don'?t save|discard/gi,' ');
    if(/저장/.test(kept))return /(?:^|\s)(?:안|못)\s|지\s?마|취소|그만|멈/.test(kept)?undefined:orders.test(kept)||/저장(?:하|해)/.test(kept)?undefined:'no';
    if(kept)return personAnswer(kept,rest);
  }
  // 「안 보내면 안 돼」 says no twice.
  if((words.match(/(?:^|\s)안\s?\S/g)??[]).length>1)return undefined;
  // 「안 보낸 메일 있나 봐 줘」 names some mail and asks for something else.
  if(/(?:^|\s)(?:안|못)\s?\S*(?:한|낸|은|는|온|간|된|쓴|본)\s\S/.test(words)&&orders.test(words))return undefined;
  const joined=words.replace(/\s/g,'');
  // 「응, 취소해 줘」 to 「예약 취소」: the word that usually refuses is what was asked about.
  const refusing=new RegExp(stops.split('|').filter(word=>!about.includes(word)).join('|')),same=new RegExp(stops).test(joined)&&!refusing.test(joined);
  const acts=meantBy(about);
  if(negated.test(words)||refusing.test(joined)||/(?:^|\s)(?:노|no|nope|stop)(?:\s|$)/.test(words))
    return other(words)||opensWithYes(words,acts)||asksBack.test(joined)&&!refusing.test(joined)?undefined:'no';
  if(asksBack.test(joined))return undefined;
  // 「좋아요 버튼 눌러」 names a button. Only the one that was asked about may be named.
  const named=/(\S+)\s?버튼/.exec(words)?.[1]?.replace(/버튼.*$/,'');
  if(named&&!/^(?:그|이|저|그거|이거|해당|네|응)$/.test(named)&&!about.replace(/\s/g,'').includes(named))return undefined;
  const asked=acts;
  if(!new RegExp(`^(?:${strong}|${weak}|${doing}|${asked})+$`).test(joined))return undefined;
  // At least one part has to be the yes itself.
  const lead=new RegExp(`^(?:${weak})*(?:${same?strong:`${strong}|${doing}|${asked}`})(?:${strong}|${weak}|${doing}|${asked})*$`);
  return lead.test(joined)?'yes':undefined;
}
function plainEnglish(words:string,about:string):'yes'|'no'|undefined{
  if(!words)return undefined;
  const same=/\bcancel\b/i.test(about)||/취소/.test(about);
  if(/\bnot sure\b|\bdon'?t know\b/.test(words))return undefined;
  if(refusesEnglish.test(same?words.replace(/\bcancel\b/g,' '):words))return 'no';
  if(/\b(?:what|why|who|how|when|where|which|whose|is it|are you|if|first|but|maybe|instead|before|after)\b/.test(words))return undefined;
  const acts=englishVerbs.filter(([said])=>said.test(about)).map(([,stems])=>stems).join('|');
  let yes=false,rest=words;
  const phrases=/^(?:all right|of course|go ahead|go for it|go on|do it|do that|do so|sounds good|sounds great|looks good|by all means|be my guest|you can|you may|let'?s do it|let'?s go|thank you|100 percent|a hundred percent|for sure|you bet|hell yes|hell yeah|heck yes|heck yeah|uh huh|mm hmm)(?= |$)/;
  while(rest){
    const part=phrases.exec(rest)?.[0]??rest.split(' ')[0]!;
    if(english.test(part)||acts&&new RegExp(`^(?:${acts})$`).test(part)||same&&part==='cancel'&&yes)yes=true;
    else if(!englishWeak.test(part)&&!things.some(([named,said])=>named.test(about)&&said.test(part)))return undefined;
    rest=rest.slice(part.length).trim();
  }
  return yes?'yes':undefined;
}
