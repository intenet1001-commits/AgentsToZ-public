/** Phone UX quick wins (2026-12-05): the running turn's ticking elapsed time in 「대화」 and the context strip with 「압축」 by
 * the phone's composer (tp-* cases) at 390×844 and 320×568. They live in tests/remote-phone-layout.e2e.mjs (its fake E2EE
 * Mac and portal build); this runs only them.
 * Run: bun tests/workroom-turn-progress.e2e.mjs <portal build dir> [shots dir]   (both engines unless PHONE_LAYOUT_ENGINES says otherwise) */
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const [dir,shots]=process.argv.slice(2);
if(!dir){console.error('usage: bun tests/workroom-turn-progress.e2e.mjs <portal build dir> [shots dir]');process.exit(2);}
const script=fileURLToPath(new URL('./remote-phone-layout.e2e.mjs',import.meta.url));
const run=spawnSync(process.execPath,[script,dir,...(shots?[shots]:[])],{stdio:'inherit',env:{...process.env,
  PHONE_LAYOUT_ENGINES:process.env.PHONE_LAYOUT_ENGINES||'webkit,chromium',PHONE_LAYOUT_SIZES:'none',PHONE_LAYOUT_DESKTOP:'0',PHONE_LAYOUT_REVIEW:'tp-'}});
process.exit(run.status??1);
