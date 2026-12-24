/** Mission 7 (2026-12-01): the phone 읽기 보기 「마지막 답만」 cases (lr-*) at 390×844 and 430×932 — the latest Claude Code reply
 * block by default (no extra read, no input, no resize), prose wrapping, a code row panning sideways, 「전체」 remembered over a
 * reload, and the honest fallback note when the reply start is not on screen.
 * They live in tests/remote-phone-layout.e2e.mjs (its fake E2EE Mac and portal build); this runs only them.
 * Run: bun tests/workroom-last-reply.e2e.mjs <portal build dir> [shots dir]   (both engines unless PHONE_LAYOUT_ENGINES says otherwise) */
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const [dir,shots]=process.argv.slice(2);
if(!dir){console.error('usage: bun tests/workroom-last-reply.e2e.mjs <portal build dir> [shots dir]');process.exit(2);}
const script=fileURLToPath(new URL('./remote-phone-layout.e2e.mjs',import.meta.url));
const run=spawnSync(process.execPath,[script,dir,...(shots?[shots]:[])],{stdio:'inherit',env:{...process.env,
  PHONE_LAYOUT_ENGINES:process.env.PHONE_LAYOUT_ENGINES||'webkit,chromium',PHONE_LAYOUT_SIZES:'none',PHONE_LAYOUT_DESKTOP:'0',PHONE_LAYOUT_REVIEW:'lr-'}});
process.exit(run.status??1);
