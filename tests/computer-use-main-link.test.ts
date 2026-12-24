import {describe,expect,test} from 'bun:test';
import {Duplex} from 'node:stream';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ComputerUseMainLink,recoverableCommunityIdentityLink} from '../src/computerUseMainLink';
import {SIDECAR_BOOT_ID,sidecarBootLine} from '../src/sidecarBoot';
import {readFileSync} from 'node:fs';
import {NativeCommunityComponentIdentity} from '../src/communityComponentIdentity';

function fixture(timeout=1000,verifyMain?:()=>boolean){
  const writes:Buffer[]=[];
  const stream=new Duplex({read(){},write(chunk,_encoding,done){writes.push(Buffer.from(chunk));done();}});
  const link=new ComputerUseMainLink(stream,timeout,verifyMain);
  const envelope=(index=0)=>JSON.parse(writes[index]!.subarray(4).toString());
  const reply=(response:unknown={ok:true},index=0)=>{
    const body=Buffer.from(JSON.stringify({version:1,id:envelope(index).id,response}));
    const header=Buffer.alloc(4);header.writeUInt32BE(body.length);return Buffer.concat([header,body]);
  };
  return {stream,link,writes,envelope,reply};
}

describe('computer-use inherited main channel',()=>{
  test.skipIf(process.platform!=='darwin')('pinned token stays tied to the first verified descriptor and the live peer',()=>{
    const directory=mkdtempSync(join(tmpdir(),'agentstoz-peer-pin-'));
    try{
      const source=fileURLToPath(new URL('./fixtures/computer-use-peer-pin.c',import.meta.url));
      const binary=join(directory,'peer-pin');
      const built=spawnSync('/usr/bin/clang',['-std=c11','-Wall','-Wextra','-Werror','-pthread',source,'-o',binary],{encoding:'utf8'});
      expect(built.status,built.stderr).toBe(0);
      const run=spawnSync(binary,[],{encoding:'utf8',timeout:10000});
      expect(run.status,run.stderr).toBe(0);
    }finally{rmSync(directory,{recursive:true,force:true});}
  });
  test('a lost transport lets OPS and Teams use the verified reserve without replaying the written request',async()=>{
    const primary=fixture(1000,()=>true), reserve=fixture(1000,()=>true);
    let reserveOpened=0;
    const link=recoverableCommunityIdentityLink(primary.link,()=>{reserveOpened++;return reserve.link;});
    try{
      const first=link.request({operation:'community-component-context'});
      primary.stream.push(primary.reply({success:true,halted:false}));
      await expect(first).resolves.toEqual({success:true,halted:false});
      const written=link.request({operation:'community-component-sign',purpose:'teams',payload:{kind:'handshake'}});
      primary.stream.destroy(new Error('same socket transport lost'));
      await expect(written).rejects.toMatchObject({code:'transport-lost',notDispatched:false});
      expect(reserve.writes).toHaveLength(0);
      expect(reserveOpened).toBe(0);
      for(const value of [
        {operation:'scope-open-grant'}, {operation:'community-anchor-propose'},
        {operation:'community-component-sign',purpose:'mobile-teams'},
        {operation:'community-component-sign',purpose:'mobile-agent'},
      ]) await expect(link.request(value)).rejects.toMatchObject({code:'operation-not-allowed',notDispatched:true});
      expect(reserve.writes).toHaveLength(0);
      const next=link.request({operation:'community-component-context'});
      expect(reserve.envelope().request).toEqual({operation:'community-component-context'});
      reserve.stream.push(reserve.reply({success:true,halted:false}));
      await expect(next).resolves.toEqual({success:true,halted:false});
      for(const [purpose,kind] of [['agent','access'],['teams','access'],['teams','relay-bind'],['teams','handshake']]){
        const independentRequest={operation:'community-component-sign',purpose,payload:{kind,fixture:'new request'}};
        const index=reserve.writes.length;
        const pending=link.request(independentRequest);
        expect(reserve.envelope(index).request).toEqual(independentRequest);
        reserve.stream.push(reserve.reply({success:true},index));
        await expect(pending).resolves.toEqual({success:true});
      }
      expect(primary.writes).toHaveLength(2);
      expect(reserve.writes).toHaveLength(5);
      expect(reserveOpened).toBe(1);
    }finally{primary.link.dispose();reserve.link.dispose();}
  });

  test('a failed identity or frame check closes the route without activating the reserve',async()=>{
    let trusted=true;
    const main=fixture(1000,()=>trusted), reserve=fixture(1000,()=>true);
    const link=recoverableCommunityIdentityLink(main.link,()=>reserve.link);
    try{
      expect(link.verifiedMain).toBe(true);
      trusted=false;
      expect(link.verifiedMain).toBe(false);
      await expect(link.request({operation:'community-component-context'})).rejects.toMatchObject({notDispatched:true});
      expect(reserve.writes).toHaveLength(0);
    }finally{main.link.dispose();reserve.link.dispose();}
    const wrongFrame=fixture(1000,()=>true), second=fixture(1000,()=>true);
    const wrong=recoverableCommunityIdentityLink(wrongFrame.link,()=>second.link);
    try{
      const pending=wrong.request({operation:'community-component-context'});
      wrongFrame.stream.push(Buffer.alloc(4));
      await expect(pending).rejects.toMatchObject({code:'invalid-response',notDispatched:false});
      expect(wrong.verifiedMain).toBe(false);
      expect(second.writes).toHaveLength(0);
    }finally{wrongFrame.link.dispose();second.link.dispose();}
  });

  test('fragmented replies preserve identity and a completed channel can be reused',async()=>{
    const f=fixture();try{
      const first=f.link.request({operation:'status'}),wire=f.reply({success:true});
      f.stream.push(wire.subarray(0,2));f.stream.push(wire.subarray(2,6));f.stream.push(wire.subarray(6));
      expect(await first).toEqual({success:true});expect(f.writes).toHaveLength(1);
      const second=f.link.request({operation:'status'});
      const body=Buffer.from(JSON.stringify({version:1,id:JSON.parse(f.writes[1]!.subarray(4).toString()).id,response:{second:true}}));
      const h=Buffer.alloc(4);h.writeUInt32BE(body.length);f.stream.push(Buffer.concat([h,body]));
      expect(await second).toEqual({second:true});expect(f.link.available).toBe(true);
    }finally{f.link.dispose();}
  });
  test('installed main proof is rechecked and fails closed after loss or verifier errors',()=>{
    let trusted=true;const stream=new Duplex({read(){},write(_chunk,_encoding,done){done();}});
    const link=new ComputerUseMainLink(stream,1000,()=>trusted);
    expect(link.verifiedMain).toBe(true);trusted=false;expect(link.verifiedMain).toBe(false);
    link.dispose();trusted=true;expect(link.verifiedMain).toBe(false);
    const failing=new ComputerUseMainLink(new Duplex({read(){},write(_chunk,_encoding,done){done();}}),1000,()=>{throw Error('verification failed');});
    expect(failing.verifiedMain).toBe(false);failing.dispose();
  });
  test('one active request admits a FIFO successor; oversized inputs and closed channels never dispatch',async()=>{
    const f=fixture();const pending=f.link.request({operation:'status'});
    const next=f.link.request({operation:'observe'});
    expect(f.writes).toHaveLength(1);f.stream.push(f.reply());await pending;
    expect(f.writes).toHaveLength(2);f.stream.push(f.reply({observed:true},1));expect(await next).toEqual({observed:true});
    await expect(f.link.request({value:'x'.repeat(16384)})).rejects.toMatchObject({code:'request-too-large',notDispatched:true});
    expect(f.writes).toHaveLength(2);f.link.dispose();
    await expect(f.link.request({operation:'status'})).rejects.toMatchObject({code:'unavailable',notDispatched:true});
  });
  test('a held human-approval operation and concurrent browser/agent proofs keep immutable FIFO payloads',async()=>{
    const f=fixture();try{
      const approval=f.link.request({operation:'request-approval',fixtureOnly:true});
      const request={operation:'community-component-sign',purpose:'agent',payload:{kind:'access',subject:'original'}};
      const signing=f.link.request(request),browser=f.link.request({operation:'community-adapter-authorize',capability:'computer-use.browser'});
      request.purpose='teams';request.payload.subject='changed after enqueue';
      expect(f.writes).toHaveLength(1);f.stream.push(f.reply({approved:true}));await approval;
      expect(f.envelope(1).request).toEqual({operation:'community-component-sign',purpose:'agent',payload:{kind:'access',subject:'original'}});
      f.stream.push(f.reply({signature:'fixture'},1));await signing;expect(f.envelope(2).request.operation).toBe('community-adapter-authorize');
      f.stream.push(f.reply({authorized:true},2));await browser;expect(new Set(f.writes.map((_,i)=>f.envelope(i).id)).size).toBe(3);
    }finally{f.link.dispose();}
  });
  test('a waiting timeout and cancellation never write and leave the active operation alone',async()=>{
    const f=fixture(),abort=new AbortController();try{
      const active=f.link.request({operation:'request-approval'}),expired=f.link.request({operation:'community-component-context'},{queueTimeoutMs:5});
      await expect(expired).rejects.toMatchObject({code:'queue-timeout',notDispatched:true});
      const cancelled=f.link.request({operation:'community-adapter-authorize'},{signal:abort.signal});abort.abort();
      await expect(cancelled).rejects.toMatchObject({code:'cancelled',notDispatched:true});expect(f.link.available).toBe(true);expect(f.writes).toHaveLength(1);
      f.stream.push(f.reply({approved:true}));await active;
    }finally{f.link.dispose();}
  });
  test.each(['count','bytes'] as const)('the shared queue has a strict %s bound and releases every wait on close',async kind=>{
    const f=fixture(),rejections:Promise<unknown>[]=[];const active=f.link.request({operation:'request-approval'}).catch(e=>e);
    const count=kind==='count'?16:8;
    for(let i=0;i<count;i++)rejections.push(f.link.request({operation:'community-component-sign',...(kind==='bytes'?{payload:'x'.repeat(16000)}:{})}).catch(e=>e));
    await expect(f.link.request({operation:'community-component-sign',...(kind==='bytes'?{payload:'x'.repeat(16000)}:{})})).rejects.toMatchObject({code:'busy',notDispatched:true});
    expect(f.writes).toHaveLength(1);f.link.dispose();expect(await active).toMatchObject({notDispatched:false});
    for(const error of await Promise.all(rejections))expect(error).toMatchObject({notDispatched:true});
  });
  test('cancelling a written operation is unknown and blocks every queued request without replay',async()=>{
    const f=fixture(),abort=new AbortController(),active=f.link.request({operation:'press'},{signal:abort.signal}).catch(e=>e),queued=f.link.request({operation:'status'}).catch(e=>e);
    abort.abort();expect(await active).toMatchObject({code:'outcome-unknown',notDispatched:false});expect(await queued).toMatchObject({notDispatched:true});
    await expect(f.link.request({operation:'press'})).rejects.toMatchObject({notDispatched:true});expect(f.writes).toHaveLength(1);
  });
  test('a stale Main lineage closes active and waiting requests permanently even if a verifier later returns true',async()=>{
    let trusted=true;const f=fixture(1000,()=>trusted),active=f.link.request({operation:'request-approval'}).catch(e=>e),queued=f.link.request({operation:'community-component-context'}).catch(e=>e);
    trusted=false;f.stream.push(f.reply({approved:true}));
    expect(await active).toMatchObject({code:'main-changed',notDispatched:false});expect(await queued).toMatchObject({code:'main-changed',notDispatched:true});
    trusted=true;expect(f.link.verifiedMain).toBe(false);await expect(f.link.request({operation:'status'})).rejects.toMatchObject({notDispatched:true});expect(f.writes).toHaveLength(1);
  });
  test('the actual component broker uses shared admission without hiding unbounded work behind another queue',async()=>{
    const f=fixture(1000,()=>true),active=f.link.request({operation:'request-approval'}).catch(e=>e),identity=new NativeCommunityComponentIdentity(f.link),errors:unknown[]=[];
    const calls=Array.from({length:20},()=>identity.context().catch(error=>{errors.push(error);return error;}));
    await new Promise(r=>setImmediate(r));expect(errors).toHaveLength(4);for(const e of errors)expect(e).toMatchObject({code:'busy',notDispatched:true});
    f.link.dispose();await active;await Promise.all(calls);expect(errors).toHaveLength(20);expect(f.writes).toHaveLength(1);
  });
  // 2026-11-07: every close read as 「Main unverified」, so a startup verifier failure and a timeout looked the same.
  test('a close is logged once with its reason and how many replies the link had carried; a dispose is not',async()=>{
    const lines:string[]=[],quiet=()=>new Duplex({read(){},write(_chunk,_encoding,done){done();}});
    const never=new ComputerUseMainLink(quiet(),1000,()=>false,line=>lines.push(line));
    expect(never.verifiedMain).toBe(false);expect(never.verifiedMain).toBe(false);
    expect(lines).toHaveLength(1);expect(lines[0]).toMatch(/^\[ComputerUseMainLink\] \d{4}-\d\d-\d\dT[\d:.]+Z closed main-changed after 0 replies$/);
    const writes:Buffer[]=[],stream=new Duplex({read(){},write(chunk,_encoding,done){writes.push(Buffer.from(chunk));done();}});
    const timed=new ComputerUseMainLink(stream,15,()=>true,line=>lines.push(line));
    const first=timed.request({operation:'status'}),id=JSON.parse(writes[0]!.subarray(4).toString()).id;
    const body=Buffer.from(JSON.stringify({version:1,id,response:{ok:true}})),h=Buffer.alloc(4);h.writeUInt32BE(body.length);
    stream.push(Buffer.concat([h,body]));expect(await first).toEqual({ok:true});
    await expect(timed.request({operation:'press'})).rejects.toMatchObject({code:'outcome-unknown'});
    expect(lines).toHaveLength(2);expect(lines[1]).toEndWith(' late reply awaited after 1 replies operation=input phase=write-callback');
    timed.dispose();
    const disposed=new ComputerUseMainLink(quiet(),1000,()=>true,line=>lines.push(line));disposed.dispose();
    expect(lines).toHaveLength(2);
  });
  // 2026-12-06 (Tailscale design C2): an inherited link names itself and this run, so its lines can be matched with
  // Main's own `main link=<name> sidecar=<pid> ended <reason>` line in the same log file. Test links stay unnamed.
  test('an inherited link ends its lines with its name and this run; an unnamed link keeps the old text',async()=>{
    const lines:string[]=[],writes:Buffer[]=[],stream=new Duplex({read(){},write(chunk,_encoding,done){writes.push(Buffer.from(chunk));done();}});
    const named=new ComputerUseMainLink(stream,15,()=>true,line=>lines.push(line),40,'primary');
    await expect(named.request({operation:'press'})).rejects.toMatchObject({code:'outcome-unknown'});
    expect(lines[0]).toEndWith(` late reply awaited after 0 replies operation=input phase=write-callback link=primary boot=${SIDECAR_BOOT_ID}`);
    await new Promise(r=>setTimeout(r,60));
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^\[ComputerUseMainLink\] \d{4}-\d\d-\d\dT[\d:.]+Z closed outcome-unknown after 0 replies operation=input phase=write-callback link=primary boot=[0-9a-f-]{36}$/);
    const reserve=new ComputerUseMainLink(new Duplex({read(){},write(_c,_e,done){done();}}),1000,()=>false,line=>lines.push(line),40,'reserve');
    expect(reserve.verifiedMain).toBe(false);
    expect(lines[2]).toEndWith(` closed main-changed after 0 replies link=reserve boot=${SIDECAR_BOOT_ID}`);
    const unnamed=new ComputerUseMainLink(new Duplex({read(){},write(_c,_e,done){done();}}),1000,()=>false,line=>lines.push(line));
    expect(unnamed.verifiedMain).toBe(false);
    expect(lines[3]).toEndWith(' closed main-changed after 0 replies');
  });
  test('the sidecar names its run, build, parent and inherited links in its first log line',()=>{
    expect(SIDECAR_BOOT_ID).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    const now=new Date('2026-12-06T05:10:00.123Z');
    expect(sidecarBootLine(now,{pid:4242,build:3771,parentPid:4100,mainLinks:['primary','reserve']}))
      .toBe(`[Sidecar] 2026-12-06T05:10:00.123Z boot=${SIDECAR_BOOT_ID} pid=4242 build=3771 parentPid=4100 mainLink=primary,reserve`);
    expect(sidecarBootLine(now,{pid:4242,build:0,parentPid:null,mainLinks:[]}))
      .toBe(`[Sidecar] 2026-12-06T05:10:00.123Z boot=${SIDECAR_BOOT_ID} pid=4242 build=0 parentPid=none mainLink=none`);
    // Only the installed app's sidecar writes it (its stdout is logs/api-sidecar.log), right after the parent pid is read.
    const server=readFileSync(new URL('../api-server.ts',import.meta.url),'utf8');
    const parent=server.indexOf('const EMBEDDED_PARENT_PID = Number(process.env.PORTMGR_PARENT_PID);');
    const boot=server.indexOf('if (IS_BUNDLED_API_SIDECAR) console.log(sidecarBootLine(new Date(), {');
    expect(parent).toBeGreaterThan(0);expect(boot).toBeGreaterThan(parent);expect(boot-parent).toBeLessThan(400);
    expect(server).toContain("mainLinks: [...inheritedMainLinkNames, ...(inheritedWindowsCommunityMainLink ? ['windows-pipe'] : [])],");
    const link=readFileSync(new URL('../src/computerUseMainLink.ts',import.meta.url),'utf8');
    expect(link).toContain("()=>native.verifiedMain(primary),undefined,undefined,'primary');");
    expect(link).toContain("()=>verify(reserve),undefined,undefined,'reserve');");
  });
  test('a missing reply is unknown and never retransmitted',async()=>{
    const lines:string[]=[],writes:Buffer[]=[],stream=new Duplex({read(){},write(chunk,_encoding,done){writes.push(Buffer.from(chunk));done();}});
    const link=new ComputerUseMainLink(stream,15,undefined,line=>lines.push(line),40);
    await expect(link.request({operation:'press'})).rejects.toMatchObject({code:'outcome-unknown',notDispatched:false});
    expect(writes).toHaveLength(1);
    await expect(link.request({operation:'press'},{queueTimeoutMs:5})).rejects.toMatchObject({notDispatched:true});
    expect(writes).toHaveLength(1);
    await new Promise(r=>setTimeout(r,60));expect(link.available).toBe(false);
    await expect(link.request({operation:'press'})).rejects.toMatchObject({notDispatched:true});
    expect(writes).toHaveLength(1);expect(lines.at(-1)).toEndWith(' closed outcome-unknown after 0 replies operation=input phase=write-callback');
  });
  test.each(['write-callback','reply-partial'] as const)('timeout diagnostics follow %s during the grace period without logging caller data',async phase=>{
    const lines:string[]=[],writes:Buffer[]=[];
    let finishWrite!:()=>void;
    const stream=new Duplex({read(){},write(chunk,_encoding,done){writes.push(Buffer.from(chunk));finishWrite=done;}});
    const link=new ComputerUseMainLink(stream,15,undefined,line=>lines.push(line),5_000);
    try{
      const pending=link.request({operation:'community-component-sign/private-path',payload:'secret payload'});
      await expect(pending).rejects.toMatchObject({code:'outcome-unknown',notDispatched:false});
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^\[ComputerUseMainLink\] [\dT:.Z-]+ late reply awaited after 0 replies operation=unknown phase=write-pending$/);
      if(phase==='reply-partial'){
        stream.push(Buffer.from([0,0]));
        await new Promise(resolve=>setImmediate(resolve));
      }
      finishWrite();
      stream.push(null);
      await new Promise(resolve=>setImmediate(resolve));
      expect(lines).toHaveLength(2);
      expect(lines[1]!.replace(/^\[ComputerUseMainLink\] [\dT:.Z-]+ /,'')).toBe(
        `closed parent-ended after 0 replies operation=unknown phase=${phase}`);
      expect(writes).toHaveLength(1);
    }finally{link.dispose();}
  });
  test('close diagnostics identify the serialized operation and ignore a previous write callback',async()=>{
    const lines:string[]=[],writes:Buffer[]=[],callbacks:Array<()=>void>=[];
    const stream=new Duplex({read(){},write(chunk,_encoding,done){writes.push(Buffer.from(chunk));callbacks.push(done);}});
    const link=new ComputerUseMainLink(stream,1_000,undefined,line=>lines.push(line));
    try{
      const first=link.request({operation:'press'});
      const request={operation:'community-component-context',payload:'private argument'};
      const next=link.request(request).catch(error=>error);
      request.operation='status';
      const id=JSON.parse(writes[0]!.subarray(4).toString()).id;
      const body=Buffer.from(JSON.stringify({version:1,id,response:{success:true}}));
      const header=Buffer.alloc(4);header.writeUInt32BE(body.length);
      stream.push(Buffer.concat([header,body]));await first;
      expect(lines).toHaveLength(0);
      callbacks[0]!();
      await new Promise(resolve=>setImmediate(resolve));
      expect(writes).toHaveLength(2);
      stream.push(null);
      expect(await next).toMatchObject({code:'parent-ended',notDispatched:false});
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^\[ComputerUseMainLink\] [\dT:.Z-]+ closed parent-ended after 1 replies operation=community-component-context phase=write-pending$/);
      callbacks[1]!();
    }finally{link.dispose();}
  });
  // 2026-11-19: one Main reply later than 10 s closed the only inherited channel for good. Every phone receiver then
  // said NATIVE_MAIN_REQUIRED for 17 hours (last `ready` 11-18 11:44Z, `closed outcome-unknown after 201614 replies`
  // at 11:47Z), so the phone's requests to this Mac timed out until the app was restarted.
  test('a late reply to a timed-out request is discarded and the channel carries the next request',async()=>{
    const lines:string[]=[],f=(()=>{const writes:Buffer[]=[];const stream=new Duplex({read(){},write(chunk,_encoding,done){writes.push(Buffer.from(chunk));done();}});
      return {writes,stream,link:new ComputerUseMainLink(stream,15,()=>true,line=>lines.push(line),5_000)};})();
    const frame=(index:number,response:unknown)=>{const id=JSON.parse(f.writes[index]!.subarray(4).toString()).id;
      const body=Buffer.from(JSON.stringify({version:1,id,response})),h=Buffer.alloc(4);h.writeUInt32BE(body.length);return Buffer.concat([h,body]);};
    try{
      await expect(f.link.request({operation:'community-component-context'})).rejects.toMatchObject({code:'outcome-unknown',notDispatched:false});
      // Admitted while the late reply is outstanding: it waits, unwritten.
      const next=f.link.request({operation:'community-component-context'},{queueTimeoutMs:2_000});
      await new Promise(r=>setImmediate(r));expect(f.writes).toHaveLength(1);expect(f.link.verifiedMain).toBe(true);
      f.stream.push(frame(0,{late:true}));
      await new Promise(r=>setImmediate(r));expect(f.writes).toHaveLength(2);
      f.stream.push(frame(1,{fresh:true}));expect(await next).toEqual({fresh:true});
      expect(f.link.available).toBe(true);
      // The timed-out operation was never written again.
      expect(f.writes.map(w=>JSON.parse(w.subarray(4).toString()).id)).toHaveLength(new Set(f.writes.map(w=>JSON.parse(w.subarray(4).toString()).id)).size);
      expect(lines.some(l=>l.includes(' closed '))).toBe(false);
    }finally{f.link.dispose();}
  });
  test('while a late reply is awaited, any other frame still destroys the channel',async()=>{
    const writes:Buffer[]=[],stream=new Duplex({read(){},write(chunk,_encoding,done){writes.push(Buffer.from(chunk));done();}});
    const link=new ComputerUseMainLink(stream,15,undefined,()=>{},5_000);
    await expect(link.request({operation:'press'})).rejects.toMatchObject({code:'outcome-unknown'});
    const body=Buffer.from(JSON.stringify({version:1,id:'wrong',response:{ok:true}})),h=Buffer.alloc(4);h.writeUInt32BE(body.length);
    stream.push(Buffer.concat([h,body]));await new Promise(r=>setImmediate(r));expect(link.available).toBe(false);
  });
  test.each(['wrong-id','oversize','trailing-frame','invalid-utf8','extra-authority','unsolicited'] as const)('%s destroys the channel without a replay',async kind=>{
    const f=fixture();
    if(kind==='unsolicited'){f.stream.push(Buffer.from([0]));await new Promise(r=>setImmediate(r));expect(f.link.available).toBe(false);return;}
    const pending=f.link.request({operation:'press'});let bytes:Buffer;
    if(kind==='oversize'){bytes=Buffer.alloc(4);bytes.writeUInt32BE(524289);}
    else if(kind==='trailing-frame'){bytes=Buffer.concat([f.reply(),Buffer.from([0])]);}
    else {
      let body=Buffer.from(JSON.stringify({version:1,id:kind==='wrong-id'?'wrong':f.envelope().id,response:{ok:true},...(kind==='extra-authority'?{surface:'management'}:{})}));
      if(kind==='invalid-utf8')body=Buffer.concat([body.subarray(0,body.length-2),Buffer.from([0xff]),body.subarray(body.length-2)]);
      const header=Buffer.alloc(4);header.writeUInt32BE(body.length);bytes=Buffer.concat([header,body]);
    }
    f.stream.push(bytes);await expect(pending).rejects.toMatchObject({notDispatched:false});expect(f.writes).toHaveLength(1);expect(f.link.available).toBe(false);
  });
  test.skipIf(process.platform!=='darwin')('an unverified inherited socket is closed before a provider child starts',()=>{
    const deadline=performance.now()+25_000;
    const remaining=()=>Math.max(1,Math.floor(deadline-performance.now()));
    const module=fileURLToPath(new URL('../src/computerUseMainLink.ts',import.meta.url));
    const root=fileURLToPath(new URL('../',import.meta.url)),directory=mkdtempSync(join(tmpdir(),'agentstoz-private-link-'));
    const binary=join(directory,'probe'),entry=join(directory,'probe.ts');
    const controller=fileURLToPath(new URL('./fixtures/main-link-controller.py',import.meta.url));
    try {
    writeFileSync(entry,`import{inheritedComputerUseMainLink as link,inheritedCommunityIdentityMainLink as identityLink}from ${JSON.stringify(module)};
      import{readSync,writeSync}from'node:fs';
      if(link?.verifiedMain||identityLink?.verifiedMain)throw Error('an unverified Python parent must not become Main');
      writeSync(1,'IMPORT_READY\\n');
      const ack=Buffer.alloc(9);let received=0;while(received<ack.length){const n=readSync(0,ack,received,ack.length-received,null);if(!n)throw Error('missing parent acknowledgement');received+=n;}
      if(ack.toString()!=='PROVIDER\\n')throw Error('invalid parent acknowledgement');
      writeSync(1,'PROVIDER_STARTED\\n');
      const raw=process.argv.at(-1);
      const child=Bun.spawnSync(['python3','-c','import os,sys;\\ntry: os.fstat(int(sys.argv[1])); print("inherited")\\nexcept OSError: print("closed")',raw],{stdout:'pipe',stderr:'pipe'});
      if(child.exitCode!==0)throw Error(new TextDecoder().decode(child.stderr));
      let response=null,notDispatched=null;try{response=link?await link.request({operation:'status'}):null;}catch(error){notDispatched=error.notDispatched;}
      console.log(JSON.stringify({prepared:link?.available??false,verifiedMain:link?.verifiedMain??false,envRemoved:process.env.PORTMGR_COMPUTER_USE_FD===undefined&&process.env.PORTMGR_COMMUNITY_IDENTITY_FD===undefined,grandchild:new TextDecoder().decode(child.stdout).trim(),response,notDispatched}));link?.dispose();`);
    const built=spawnSync('/usr/bin/clang',['-std=c11','-O2','-Wall','-Wextra','-Werror','-bundle','-undefined','dynamic_lookup','-framework','Security','-framework','CoreFoundation','-lbsm','-I',join(root,'node_modules/node-api-headers/include'),join(root,'src-tauri/native/computer-use/PrivateLink/addon.c'),'-o',join(directory,'agentstoz-api-sidecar-control-link.node')],{encoding:'utf8',timeout:remaining()});
    expect(built.status,built.stderr).toBe(0);
    const compiled=spawnSync(process.execPath,['build','--compile',entry,'--outfile',binary],{encoding:'utf8',timeout:Math.min(15000,remaining())});
    expect(compiled.status,compiled.stderr).toBe(0);
    // A six-second cold-start delay exceeds the old socket timer while remaining inside the unchanged total.
    const run=spawnSync('python3',[controller,binary,'bundled-with-reserve',String(remaining()-250),'6000'],{encoding:'utf8',timeout:remaining()});
    expect(run.status,run.stderr).toBe(0);
    const observed=JSON.parse(run.stdout.trim());
    expect(observed.result).toEqual({prepared:false,verifiedMain:false,envRemoved:true,grandchild:'closed',response:null,notDispatched:true});
    expect(observed.trace).toEqual(['import-ready','socket-eof','reserve-eof','parent-ack','provider-started','result']);
    expect(observed.startupMs).toBeGreaterThanOrEqual(6000);
    // The never-verified link says so once, with no reply carried; the unsupported build never had a link.
    // The inherited link names itself and this run (C2): `... link=primary boot=<run id>`.
    expect(observed.diagnostics).toEqual(['prepare process-path','prepare-reserve process-path','closed main-changed after 0 replies link=primary']);
    const unsupported=spawnSync('python3',[controller,binary,'unsupported',String(remaining()-250),'0'],{encoding:'utf8',timeout:remaining()});
    expect(unsupported.status,unsupported.stderr).toBe(0);
    const unsupportedObserved=JSON.parse(unsupported.stdout.trim());
    expect(unsupportedObserved.result).toEqual({prepared:false,verifiedMain:false,envRemoved:true,grandchild:'closed',response:null,notDispatched:null});
    expect(unsupportedObserved.trace).toEqual(['import-ready','socket-eof','parent-ack','provider-started','result']);
    expect(unsupportedObserved.diagnostics).toEqual([]);
    expect(performance.now()).toBeLessThan(deadline);
    }finally{rmSync(directory,{recursive:true,force:true});}
  },25000);

  test.skipIf(process.platform!=='darwin')('the software parent refuses missing readiness, early provider output and request frames',()=>{
    const directory=mkdtempSync(join(tmpdir(),'agentstoz-link-gate-negative-'));
    const controller=fileURLToPath(new URL('./fixtures/main-link-controller.py',import.meta.url));
    const cases=[
      {name:'missing-ready',body:`os.close(fd);print('PROVIDER_STARTED',flush=True)`,reason:'expected import-ready'},
      {name:'provider-before-ack',body:`os.close(fd);os.write(1,b'IMPORT_READY\\nPROVIDER_STARTED\\n');sys.stdin.buffer.read(9)`,reason:'provider output preceded parent acknowledgement'},
      {name:'request-frame',body:`os.write(1,b'IMPORT_READY\\n');os.write(fd,b'x');sys.stdin.buffer.read(9)`,reason:'unverified parent received a request frame'},
    ];
    try{
      for(const scenario of cases){
        const binary=join(directory,scenario.name);
        writeFileSync(binary,`#!/usr/bin/python3\nimport os,sys\nfd=int(sys.argv[-1])\n${scenario.body}\n`,{mode:0o700});
        const run=spawnSync('python3',[controller,binary,'bundled','2000','0'],{encoding:'utf8',timeout:3000});
        expect(run.status,scenario.name).toBe(1);expect(run.stderr).toContain(scenario.reason);expect(run.stdout).toBe('');
      }
    }finally{rmSync(directory,{recursive:true,force:true});}
  },10000);
});
