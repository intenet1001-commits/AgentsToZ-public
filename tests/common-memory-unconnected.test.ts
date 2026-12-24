import {expect,test} from 'bun:test';
import {join} from 'node:path';
import {createCommonMemoryService,withCommonMemoryDeadline} from '../common-memory-server';

// A Mac that has not connected a storage yet has no cloud client. The sidecar still runs the automatic refresh every five
// minutes from a bare timer, so an error thrown before a promise exists reaches no `.catch` and ends the whole process —
// it did: the helper died five minutes after the first launch and took the person's running Supabase sign-in with it.
const unconnected=()=>createCommonMemoryService(()=>null);

test('without a storage every common memory operation rejects; none throws before its promise exists',async()=>{
  const service=unconnected() as unknown as Record<string,unknown>;
  const operations=Object.entries(service).filter((entry):entry is [string,(...args:unknown[])=>unknown]=>typeof entry[1]==='function');
  expect(operations.length).toBeGreaterThan(5);
  for(const [name,operation] of operations){
    let pending:unknown;
    expect(()=>{pending=operation();},name).not.toThrow();
    await Promise.resolve(pending).then(()=>undefined,()=>undefined);
  }
  await expect(unconnected().refreshVerifiedPage(0)).rejects.toMatchObject({code:'COMMON_MEMORY_CLOUD_REQUIRED'});
});

test('the deadline wrapper turns an immediate throw into a rejection',async()=>{
  let pending:Promise<never>|undefined;
  expect(()=>{pending=withCommonMemoryDeadline(()=>{throw new Error('immediate');});}).not.toThrow();
  await expect(pending!).rejects.toThrow('immediate');
});

test('a process that runs the automatic refresh from a timer without a storage stays alive',async()=>{
  const script=`
    import {createCommonMemoryService,withCommonMemoryDeadline} from ${JSON.stringify(join(import.meta.dir,'../common-memory-server.ts'))};
    const service=createCommonMemoryService(()=>null);let ticks=0,inFlight=false;
    const timer=setInterval(()=>{
      if(inFlight)return;inFlight=true;
      void withCommonMemoryDeadline(()=>service.refreshVerifiedPage(0),45_000).catch(error=>{ticks++;if(error.code!=='COMMON_MEMORY_CLOUD_REQUIRED')process.exit(3);})
        .finally(()=>{inFlight=false;if(ticks===3){clearInterval(timer);console.log('alive after 3');process.exit(0);}});
    },5);`;
  const child=Bun.spawn([process.execPath,'-e',script],{stdout:'pipe',stderr:'pipe'});
  const [out,code]=await Promise.all([new Response(child.stdout).text(),child.exited]);
  expect({out:out.trim(),code}).toEqual({out:'alive after 3',code:0});
});
