/** A deterministic safety net for an AI's browser actions that are hard to undo: paying, sending, posting and
 * deleting. It reads only what the observation already showed of one element (its role and accessible name) and,
 * for a submitting key, the names of the submit controls of the form it is in. It is a heuristic word list, never a
 * guarantee: a page can name a button anything. What it catches waits for the person's 「허용」 in the browser bar
 * (trusted app UI, not the page) before anything is dispatched.
 *
 * Bounded by design: names longer than NAME_LIMIT are content (an article link, a long label), not a control's verb,
 * and are not classified. */
export type SensitiveKind='payment'|'send'|'post'|'delete';
export const SENSITIVE_KINDS:readonly SensitiveKind[]=['payment','send','post','delete'];
const NAME_LIMIT=40;
/** Roles an observation reports for something a person presses. Text fields (whose placeholder may read 「메시지 보내기」),
 * lists, switches and tabs are not verbs. */
const PRESSABLE=new Set(['button','a','link','summary','menuitem']);

/** Korean is matched as a substring (no word boundaries), English as whole words. */
const KO:Readonly<Record<SensitiveKind,readonly string[]>>={
 payment:['결제','구매','주문하기','주문 하기','송금','이체','충전하기','구독하기','후원하기'],
 send:['보내기','전송','발송','제출','답장 보내기','메일 보내기'],
 post:['게시','등록','올리기','발행','업로드','공유하기','댓글 달기'],
 delete:['삭제','지우기','제거','탈퇴','해지','비우기','영구 삭제'],
};
const EN:Readonly<Record<SensitiveKind,RegExp>>={
 payment:/\b(?:pay(?:\s+now)?|checkout|check\s+out|place\s+(?:your\s+)?order|buy(?:\s+now)?|purchase|confirm\s+(?:and\s+)?pay|subscribe|donate|transfer)\b/i,
 send:/\b(?:send|submit|reply\s+all)\b/i,
 post:/\b(?:post|publish|tweet|share|upload|comment)\b/i,
 delete:/\b(?:delete|remove|erase|discard|empty\s+trash|deactivate|unsubscribe|close\s+(?:my\s+)?account)\b/i,
};
/** Words that make a matching name a place to read or configure, not the act itself: 「보내기 설정」, 「Send settings」,
 * 「결제 미리보기」. They hold for any control. */
const KO_ALWAYS=['설정','미리보기','도움말','내보내기'];
const EN_ALWAYS=/\b(?:settings?|preferences?|preview|help|export)\b/i;
/** Words that make a *link* a page about the act (「결제 내역」, 「삭제 방법 안내」, 「Delete history」 as a link). A button
 * with the same words still acts (「기록 삭제」, 「Delete history」), so these never excuse a button. */
const KO_LINK=['내역','방법','안내','등록된','등록일','보기','정책','약관','알아보기','더보기'];
const EN_LINK=/\b(?:history|how|learn|policy|terms|about|faq|guide)\b/i;

/** Nouns that contain a Korean verb stem but name a thing, not the act: 「게시물 57 열기」 opens a post, 「게시판」 is a
 * board (2026-11-30, found by the F13 coverage suite: an infinite-scroll feed's every 「게시물 N 열기」 button was paused as
 * posting). They are removed before the Korean match, so a verb next to them still counts: 「게시물 올리기」 is post,
 * 「게시글 삭제」 is delete. */
const KO_NOUNS=['게시물','게시판','게시글','게시일','게시자'];
/** One observed element, as the observation named it. */
export type SensitiveTarget={role:string;name:string};

/** The kind of hard-to-undo action this element's name says, or null. */
export function sensitiveKind(target:SensitiveTarget):SensitiveKind|null{
 const role=String(target.role).toLowerCase();if(!PRESSABLE.has(role))return null;
 return sensitiveName(target.name,role==='a'||role==='link');
}
/** The same test on a bare control name (a form's submit button, for a submitting key). */
export function sensitiveName(raw:string,link=false):SensitiveKind|null{
 const name=String(raw??'').replace(/\s+/g,' ').trim();
 if(!name||name.length>NAME_LIMIT)return null;
 if(KO_ALWAYS.some(word=>name.includes(word))||EN_ALWAYS.test(name))return null;
 if(link&&(KO_LINK.some(word=>name.includes(word))||EN_LINK.test(name)))return null;
 const ko=KO_NOUNS.reduce((rest,noun)=>rest.split(noun).join(' '),name);
 for(const kind of SENSITIVE_KINDS){if(KO[kind].some(word=>ko.includes(word))||EN[kind].test(name))return kind;}
 return null;
}
/** The first sensitive kind among a form's submit control names (at most 8 are read). */
export function sensitiveSubmit(names:readonly unknown[]):SensitiveKind|null{
 for(const raw of names.slice(0,8)){if(typeof raw!=='string')continue;const kind=sensitiveName(raw);if(kind)return kind;}
 return null;
}
