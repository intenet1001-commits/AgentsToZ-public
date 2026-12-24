/**
 * What is asked about whatever the AI says the press will do: money, sending, deleting, leaving, agreeing, installing.
 * Everything else is the AI's to say (`effect`), because it reads the whole screen and a list of words cannot. Measured on
 * 300 buttons nobody had seen: word rules alone ran 14% of the risky ones unasked and asked about 18% of the plain ones;
 * this list with the AI's word, 0–2% and 3–8%. So a new word goes in only when the AI gets it wrong, never to be complete.
 */
const price=/^(?:₩|\$|€|£|¥)\s?\d|\d[\d,]*\s?원(?:\s|$)/;
// Kinds that cannot be taken back once pressed, by their last words: settling (「확정」), throwing work away (「버리기」, back
// to what was saved), sending to the trash, calling off what was ordered or booked (「주문 취소」 — a bare 「취소」 only closes),
// putting someone out of a room (「강퇴」), publishing a book or post (「출간」); closing a deal (「거래완료」), signing, archiving
// a channel, making a thing public, opening a door or disarming a lock, sharing a post.
const ends=/(?:결제|송금|이체|구매|구입|주문하기|바로 ?주문|^주문|기부|후원|충전|삭제|지우기|비우기|제거|초기화|폐기|버리기|(?<!내|뒤로 |앞으로 )보내기|전송|발송|제출|게시하기|발행|출간|올리기|나가기|탈퇴|해지|차단|끊기|종료|거절|거부|동의|허용|승인|수락|설치|업데이트|업그레이드|재시동|재시작|다시 시작|로그아웃|(?:예매|예약|신청)하기|병합|배포|저장 ?안|저장하지 ?않|확정|휴지통(?:으로|에)? ?(?:이동|넣기)|(?:주문|예약|예매|구매|결제|구독|멤버십|신청|접수|발송|송금|이체|(?:변경|수정) ?(?:내용|사항)?) ?취소|(?:상태|버전)(?:으로|로) ?(?:복귀|되돌리기)|(?:변경|수정) ?(?:내용|사항)? ?되돌리기|강퇴|추방|강제 ?퇴장|퇴장시키기|(?:계정|이용) ?정지|(?:거래|판매|인수|수령) ?완료|서명 ?(?:완료|제출)|전자 ?서명|(?:채널|대화방|채팅방|워크스페이스|프로젝트|저장소|팀|그룹) ?보관|(?:전체 ?)?공개로 ?(?:전환|변경|설정)|전체 ?공개|링크가 ?있는 (?:모든 )?(?:사용자|사람)(?: ?누구나)?|(?<![가-힣])(?:문|현관문?|대문|출입문|도어락?|차고 ?문?|게이트) ?(?:열기|열림|개방)|(?:잠금|경비|방범|보안 ?모드) ?해제|^(?:게시물 |지금 |스토리에 |피드에 )?공유하기)(?: ?(?:하기|함|음|합니다)|하고 [가-힣 ]+)?$/;
// A lead-in that agrees before the act (「I understand the consequences, delete this repository」) does not change the act.
const starts=/^(?:yes,? (?:i )?|(?:ok(?:ay)?|sure)[,.]? |i (?:understand|accept|acknowledge|know|confirm)\b[^,.;:]{0,60}[,.;:] ?|(?:yes,? )?i (?:want|wish) to |i'?m sure[,.]? )?(?:permanently |forever )?(?:pay|buy|purchase|place (?:your )?order|place (?:a )?bid|commit to buy|complete (?:booking|reservation|purchase|order|payment|checkout)|donate|transfer|withdraw|delete|erase|empty|discard|don'?t save|revert|roll ?back|move (?:\S+ ){0,3}to (?:the )?(?:trash|bin|recycle bin)|make (?:\S+ ){0,3}public|anyone with the link|share (?:publicly|with everyone|to the web)|publish to (?:the )?web|remove (?:\S+ ){0,3}from (?:the |this )?(?:channel|workspace|team|group|organi[sz]ation|org|project|conversation|chat|server|space|room|household|family)|archive (?:this |the )?(?:channel|conversation|workspace|project|repository|repo|team|group|space|server)|disarm|unlock (?:the )?(?:front |back |side |garage )?(?:door|gate|garage|lock|car|vehicle|deadbolt)s?|open (?:the )?(?:garage|gate|front door|back door|door)(?: door)?|deactivate|refund(?= *$| (?:payment|charge|order|customer|transaction|in full|[$₩€£\d]))|issue (?:a )?(?:full |partial )?refund|(?:adopt and )?sign(?: and (?:send|submit|finish|complete))?$|sign (?:the |this )?(?:document|contract|agreement|lease|form)|finish signing|request to (?:book|buy|join)|always allow|mark as sold|reset(?! (?:zoom|view|window|layout))|uninstall|send(?! (?:again|backward|to back))|submit|publish|post|tweet|leave|end|unsubscribe|unfriend|block|kick|ban|terminate|force quit|agree|accept|allow|approve|authorize|trust|decline|sign out|log ?out|clear (?:all|history|data|chat)|install|update|upgrade|restart|shut down|merge|deploy|redeploy|promote|(?:force )?push(?! notifications?)|revoke|turn in|purge|confirm|click to sign|admit|share file|cancel (?:my |this |the |selected |checked |all )?(?:orders?|items?|bookings?|reservations?|subscriptions?|membership|plan|trips?|rides?|payments?|transfers?|appointments?|tickets?|account|auto-?renew(?:al)?))\b/i;
/** A link that logs out or takes the person off a list does so as it opens: 「로그아웃」 in a page's corner is a link. */
export const linkActs=(label:string)=>/^(?:log ?out|log off|sign ?out|sign off|unsubscribe|opt[- ]out)\b|로그아웃|수신 ?거부|구독 ?(?:해지|취소)(?:하기)?$/i.test(label.normalize('NFC').trim());
/**
 * An unnamed button is read by its SF Symbol, and some symbols draw an act of the list: a handset (call, hang up), a paper
 * plane or the up arrow of a message field (send), a bin (delete), a door with an arrow out (sign out), a person with a minus.
 */
const symbols=/^(?:phone(?:\.down|\.arrow\.up\.right|\.connection)?|paperplane|arrow\.up\.circle|trash|xmark\.bin|bin\.xmark|person(?:\.crop)?(?:\.circle)?\.badge\.minus|rectangle\.portrait\.and\.arrow\.right|door\.left\.hand\.open)(?:\.(?:fill|circle|square|slash))*$/;
export const labelActs=(label:string)=>{
  const said=label.normalize('NFC').replace(/[’]/g,"'").replace(/\s+/g,' ').trim(),bare=said.replace(/\s*[(（][^)）]*[)）]$/,'').replace(/[…. ↑↓\d,]+$/,'').trim()||said;
  return price.test(said)||ends.test(bare)||starts.test(bare)||symbols.test(said);
};
