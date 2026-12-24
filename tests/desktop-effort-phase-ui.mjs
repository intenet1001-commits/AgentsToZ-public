import {createServer} from 'vite';
import {mkdtemp,rm} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
const root=resolve(import.meta.dirname,'..'),scratch=await mkdtemp(join(tmpdir(),'atz-phase-ui-'));
for(const k of Object.keys(process.env))if(k.startsWith('VITE_'))delete process.env[k];
process.env.VITE_SUPABASE_URL='https://workspace-fixture.supabase.co';process.env.VITE_SUPABASE_ANON_KEY='fixture-anon-key';
let vite;
try{
 vite=await createServer({root,configFile:join(root,'vite.config.ts'),envDir:scratch,cacheDir:join(scratch,'node_modules/.vite'),mode:'maintainer-test',logLevel:'warn',
 plugins:[{name:'deny-live-api',configureServer(s){s.middlewares.use((req,res,next)=>{if(!req.url?.startsWith('/api/'))return next();res.statusCode=503;res.end('No live API');});}}],
 server:{host:'127.0.0.1',port:0,fs:{allow:[root,realpathSync(join(root,'node_modules')),scratch]},watch:{ignored:['**/.agentstoz/**']}}});
 await vite.listen();const port=vite.httpServer.address().port;if(port===3001)throw Error('Owned ephemeral server required');
 const origin='http://127.0.0.1:'+port;
 for(const [script,args]of [['tests/workroom-effort-auto.e2e.mjs',[]],['tests/workroom-schedule-effort-ui.mjs',[]],['tests/remote-teams-permissions-ui.mjs',[join(scratch,'teams-shots')]],['tests/teams-effort-setup-ui.mjs',[]],['tests/browser-hub-ui.mjs',[join(scratch,'browser-hub-shots')]],['tests/automations-panel.e2e.mjs',[]],['tests/worktree-cleanup-review.e2e.mjs',[]]]){
  const code=await new Promise((resolve,reject)=>{const child=spawn(process.execPath,[script,origin,...args],{cwd:root,stdio:'inherit'});child.on('error',reject);child.on('exit',resolve);});if(code!==0)throw Error(script+' failed: '+code);
 }
}finally{await vite?.close();await rm(scratch,{recursive:true,force:true});}
