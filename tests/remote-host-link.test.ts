import {afterEach,describe,expect,test} from 'bun:test';
import {mkdtempSync,chmodSync,writeFileSync,rmSync,realpathSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AiTerminalService} from '../src/aiTerminalService';
import {createAiTerminalRemoteGateway} from '../src/aiTerminalRemoteGateway';
import type {RemoteControlGateway} from '../src/remoteControlCore';
import type {AiTerminalRequest} from '../src/aiTerminalProtocol';
import {resolveVerifiedRemoteTargetAuthorities,type RemoteTargetDirectory} from '../src/remoteControlTargetAuthorities';
import {terminalRelayHarness} from './fixtures/terminalRelayHarness';
import type {PageActivity} from '../src/pageSuspension';
import {
  describeHostLink, freshMedian, HostLinkRecorder, hostGlyph, isLinkProbeRequest, LINK_SAMPLE_FRESH_MS, LINK_SAMPLE_LIMIT,
  linkAge, linkDuration, NO_LINK_SAMPLES, type HostLinkSamples,
} from '../src/remoteHostLink';

/**
 * wr-hosts (2026-12-01): the phone shows each paired Mac's glyph and an honest link — the measured round trip of reads it
 * already makes, the relay leg, the last-seen age — and offline says offline. The measurement adds no relay call.
 */
const NOW = Date.parse('2026-12-01T09:00:00Z');
const iso = (ago: number) => new Date(NOW - ago).toISOString();
const samples = (mac: [number, number][], relay: [number, number][] = []): HostLinkSamples =>
  ({mac: mac.map(([ms, ago]) => ({ms, at: NOW - ago})), relay: relay.map(([ms, ago]) => ({ms, at: NOW - ago}))});

describe('describeHostLink — what the chip and the row say', () => {
  test('a measured Mac: its round trip, the relay leg, the path and the last signal', () => {
    const view = describeHostLink({reach: 'ready', hostLastSeenAt: iso(3_000), samples: samples([[1_200, 10_000]], [[140, 2_000]]), now: NOW});
    expect(view.quality).toBe('good');
    expect(view.short).toBe('왕복 1.2초');
    expect(view.detail).toBe('인터넷 중계 · 왕복 1.2초(빠름, 10초 전 측정) · 중계 140ms · 마지막 신호 방금');
    expect(view.path).toBe('relay');
    expect(view.macMs).toBe(1_200);
    expect(view.relayMs).toBe(140);
  });
  test('quality bands: ≤2.5 s fast, ≤6 s fair, slower is slow (a dormant Mac\'s first answer)', () => {
    const q = (ms: number) => describeHostLink({reach: 'ready', hostLastSeenAt: iso(1_000), samples: samples([[ms, 1_000]]), now: NOW}).quality;
    expect(q(2_500)).toBe('good');
    expect(q(2_501)).toBe('fair');
    expect(q(6_000)).toBe('fair');
    expect(q(11_800)).toBe('slow');
  });
  test('the median of fresh samples: one slow outlier does not repaint the chip; stale samples do not count', () => {
    const view = describeHostLink({reach: 'ready', hostLastSeenAt: iso(1_000),
      samples: samples([[900, LINK_SAMPLE_FRESH_MS + 60_000], [1_100, 50_000], [11_000, 40_000], [1_300, 30_000]]), now: NOW});
    expect(view.macMs).toBe(1_300);
    expect(view.quality).toBe('good');
  });
  test('no fresh sample: 「측정 전」, never a guessed number', () => {
    const view = describeHostLink({reach: 'ready', hostLastSeenAt: iso(4_000), samples: samples([[900, LINK_SAMPLE_FRESH_MS + 1]], [[200, 1_000]]), now: NOW});
    expect(view.quality).toBe('unmeasured');
    expect(view.short).toBe('측정 전');
    expect(view.macMs).toBeNull();
    expect(view.detail).toBe('인터넷 중계 · 왕복 측정 전 · 중계 200ms · 마지막 신호 방금');
  });
  test('offline says offline, with when it was last heard — even when an old fast sample exists', () => {
    const view = describeHostLink({reach: 'long-quiet', hostLastSeenAt: iso(12 * 60_000), samples: samples([[800, 60_000]], [[150, 1_000]]), now: NOW});
    expect(view.quality).toBe('offline');
    expect(view.short).toBe('오프라인');
    expect(view.macMs).toBeNull();
    expect(view.detail).toBe('오프라인 · 마지막 신호 12분 전 · 중계 150ms(이 휴대폰 쪽)');
  });
  test('a Mac quiet for a minute: 「응답 없음」, not a round trip', () => {
    const view = describeHostLink({reach: 'quiet', hostLastSeenAt: iso(90_000), samples: samples([[800, 100_000]]), now: NOW});
    expect(view.quality).toBe('quiet');
    expect(view.short).toBe('응답 없음');
    expect(view.detail).toContain('마지막 신호 1분 전');
  });
  test('this phone offline or cut from the relay: it cannot measure, and says why (not the Mac)', () => {
    const off = describeHostLink({reach: 'phone-offline', hostLastSeenAt: iso(30_000), samples: samples([[800, 5_000]]), now: NOW});
    expect(off.quality).toBe('phone-offline');
    expect(off.short).toBe('측정 불가');
    expect(off.detail).toMatch(/^이 휴대폰이 오프라인이라/);
    expect(off.macMs).toBeNull();
    expect(describeHostLink({reach: 'relay-unreachable', hostLastSeenAt: null, samples: NO_LINK_SAMPLES, now: NOW}).detail).toMatch(/중계 서버에 닿지 않아/);
  });
  // Review 2026-12-08: Face ID due on a Screen-registered Mac. Its reads are refused on this phone, so the stamp is frozen: the
  // chip says what is needed and never a silent or offline Mac, nor a round trip measured before the pause.
  // 2026-12-12: locked is paused and resumable — the chip says so, in the same words as the header (SCREEN_REAUTH_STATE_LABEL).
  test('a Mac waiting for Face ID: 「잠겨 있음 · 이어 열기」, no number, not 「응답 없음」 or 「오프라인」', async () => {
    const view = describeHostLink({reach: 'reauth', hostLastSeenAt: iso(12 * 60_000), samples: samples([[800, 5_000]], [[150, 5_000]]), now: NOW});
    expect(view.quality).toBe('unmeasured');
    expect(view.short).toBe('잠겨 있음 · 이어 열기');
    expect(view.short).toBe((await import('../src/remoteConnectionState')).SCREEN_REAUTH_STATE_LABEL);
    expect(view.macMs).toBeNull();
    expect(view.relayMs).toBeNull();
    expect(view.detail).toMatch(/^생체 인증으로 이어 열면 측정합니다/);
    expect(view.detail).not.toMatch(/응답 없음|오프라인|절전/);
  });
  test('a session that is not online uses its own state word', () => {
    expect(describeHostLink({reach: 'not-online', stateLabel: '종료됨', hostLastSeenAt: null, samples: NO_LINK_SAMPLES, now: NOW}))
      .toMatchObject({quality: 'offline', short: '종료됨'});
    expect(describeHostLink({reach: 'not-online', stateLabel: '연결 중', hostLastSeenAt: null, samples: NO_LINK_SAMPLES, now: NOW}).quality).toBe('unmeasured');
  });
});

describe('pieces', () => {
  test('durations and ages', () => {
    expect(linkDuration(85)).toBe('85ms');
    expect(linkDuration(1_234)).toBe('1.2초');
    expect(linkDuration(11_600)).toBe('12초');
    expect(linkAge(2_000)).toBe('방금');
    expect(linkAge(42_000)).toBe('42초 전');
    expect(linkAge(3 * 3_600_000)).toBe('3시간 전');
    expect(linkAge(50 * 3_600_000)).toBe('2일 전');
  });
  test('only cheap reads answered at once are samples', () => {
    expect(isLinkProbeRequest({operation: 'list'})).toBe(true);
    expect(isLinkProbeRequest({operation: 'activity', waitMs: 0})).toBe(true);
    expect(isLinkProbeRequest({operation: 'activity', waitMs: 25_000})).toBe(false);
    for (const operation of ['read', 'input', 'start', 'submission', 'workspace', 'resize']) expect(isLinkProbeRequest({operation})).toBe(false);
    expect(isLinkProbeRequest({operation: 'workspace', workspace: {action: 'agents.list'}})).toBe(true);
    expect(isLinkProbeRequest({operation: 'workspace', workspace: {action: 'workroom.status'}})).toBe(true);
    for (const action of ['agents.open', 'tester.start', 'usage.weekly', 'community.status', 'history.restart']) expect(isLinkProbeRequest({operation: 'workspace', workspace: {action}})).toBe(false);
  });
  test('the recorder keeps the last few, drops nonsense, and forgets on reset', () => {
    const r = new HostLinkRecorder();
    for (let i = 0; i < LINK_SAMPLE_LIMIT + 3; i++) r.recordMac(100 + i, NOW + i);
    r.recordMac(Number.NaN, NOW); r.recordMac(-5, NOW); r.recordRelay(90.6, NOW);
    expect(r.samples().mac.map(s => s.ms)).toEqual([103, 104, 105, 106, 107]);
    expect(r.samples().relay).toEqual([{ms: 91, at: NOW}]);
    r.reset();
    expect(r.samples()).toEqual({mac: [], relay: []});
  });
  test('freshMedian picks the latest time of the fresh set', () => {
    expect(freshMedian([{ms: 3, at: NOW - 10}, {ms: 1, at: NOW - 5}, {ms: 2, at: NOW - 20}], NOW)).toEqual({ms: 2, at: NOW - 5});
    expect(freshMedian([], NOW)).toBeNull();
  });
  test('glyphs from what the Mac calls itself', () => {
    expect(hostGlyph('관리의 MacBook Pro')).toBe('laptop');
    expect(hostGlyph('사무실 iMac')).toBe('desktop');
    expect(hostGlyph('Mac mini')).toBe('compact');
    expect(hostGlyph('Mac Studio')).toBe('compact');
    expect(hostGlyph('2호 Windows')).toBe('pc');
    expect(hostGlyph('아젠투지 1호')).toBe('computer');
  });
});

// The controller measures inside its own request path: no extra relay call, cheap reads only, nothing forwarded.
const disposals:(()=>Promise<unknown>)[]=[];
afterEach(async()=>{for(const f of disposals.splice(0).reverse())await f();});
const request=(r:Record<string,unknown>):AiTerminalRequest=>({...r,requestId:crypto.randomUUID()}) as AiTerminalRequest;
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'host-link-')),cli=join(dir,'cli');
  writeFileSync(cli,'#!/bin/sh\nwhile IFS= read -r line; do :; done\n');chmodSync(cli,0o755);
  const service=new AiTerminalService({resolveTarget:async id=>{if(id!=='project-runtime-123')throw new Error('unregistered');return{cwd:dir}},executable:()=>cli});
  disposals.push(async()=>{await service.shutdown();rmSync(dir,{recursive:true,force:true})});
  const gateway:RemoteControlGateway={listRegisteredProjects:()=>[{internalId:'private-project',name:'Fixture project',port:null,command:null,kind:'main',folderPath:dir,status:'unknown',actions:['folder.open']}],executeRegisteredProjectAction:()=>{}};
  const directory=(path:string):RemoteTargetDirectory=>{try{const canonical=realpathSync(path),info=statSync(canonical);return info.isDirectory()?{status:'found',path:canonical,dev:info.dev,ino:info.ino}:{status:'missing'};}catch{return{status:'unknown'};}};
  const remote=createAiTerminalRemoteGateway({service,active:()=>true,resolve:async bindings=>resolveVerifiedRemoteTargetAuthorities(bindings,[{targetId:'project-runtime-123',cwd:dir}],directory,(a,b)=>a.path===b.path&&a.dev===b.dev&&a.ino===b.ino)});
  return{service,gateway,remote};
}
const ptyDescribe=process.platform==='win32'?describe.skip:describe;
ptyDescribe('relay controller link samples',()=>{
  async function connected(options:{pageActivity?:()=>PageActivity;forward?:(device:string)=>void}={}){
    // A clock that only moves when the relay is called: each receive costs 400 ms, each status 120 ms, each send 50 ms.
    let t=NOW;
    const f=fixture();
    // A request for another device: this harness answers it as that device would (the forwarding itself is not under test).
    const remote:typeof f.remote=(req,bindings,owner,active,device)=>{if(device)options.forward?.(device);return f.remote(req,bindings,owner,active);};
    const h=await terminalRelayHarness(f.gateway,remote,{now:()=>t,...(options.pageActivity?{pageActivity:options.pageActivity}:{})});disposals.push(async()=>{await h.host.disable()});
    const calls={status:0,send:0,receive:0,ack:0};
    const tr=h.phoneTransport as unknown as Record<string,(...a:unknown[])=>Promise<unknown>>;
    const wrap=(name:string,key:keyof typeof calls,ms:number)=>{const base=tr[name]!.bind(tr);tr[name]=async(...a:unknown[])=>{calls[key]++;const r=await base(...a);t+=ms;return r;};};
    wrap('status','status',120);wrap('sendEnvelope','send',50);wrap('receiveEnvelopes','receive',400);wrap('acknowledge','ack',0);
    await h.connect();f.service.setRemoteAccess(h.owner,true);
    return{h,calls,clock:{get:()=>t,advance:(ms:number)=>{t+=ms;}}};
  }
  test('a list is a Mac sample; reading the samples calls nothing; the relay leg comes from status reads already made',async()=>{
    const {h,calls}=await connected();
    expect(h.controller.linkSamples().relay.length).toBeGreaterThan(0);
    expect(h.controller.linkSamples().relay.at(-1)!.ms).toBe(120);
    const before={...calls};
    await h.controller.sendTerminal(request({operation:'list'}));
    const perList={status:calls.status-before.status,send:calls.send-before.send,receive:calls.receive-before.receive};
    const mac=h.controller.linkSamples().mac;
    expect(mac.length).toBe(1);
    // send (50) + every receive up to the answer (400 each), measured by the same clock — the time the person waits.
    expect(mac[0]!.ms).toBe(50+400*perList.receive);
    // Reading the samples makes no relay call.
    const frozen={...calls};
    for(let i=0;i<5;i++)h.controller.linkSamples();
    expect(calls).toEqual(frozen);
    // A second list makes the same relay calls as the first (a consistency check within this build; that the measurement
    // adds no transport call at all rests on the diff — no new call site — and the read counts in remote-host-link.e2e.mjs).
    const b2={...calls};
    await h.controller.sendTerminal(request({operation:'list'}));
    expect({status:calls.status-b2.status,send:calls.send-b2.send,receive:calls.receive-b2.receive}).toEqual(perList);
    expect(h.controller.linkSamples().mac.length).toBe(2);
  },15000);
  test('work answered by the Mac is not a sample: start, input, read and close all succeed and none is recorded',async()=>{
    const {h}=await connected();
    const target=h.controller.status().projects.find(p=>p.name==='Fixture project')!;
    const started=await h.controller.sendTerminal(request({operation:'start',targetId:target.controlId,agent:'codex',cols:80,rows:24}));
    expect(started.session?.id).toBeTruthy();
    const id=started.session!.id;
    expect((await h.controller.sendTerminal(request({operation:'input',sessionId:id,data:'x'}))).session?.id).toBe(id);
    await h.controller.sendTerminal(request({operation:'read',sessionId:id,after:0}));
    await h.controller.sendTerminal(request({operation:'close',sessionId:id}));
    expect(h.controller.linkSamples().mac).toEqual([]);
    // The same session's probe still counts — the gate is the request kind, not the session.
    await h.controller.sendTerminal(request({operation:'list'}));
    expect(h.controller.linkSamples().mac.length).toBe(1);
  },15000);
  test('a cheap read forwarded to another device is answered and still not a sample (its time is that device\'s)',async()=>{
    const forwarded:string[]=[];
    const {h}=await connected({forward:device=>forwarded.push(device)});
    const listed=await h.controller.sendTerminal(request({operation:'list'}),'0123456789abcdef');
    expect(listed.sessions).toEqual([]);
    expect(forwarded).toEqual(['0123456789abcdef']);
    expect(h.controller.linkSamples().mac).toEqual([]);
  },15000);
  test('a read that spans the page going to the background is not a sample — its time is the time away',async()=>{
    let activity={hidden:false,hides:0};
    const {h,clock}=await connected({pageActivity:()=>activity});
    // Settle on this session's path first (its first sample starts the session's set), then count from there. An approved
    // session reads the status only every 5 s (S7) and a reused status is no sample, so each refresh here that must really
    // read moves the clock past that window first.
    clock.advance(5_000);
    await h.controller.refresh();
    const relayBefore=h.controller.linkSamples().relay.length;
    expect(relayBefore).toBeGreaterThan(0);
    // The phone is locked while this list is in flight; it finishes once the page is back in front.
    const tr=h.phoneTransport as unknown as Record<string,(...a:unknown[])=>Promise<unknown>>;
    const receive=tr.receiveEnvelopes!;
    let suspendOnce=true;
    tr.receiveEnvelopes=async(...a:unknown[])=>{if(suspendOnce){suspendOnce=false;activity={hidden:false,hides:activity.hides+1};}return receive(...a);};
    await h.controller.sendTerminal(request({operation:'list'}));
    expect(h.controller.linkSamples().mac).toEqual([]);
    // A status read that spans a hide is not a relay sample either.
    clock.advance(5_000);
    const st=tr.status!;
    tr.status=async(...a:unknown[])=>{activity={hidden:false,hides:activity.hides+1};return st(...a);};
    await h.controller.refresh();
    expect(h.controller.linkSamples().relay.length).toBe(relayBefore);
    tr.status=st;
    // Back in front for the whole call: measured again.
    await h.controller.sendTerminal(request({operation:'list'}));
    expect(h.controller.linkSamples().mac.length).toBe(1);
    clock.advance(5_000);
    await h.controller.refresh();
    expect(h.controller.linkSamples().relay.length).toBe(relayBefore+1);
  },15000);
  test('a read that starts while the page is hidden is not a sample',async()=>{
    let activity={hidden:true,hides:1};
    const {h}=await connected({pageActivity:()=>activity});
    const relay=h.controller.linkSamples().relay.length;
    await h.controller.sendTerminal(request({operation:'list'}));
    expect(h.controller.linkSamples().mac).toEqual([]);
    expect(h.controller.linkSamples().relay.length).toBe(relay);
    activity={hidden:false,hides:1};
    await h.controller.sendTerminal(request({operation:'list'}));
    expect(h.controller.linkSamples().mac.length).toBe(1);
  },15000);
  test('a closed session forgets what its path measured',async()=>{
    const {h}=await connected();
    await h.controller.sendTerminal(request({operation:'list'}));
    expect(h.controller.linkSamples().mac.length).toBe(1);
    await h.controller.revoke();
    expect(h.controller.status().state).not.toBe('online');
    expect(h.controller.linkSamples()).toEqual({mac:[],relay:[]});
  },15000);
});
