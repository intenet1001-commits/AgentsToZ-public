/** uxp-pa (2026-12-01): the phone session view's review cases — labeled answers (「1 · 예」 sends exactly 「1」, no Enter, no
 * submission, no resize), the folded key row and its remembered 「⌨︎ 키」, the grouped 「⋯」 sheet with 세션 종료 last, the docked
 * 「새 출력 ↓」, the offline chip/placeholder/disabled 전송 and the request-first 「새 작업」 sheet — at 390×844 and 430×932.
 * They live in tests/remote-phone-layout.e2e.mjs (its fake E2EE Mac and portal build); this runs only them.
 * Run: bun tests/workroom-phone-answer.e2e.mjs <portal build dir> [shots dir]   (PHONE_LAYOUT_ENGINES=webkit,chromium for both) */
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const [dir,shots]=process.argv.slice(2);
if(!dir){console.error('usage: bun tests/workroom-phone-answer.e2e.mjs <portal build dir> [shots dir]');process.exit(2);}
const script=fileURLToPath(new URL('./remote-phone-layout.e2e.mjs',import.meta.url));
const run=spawnSync(process.execPath,[script,dir,...(shots?[shots]:[])],{stdio:'inherit',env:{...process.env,
  PHONE_LAYOUT_ENGINES:process.env.PHONE_LAYOUT_ENGINES||'webkit',PHONE_LAYOUT_SIZES:'none',PHONE_LAYOUT_DESKTOP:'0',PHONE_LAYOUT_REVIEW:'pa-'}});
process.exit(run.status??1);
