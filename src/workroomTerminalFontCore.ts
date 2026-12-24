/**
 * 워크룸 터미널의 한글 글꼴 — 순수 계산부 (wr-font, 2026-11-30). 브라우저 연결은 `workroomTerminalFont.ts`.
 *
 * xterm은 한글을 2칸에 놓는다. 그런데 기본 글꼴 묶음(ui-monospace·SF Mono·Menlo)에는 한글이 없어 시스템 대체 글꼴
 * (Apple SD Gothic Neo 등)로 그리고, 그 글자 폭은 2칸의 약 70%뿐이다(실측 13px: 11.24px / 15.66px). xterm DOM
 * 렌더러는 남는 폭을 글자 **뒤** letter-spacing으로 채우므로 「실 제 출 력」처럼 띄어 보인다.
 *
 * 해결: D2Coding(OFL 1.1, NAVER)에서 한글 호환 자모·음절만 잘라 이름을 바꾼 글꼴(`AgentsToZ Terminal Hangul`)을
 * unicode-range로 한글에만 걸고, `size-adjust`로 한글 1글자 폭을 **기본 글꼴의 라틴 2칸**에 맞춘다.
 * - 라틴 글자·칸 폭은 그대로다 → 글꼴이 늦게 와도 xterm의 cols/rows가 바뀌지 않아 PTY 크기 변경(resize)이 생기지 않는다.
 * - 칸 폭은 엔진·OS마다 다르다(Chromium 0.602em, WebKit 0.618em, Windows Consolas 0.55em) → 런타임에 캔버스로 재서 맞춘다.
 * - 파일 하나(woff2 265,000B): 음절 11,172자 전부 + 호환 자모 94자. 상용 2,350자(124KB)·나머지(143KB)로 나눠도 봤지만, 같은 이름에
 *   겹치는 unicode-range로 두 면을 걸면 `document.fonts.load`와 그리기가 **둘 다** 받았다(Chromium 실측). 겹치지 않게
 *   나누려면 1,613개 구간(CSS 약 31KB)이 필요해 하나로 묶었다. 해시된 URL이라 한 번 받으면 캐시된다.
 * - size-adjust를 모르는 오래된 엔진(Safari 16 이하)은 1em(약 2칸의 83%)으로 그린다 — 지금(70%)보다 낫고 깨지지 않는다.
 */

/** xterm에 쓰던 기본 묶음. 칸 폭(라틴 'W')은 언제나 이 묶음이 정한다. */
export const WORKROOM_TERMINAL_BASE_FONT_STACK='ui-monospace, SFMono-Regular, Menlo, monospace';
export const WORKROOM_HANGUL_FONT_FAMILY='AgentsToZ Terminal Hangul';
/**
 * 호환 자모(U+3130–318F)·음절(U+AC00–D7A3) — 잘라낸 파일의 cmap에 실제로 있는 11,266자(음절 11,172 + 호환 자모 94)만.
 * 조합용 자모(U+1100–11FF)는 D2Coding에 글리프가 없어 넣지 않는다(넣어도 찾아본 뒤 시스템 글꼴로 넘어갈 뿐).
 * 라틴은 절대 넣지 않는다(칸 폭이 바뀐다).
 */
export const WORKROOM_HANGUL_UNICODE_RANGE='U+3130-318F, U+AC00-D7A3';
/** 잘라낸 D2Coding의 한글 advance(1000/1000 em). */
export const WORKROOM_HANGUL_ADVANCE_EM=1;
/** 크기 예산(바이트). `tests/workroom-terminal-font.test.ts`가 지킨다. 터미널이 한글을 처음 그릴 때 한 번 받는다. */
export const WORKROOM_HANGUL_FONT_BUDGET_BYTES=280_000;

/** 한글 1글자 = 라틴 2칸. 이상한 측정값(0·NaN·극단)은 100%로 둔다 — 크기가 틀리는 것보다 낫다. */
export function workroomHangulSizeAdjustPercent(latinAdvanceEm:number):number{
 if(!Number.isFinite(latinAdvanceEm)||latinAdvanceEm<0.4||latinAdvanceEm>0.8)return 100;
 return Math.round((2*latinAdvanceEm/WORKROOM_HANGUL_ADVANCE_EM)*1000)/10;
}

/**
 * 굵기는 400 하나만 적는다. `100 900`처럼 모든 굵기를 덮는다고 적으면 브라우저가 굵은 글씨를 합성하지 않아 굵은 한글이 보통 한글과
 * 똑같이 그려진다(굵은 라틴 옆에서 한글만 얇다 — Claude Code·Codex의 제목·강조). 400이면 bold 요청에 Regular에서 굵기를 합성한다.
 */
export function workroomHangulFontFaceCss(url:string,sizeAdjustPercent:number):string{
 return `@font-face{font-family:"${WORKROOM_HANGUL_FONT_FAMILY}";src:url("${url}") format("woff2");font-weight:400;font-style:normal;font-display:swap;unicode-range:${WORKROOM_HANGUL_UNICODE_RANGE};size-adjust:${sizeAdjustPercent}%;}`;
}

/** 한글 면을 맨 앞에 둔 묶음. unicode-range 밖의 글자(라틴·기호·상자 그림)는 그대로 기본 묶음으로 간다. */
export function workroomTerminalFontStack(withHangul:boolean):string{
 return withHangul?`"${WORKROOM_HANGUL_FONT_FAMILY}", ${WORKROOM_TERMINAL_BASE_FONT_STACK}`:WORKROOM_TERMINAL_BASE_FONT_STACK;
}
