import {expect,test} from 'bun:test';
import {join} from 'node:path';
import {loopbackPortIsFree,startTestApiServer} from './startTestApiServer';

// Regression (2026-11-06): verify failed once with onboarding-progress-api getting 200 where its own API answers 403.
// The helper accepted any 200 from /api/health, so a random port already served by another process was taken as the
// child's. It now skips a port someone holds and never returns a child that has already exited.
test('a port another server already answers on is skipped, and the returned URL is the child that was started',async()=>{
  const decoy=Bun.serve({hostname:'127.0.0.1',port:0,fetch:request=>new URL(request.url).pathname==='/api/health'?Response.json({ok:true,who:'decoy'}):new Response('decoy')});
  const held=decoy.port!;let child:Bun.Subprocess|undefined;
  try{
    expect(await loopbackPortIsFree(held)).toBe(false);
    const candidates=[held];
    const started=await startTestApiServer({cwd:import.meta.dir,env:{...process.env},entrypoint:join(import.meta.dir,'fixtures','start-test-api-server','health-child.ts'),
      nextPort:()=>candidates.shift()??20_000+Math.floor(Math.random()*40_000)});
    child=started.child;
    expect(started.baseUrl).not.toBe(`http://127.0.0.1:${held}`);
    expect(await (await fetch(started.baseUrl+'/api/health')).json()).toEqual({ok:true,who:'child'});
  }finally{child?.kill();await child?.exited;decoy.stop(true);}
  expect(await loopbackPortIsFree(held)).toBe(true);
},20_000);
