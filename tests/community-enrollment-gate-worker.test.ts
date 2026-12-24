import {test,expect} from 'bun:test';
import {resolve} from 'node:path';
test('actual workerd enrollment gate: per-key prepare limits under a twenty-key re-send flood, default open, admin-only invite-only mode and one-use invitations',async()=>{
 const root=resolve(import.meta.dir,'..');const child=Bun.spawn([process.execPath,'cloud/screen-community/tests/enrollment-gate-worker.mjs'],{cwd:root,stdin:'ignore',stdout:'pipe',stderr:'pipe'});
 // Up to 30 seconds of it waits for a fresh rate minute, so the flood's per-key counts are exact.
 const timer=setTimeout(()=>child.kill(),90_000);
 try{const [out,err,code]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited]);expect({code,output:out+'\n'+err}).toMatchObject({code:0});expect(out).toContain('PASS: actual workerd/SQLite enrollment gate');}
 finally{clearTimeout(timer);}
},100_000);
