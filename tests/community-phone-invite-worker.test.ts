import {expect,test} from 'bun:test';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const workerFolder=fileURLToPath(new URL('../cloud/screen-community/',import.meta.url));
test.skipIf(!existsSync(`${workerFolder}/node_modules/miniflare`))('workerd verifies the Apple signature, App Attest nonce and pinned production identity',async()=>{
  const child=Bun.spawn([process.execPath,'tests/phone-invite-attestation-worker.mjs'],{cwd:workerFolder,stdout:'pipe',stderr:'pipe'});
  const [code,out,err]=await Promise.all([child.exited,new Response(child.stdout).text(),new Response(child.stderr).text()]);
  expect({code,err}).toEqual({code:0,err:''});
  expect(out).toContain('PASS: Apple-signed App Attest vector verified in Workerd');
},20_000);
