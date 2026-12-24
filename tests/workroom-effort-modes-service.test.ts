import {afterEach,expect,test} from 'bun:test';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {AiTerminalService,type AiTerminalDependencies} from '../src/aiTerminalService';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';
import {createWorkroomEffortSetting} from '../src/workroomEffortSetting';
import {submitWorkroomDraft} from '../src/workroomSubmissionClient';
import type {EffortRuntimeControl} from '../src/workroomEffortRuntime';
import type {WorkroomEffortLevel} from '../src/workroomEffortPolicy';
import {WORKROOM_EFFORT_RAISE_SETTING_FILE,createWorkroomEffortRaiseSetting} from '../src/workroomEffortRaiseSetting';
import {workroomEffortAdviceText,workroomEffortBadgeText,workroomEffortRaiseHeldText} from '../src/workroomEffortView';
const cleanup:(()=>Promise<unknown>)[]=[];afterEach(async()=>{for(const c of cleanup.splice(0).reverse())await c();});
function fixture(runtime?: (c: EffortRuntimeControl) => Promise<'applied' | 'unsupported'>,jevEffort?:AiTerminalDependencies['jevEffort']){
 const root=mkdtempSync(join(tmpdir(),'effort-modes-service-')),store=new WorkroomConversationJournal(root),setting=createWorkroomEffortSetting(root);
 const writes:string[]=[],controls:string[]=[],launches:string[][]=[];let bindingCwd=root,active=true,fail=false,frame:(s:string)=>void=()=>{};
 const service=new AiTerminalService({submissions:()=>store,effortAuto:setting,jevEffort,resolveTarget:async()=>({cwd:bindingCwd}),executable:()=>'/fixture/codex',codexEffortModel:()=>({ok:true,model:'gpt-6.1-sol',allowed:['low','medium','high']}),activitySampler:false,
 effortRuntimeSupport:()=>({claudeSessionPicker:true,codexDefaultKeys:true}),effortRuntime:async(c:EffortRuntimeControl)=>{controls.push(c.level);if(runtime)return runtime(c);if(fail)throw Error('확인하지 못했습니다');if(!c.active())throw Error('revoked');await c.write('native-effort:'+c.level);return 'applied';},
 spawn:(args,options:any)=>{launches.push(args);let exit!:(n:number)=>void;const exited=new Promise<number>(r=>{exit=r;});frame=s=>options.terminal.data(null,new TextEncoder().encode(s));queueMicrotask(()=>frame('\x1b[2J\x1b[Hmodel: gpt-6.1-sol medium\r\n› '));return {pid:700001,exited,kill:()=>exit(143),terminal:{write:(text:string)=>{writes.push(text);if(text.startsWith('native-effort:'))frame('\x1b[2J\x1b[Hmodel: gpt-6.1-sol '+text.split(':')[1]+'\r\n› ');return Buffer.byteLength(text);},resize(){},close(){exit(0);}}} as any;}});
 cleanup.push(async()=>{await service.shutdown();store.close();rmSync(root,{recursive:true,force:true});});
 const start=async()=>{const r=await service.perform({operation:'start',requestId:crypto.randomUUID(),targetId:'project-effort-001',agent:'codex',prompt:'일반 작업을 진행해 주세요',cols:100,rows:28});await new Promise(r=>setTimeout(r,10));return r.session!;};
 const send=(sessionId:string,text:string,id=crypto.randomUUID())=>submitWorkroomDraft({id,sessionId,text:text+'\r',prepared:()=>{},request:r=>service.perform({...r,requestId:crypto.randomUUID()})});
 return {service,setting,writes,controls,launches,start,send,fail:()=>{fail=true;},moveBinding:()=>{bindingCwd=join(root,'private-project-missing');},revoke:()=>{active=false;},active:()=>active};
}
test('Jev routes the live Workroom input once before the original request is delivered',async()=>{
 const request='Find problems in the settings panel and fix the missing action.';
 let decisions=0;
 const f=fixture(undefined,async text=>{if(text!==request)return null;decisions++;return 'high';});
 const session=await f.start(),id=crypto.randomUUID();
 expect((await f.send(session.id,request,id)).state).toBe('written');
 expect(f.controls).toEqual(['high']);
 expect(f.writes.indexOf('native-effort:high')).toBeLessThan(f.writes.findIndex(text=>text.includes(request)));
 await f.send(session.id,request,id);
 expect(decisions).toBe(1);
 expect(f.writes.filter(text=>text.includes(request))).toHaveLength(1);
});

test.each([null, 2])('live Workroom reverts to the local tier when the Jev epoch changes to %s before the first native key', async nextEpoch => {
 const request = 'Find problems in the settings panel and fix the missing action.';
 let epoch: number | null = 1, decisions = 0;
 const route = Object.assign(async (text: string) => {
  if (text !== request) return null;
  decisions++;
  return 'high' as const;
 }, {activeEpoch: () => epoch});
 const f = fixture(async control => {
  if (control.level === 'high') epoch = nextEpoch;
  await control.write('native-effort:' + control.level);
  return 'applied';
 }, route);
 const session = await f.start(), id = crypto.randomUUID();
 await f.send(session.id, '오타를 고쳐줘');
 expect((await f.send(session.id, request, id)).state).toBe('written');
 await f.send(session.id, request, id);
 expect(f.controls).toEqual(['low', 'high', 'medium']);
 expect(f.writes).not.toContain('native-effort:high');
 expect(f.writes.filter(text => text.includes(request))).toHaveLength(1);
 expect(f.writes.indexOf('native-effort:medium')).toBeLessThan(f.writes.findIndex(text => text.includes(request)));
 expect(f.service.workspaceEffort({targetId: session.targetId, sessionId: session.id, effortModes: true}).session)
  .toMatchObject({level: 'medium', tier: 'medium', origin: 'runtime'});
 expect(decisions).toBe(1);
});

test('global auto changes a live Codex Workroom before the next whole request and keeps its receipt idempotent',async()=>{
 const f=fixture(),s=await f.start(),id=crypto.randomUUID();
 expect((await f.send(s.id,'권한 격리 설계를 검토해 주세요',id)).state).toBe('written');
 expect(f.controls).toEqual(['high']);expect(f.writes.indexOf('native-effort:high')).toBeLessThan(f.writes.findIndex(t=>t.includes('권한 격리')));
 await f.send(s.id,'권한 격리 설계를 검토해 주세요',id);expect(f.controls).toEqual(['high']);
 expect(f.service.workspaceEffort({targetId:s.targetId,sessionId:s.id,effortModes:true}).session).toMatchObject({mode:'auto',origin:'runtime',level:'high',seen:'high',manual:false,runtimeStatus:'applied'});
 await f.send(s.id,'오타를 고쳐줘');expect(f.controls).toEqual(['high','low']);
});
test('recommendations never pass a launch flag or a runtime control and off clears the guidance',async()=>{
 const f=fixture();f.setting.setMode!('recommend');const s=await f.start();expect(f.launches[0]!.some(x=>x.includes('model_reasoning_effort'))).toBe(false);
 await f.send(s.id,'보안 설계를 검토해줘');expect(f.controls).toEqual([]);expect(f.service.workspaceEffort({targetId:s.targetId,sessionId:s.id,effortModes:true}).session).toMatchObject({mode:'recommend',advice:{tier:'high'}});
 f.setting.setMode!('off');await f.send(s.id,'데드락을 분석해줘');expect(f.controls).toEqual([]);expect(f.service.workspaceEffort({targetId:s.targetId,sessionId:s.id,effortModes:true}).session!.advice).toBeUndefined();
});
test('an unconfirmed effort change does not send, lose or replay the user request',async()=>{
 const f=fixture(),s=await f.start();f.fail();await expect(f.send(s.id,'보안 검토')).rejects.toThrow('확인하지 못');expect(f.writes.some(t=>t.includes('보안 검토'))).toBe(false);expect(f.service.workspaceEffort({targetId:s.targetId,sessionId:s.id,effortModes:true}).session!.runtimeStatus).toBe('unconfirmed');
});
test('auto resumes on the next request after a native manual selection',async()=>{
 const f=fixture(),s=await f.start();await f.service.perform({operation:'input',requestId:crypto.randomUUID(),sessionId:s.id,data:'/model\r'});await f.send(s.id,'보안 검토');expect(f.controls).toEqual(['high']);expect(f.service.workspaceEffort({targetId:s.targetId,sessionId:s.id,effortModes:true}).session!.manual).toBe(false);f.setting.setMode!('off');await f.send(s.id,'오타 수정');expect(f.controls).toEqual(['high']);
});
test('task-thread and voice-style host submissions use the same live effort decision',async()=>{
 const f=fixture(),s=await f.start();const r=await f.service.submitHostInstruction({id:crypto.randomUUID(),sessionId:s.id,data:'동시성 레이스 컨디션을 분석해줘\r',receiptOwner:'local-thread',skipCorrections:true});expect(r.state).toBe('written');expect(f.controls).toEqual(['high']);
});

test('Esc cancels a pending automatic change while preserving the prepared whole request', async () => {
 let entered!: () => void, release!: () => void;
 const pending = new Promise<void>(r => { entered = r; }), gate = new Promise<void>(r => { release = r; });
 const f = fixture(async c => { entered(); await gate; if (!c.active()) throw Error('input changed'); await c.write('native-effort:high'); return 'applied'; });
 const s = await f.start();
 const sent = f.send(s.id, '보안 검토').then(() => null, error => error);
 await pending;
 try { await f.service.perform({operation: 'input', requestId: crypto.randomUUID(), sessionId: s.id, data: '\x1b'}); }
 finally { release(); }
 expect(await sent).toBeInstanceOf(Error);
 expect(f.writes).toContain('\x1b'); expect(f.writes.some(t => t.includes('보안 검토') || t.startsWith('native-effort:'))).toBe(false);
});

test('a project grant revoked during runtime preparation fences every native key and the request body', async () => {
 let permitted = true;
 const f = fixture(async c => { permitted = false; await c.write('native-effort:high'); return 'applied'; });
 const s = await f.start();
 await expect(f.service.submitHostInstruction({id: crypto.randomUUID(), sessionId: s.id, data: '보안 검토\r', receiptOwner: 'local-thread', active: () => true,
   validateTarget: () => { if (!permitted) throw Error('project grant revoked'); },
 })).rejects.toThrow('워크룸 입력이 변경되었습니다');
 expect(f.writes.some(t => t.includes('보안 검토') || t.startsWith('native-effort:'))).toBe(false);
});


test('runtime checkout failure preserves the request without exposing paths or filesystem errors', async () => {
 const f=fixture(async c => { f.moveBinding(); await c.write('native-effort:high'); return 'applied'; });
 const s=await f.start();let message='';
 try{await f.send(s.id,'보안 검토');}catch(error){message=(error as Error).message;}
 expect(message).toContain('작성한 요청은 유지');
 for(const privateText of ['private-project-missing','ENOENT',tmpdir()])expect(message).not.toContain(privateText);
 expect(f.writes.some(t=>t.includes('보안 검토')||t.startsWith('native-effort:'))).toBe(false);
});

test('auto never changes a level the person pinned for a team member', async () => {
 const f = fixture();
 const r = await f.service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId: 'project-effort-001', agent: 'codex', prompt: '[AgentsToZ 팀 작전 · 팀원 m1]', cols: 100, rows: 28},
  undefined, {launchModel: {model: 'gpt-6.1-sol'}, launchEffort: {pinned: 'medium'}});
 await new Promise(resolve => setTimeout(resolve, 10));
 expect(f.launches[0]!).toContain('model_reasoning_effort="medium"');
 await f.send(r.session!.id, '보안 설계를 검토해 주세요');
 expect(f.controls).toEqual([]);
 const session = f.service.workspaceEffort({targetId: r.session!.targetId, sessionId: r.session!.id, effortModes: true}).session!;
 expect(session).toMatchObject({level: 'medium', origin: 'launch'});
 expect(session.advice).toBeUndefined();
 expect(session.tier).toBeUndefined();
});

// ── 「어려운 작업은 '높음'보다 더 올리기」 at each whole request (owner decision 2026-12-12) ───────────────────────────
// The real service with a fake PTY whose screen is each CLI's own native row, and a fake runtime that «types» the level.
const TWO='RLS 정책을 바꾸는 마이그레이션에서 두 창이 동시에 저장하면 데드락이 걸려요';   // three categories → xhigh
const MOST='이 데드락 최대한 깊게 분석해줘';                                              // explicit max + one category → max
const PLAIN='두 창이 동시에 저장하면 데드락이 걸려요';                                    // high, nothing more
type RaiseAgent='codex'|'claude'|'hermes'|'agy';
function raised(options:{agent?:RaiseAgent;model?:string;level?:string;extra?:string;allowed?:WorkroomEffortLevel[];raise?:'on'|'off'|'none';env?:Record<string,string>;launchModel?:{model:string;provider?:string};
  runtime?:(c:EffortRuntimeControl,apply:()=>Promise<'applied'>)=>Promise<'applied'|'unsupported'|'unchanged'>;
  /** agy's headless /model + /effort reads (src/workroomEffortTurnEnd.ts); omitted: the real reader, which finds no `/fixture/agy`. */
  agyCatalog?:()=>Promise<import('../src/workroomEffortTurnEnd').AgyEffortCatalog|null>;
  /** The service's clock (activityClock). */
  clock?:()=>number;
  /** The whole screen instead of the CLI's usual rows (joined with CRLF). */
  rows?:(shown:{model:string;level:string})=>string[]}={}){
 const agent=options.agent??'codex';
 const root=mkdtempSync(join(tmpdir(),'effort-raise-service-')),store=new WorkroomConversationJournal(root),setting=createWorkroomEffortSetting(root);
 const raise=createWorkroomEffortRaiseSetting(join(root,'app-data'));
 if(options.raise==='on'||options.raise==='off')raise.setMode(options.raise);
 const shown={model:options.model??(agent==='claude'?'Opus 5.5':agent==='hermes'?'claude-opus-5-5':agent==='agy'?'Gemini 4 Neon':'gpt-5.6'),level:options.level??'medium',banner:true,extra:options.extra??''};
 const rule='─'.repeat(60);
 // Each CLI's own row, the way cliInfoFromScreen reads a model natively (never transcript text).
 const screen=()=>'\x1b[2J\x1b[H'+(options.rows?options.rows(shown).join('\r\n'):agent==='codex'?`${shown.model} ${shown.level}\r\n› `
  :agent==='claude'?`${shown.banner?`▝▜██████▀  ${shown.model} with ${shown.level} effort · Claude Ultra`:`◐ ${shown.level} · /effort`}\r\n${shown.extra}${rule}\r\n❯ `
  :agent==='hermes'?`✓ Reasoning effort set to '${shown.level}' (session only — add --global to persist)\r\n ⚕ ${shown.model} │ ctx -- │ 0s\r\n${rule}\r\n❯ `
  :`? for shortcuts      ${shown.model} · ${shown.level}\r\n> `);
 const writes:string[]=[],controls:{level:string;current?:string}[]=[],launches:string[][]=[];let frame:(text:string)=>void=()=>{};
 const service=new AiTerminalService({submissions:()=>store,effortAuto:setting,...(options.raise==='none'?{}:{effortRaise:raise}),...(options.agyCatalog?{agyEffortCatalog:options.agyCatalog}:{}),resolveTarget:async()=>({cwd:root}),executable:a=>`/fixture/${a}`,
  env:{HOME:root,PATH:'/usr/bin',...(options.env??{})},activitySampler:false,...(options.clock?{activityClock:options.clock}:{}),
  codexEffortModel:()=>({ok:true,model:'gpt-5.6',allowed:options.allowed??['low','medium','high','xhigh']}),
  effortRuntimeSupport:()=>({claudeSessionPicker:true,codexDefaultKeys:true}),
  effortRuntime:async(c:EffortRuntimeControl)=>{controls.push({level:c.level,current:c.current});
   const apply=async()=>{await c.write('native-effort:'+c.level);return 'applied' as const;};
   return options.runtime?options.runtime(c,apply):apply();},
  spawn:(args,spawnOptions:any)=>{launches.push(args);let exit!:(n:number)=>void;const exited=new Promise<number>(r=>{exit=r;});
   frame=text=>spawnOptions.terminal.data(null,new TextEncoder().encode(text));queueMicrotask(()=>frame(screen()));
   return {pid:700101,exited,kill:()=>exit(143),terminal:{write:(text:string)=>{writes.push(text);if(text.startsWith('native-effort:')){shown.level=text.split(':')[1]!;frame(screen());}return Buffer.byteLength(text);},resize(){},close(){exit(0);}}} as any;}});
 cleanup.push(async()=>{await service.shutdown();store.close();rmSync(root,{recursive:true,force:true});});
 const start=async()=>{
  const r=await service.perform({operation:'start',requestId:crypto.randomUUID(),targetId:'project-effort-001',agent,cols:100,rows:28},undefined,options.launchModel?{launchModel:options.launchModel}:{});
  await new Promise(resolve=>setTimeout(resolve,10));return r.session!;};
 const send=(sessionId:string,text:string)=>submitWorkroomDraft({id:crypto.randomUUID(),sessionId,text:text+'\r',prepared:()=>{},request:r=>service.perform({...r,requestId:crypto.randomUUID()})});
 const view=(s:{id:string;targetId:string})=>service.workspaceEffort({targetId:s.targetId,sessionId:s.id,effortModes:true,effortExtended:true,effortRaise:true});
 /** The person changes something in the CLI themselves: the screen redraws with it. */
 const redraw=(next:Partial<typeof shown>)=>{Object.assign(shown,next);frame(screen());return new Promise(resolve=>setTimeout(resolve,5));};
 return {service,setting,raise,raiseFile:join(root,'app-data',WORKROOM_EFFORT_RAISE_SETTING_FILE),writes,controls,launches,start,send,view,redraw};
}

test('「더 올리기」 ON (the default): a request that needs it raises a live Codex session above high, for that session only',async()=>{
 const f=raised(),s=await f.start();
 expect((await f.send(s.id,TWO)).state).toBe('written');
 expect(f.controls).toEqual([{level:'xhigh',current:'medium'}]);
 // The level was changed before the request itself was typed.
 expect(f.writes.indexOf('native-effort:xhigh')).toBeLessThan(f.writes.findIndex(text=>text.includes('RLS')));
 const view=f.view(s);
 expect(view).toMatchObject({auto:true,mode:'auto',raise:{mode:'on'},session:{tier:'high',reason:'concurrency',level:'xhigh',origin:'runtime',seen:'xhigh',runtimeStatus:'applied',
  raise:{reasons:['concurrency','security','migration'],level:'xhigh',applied:true}}});
 expect(workroomEffortBadgeText(view.session)).toContain('xhigh');
 // Asked for the most, this model lists xhigh: it is already there, nothing more is typed.
 await f.send(s.id,MOST);
 expect(f.controls).toHaveLength(1);
 expect(f.view(s).session?.raise).toEqual({reasons:['concurrency'],level:'xhigh',applied:true});
 // The next request is sized on its own: a plain high one goes back to high, a routine one to low.
 await f.send(s.id,PLAIN);
 expect(f.controls.at(-1)).toEqual({level:'high',current:'xhigh'});
 expect(f.view(s).session).toMatchObject({level:'high'});expect(f.view(s).session?.raise).toBeUndefined();
 await f.send(s.id,'오타를 꼼꼼히 고쳐줘');
 expect(f.controls.at(-1)).toEqual({level:'low',current:'high'});
 // Nothing was written to the option's file by any of it.
 expect(f.raise.read()).toEqual({mode:'on',source:'default'});
});

test('「더 올리기」: words that say not to go deep, or switch the maximum off, or only name it never raise — 「최대 에포트는 쓰지 말고」 stays at high on a model that lists max',async()=>{
 const f=raised({allowed:['low','medium','high','xhigh','max']}),s=await f.start();
 // Third review pass (2026-12-12): the name of the maximum counts only where it is asked for (`maximumNounAsked`).
 for(const text of ['RLS 정책 고치는데 최대 에포트는 쓰지 말고 간단히','do not use max effort, just fix the rls policy','깊게 볼 필요 없고 RLS 정책 한 줄만 고쳐줘',
  '데드락 고쳐줘. max effort는 끄고 해줘','fix the deadlock. turn off max effort','max effort 옵션의 레이스 컨디션 고쳐줘','데드락 고쳐줘. 심층 분석은 나중에','보안 문서를 최대한 자세히 요약해줘'])
  expect((await f.send(s.id,text)).state).toBe('written');
 expect(f.controls).toEqual([{level:'high',current:'medium'}]);
 expect(f.view(s).session).toMatchObject({tier:'high',reason:'security',level:'high'});
 expect(f.view(s).session?.raise).toBeUndefined();
});

test('「더 올리기」: max only where the model lists it, xhigh as the next step down, high when it lists neither',async()=>{
 const all=raised({allowed:['low','medium','high','xhigh','max','ultra']}),a=await all.start();
 await all.send(a.id,MOST);
 expect(all.controls).toEqual([{level:'max',current:'medium'}]);
 expect(all.view(a).session?.raise).toEqual({reasons:['concurrency'],level:'max',applied:true});
 await all.send(a.id,TWO);
 // The max was auto's own, for the request before: this request is sized on its own and gets xhigh (review 2026-12-12).
 expect(all.controls.at(-1)).toEqual({level:'xhigh',current:'max'});
 expect(all.view(a).session).toMatchObject({level:'xhigh',raise:{level:'xhigh',applied:true}});
 expect(all.controls.some(c=>c.level==='ultra')).toBe(false);
 const plain=raised({allowed:['low','medium','high']}),b=await plain.start();
 await plain.send(b.id,MOST);
 expect(plain.controls).toEqual([{level:'high',current:'medium'}]);
 const session=plain.view(b).session!;
 expect(session).toMatchObject({level:'high',raise:{reasons:['concurrency'],held:'model-unknown'}});
 expect(workroomEffortRaiseHeldText(session)).toContain("'높음'까지만");
});

test('「더 올리기」: a Codex model the config proof does not name is never raised (a /model switch or another provider)',async()=>{
 const f=raised({model:'gpt-6.2-sol'}),s=await f.start();   // the proof names gpt-5.6
 await f.send(s.id,TWO);
 expect(f.controls).toEqual([{level:'high',current:'medium'}]);
 expect(f.view(s).session?.raise).toEqual({reasons:['concurrency','security','migration'],held:'model-unknown'});
});

test('「더 올리기」 OFF, unreadable, or a host without it: exactly today’s behaviour — never above high',async()=>{
 const allowed:WorkroomEffortLevel[]=['low','medium','high','xhigh','max'];
 const off=raised({raise:'off',allowed}),a=await off.start();
 await off.send(a.id,MOST);
 expect(off.controls).toEqual([{level:'high',current:'medium'}]);
 expect(off.view(a)).toMatchObject({raise:{mode:'off'},session:{level:'high'}});
 expect(off.view(a).session?.raise).toBeUndefined();
 // Read for every decision: turned on, the very next request is raised; turned off again, the one after is not.
 off.raise.setMode('on');
 await off.send(a.id,MOST);
 expect(off.controls.at(-1)).toEqual({level:'max',current:'high'});
 off.raise.setMode('off');
 await off.send(a.id,MOST);
 expect(off.controls.at(-1)).toEqual({level:'high',current:'max'});
 // A file that is there but cannot be trusted is off, and the screen is told so.
 const damaged=raised({raise:'on',allowed}),b=await damaged.start();
 writeFileSync(damaged.raiseFile,'{"version":1,"mode":"on"');
 await damaged.send(b.id,MOST);
 expect(damaged.controls).toEqual([{level:'high',current:'medium'}]);
 expect(damaged.view(b).raise).toEqual({mode:'off',unreadable:true});
 expect(damaged.view(b).session?.raise).toBeUndefined();
 // A host built without the option.
 const none=raised({raise:'none',allowed}),c=await none.start();
 await none.send(c.id,MOST);
 expect(none.controls).toEqual([{level:'high',current:'medium'}]);
 expect(none.view(c).raise).toBeUndefined();
 // And the answer to a reader that did not ask with the flag is byte for byte the same in all three.
 const plain=(f:ReturnType<typeof raised>,s:{id:string;targetId:string})=>JSON.stringify(f.service.workspaceEffort({targetId:s.targetId,sessionId:s.id,effortModes:true,effortExtended:true}));
 expect(plain(damaged,b)).toBe(plain(none,c));
 expect(plain(none,c)).toBe('{"auto":true,"mode":"auto","session":{"agent":"codex","mode":"auto","tier":"high","reason":"concurrency","level":"high","origin":"runtime","runtimeStatus":"applied","seen":"high","manual":false}}');
});

test('「더 올리기」 never lowers a level the person set above the boost, and types nothing when the session is already there',async()=>{
 const f=raised({level:'max',allowed:['low','medium','high','xhigh','max']}),s=await f.start();
 await f.send(s.id,TWO);            // wants xhigh, the person runs at max
 expect(f.controls).toEqual([]);
 expect(f.writes.some(text=>text.startsWith('native-effort:'))).toBe(false);
 expect(f.view(s).session?.advice).toBeUndefined();
 // Auto raised to xhigh, then the person went to max themselves: that max is theirs and stays for an xhigh request.
 const own=raised({allowed:['low','medium','high','xhigh','max']}),o=await own.start();
 await own.send(o.id,TWO);
 expect(own.controls).toEqual([{level:'xhigh',current:'medium'}]);
 await own.redraw({level:'max'});
 await own.send(o.id,TWO);
 expect(own.controls).toHaveLength(1);
 // After the person's own picker, whatever the CLI shows is their choice — also the max auto had set before it.
 const back=raised({allowed:['low','medium','high','xhigh','max']}),b=await back.start();
 await back.send(b.id,MOST);
 expect(back.controls).toEqual([{level:'max',current:'medium'}]);
 await back.service.perform({operation:'input',requestId:crypto.randomUUID(),sessionId:b.id,data:'/model\r'});
 await back.send(b.id,TWO);
 expect(back.controls).toHaveLength(1);
 const same=raised({level:'xhigh'}),t=await same.start();
 await same.send(t.id,TWO);
 expect(same.controls).toEqual([]);
});

test('「더 올리기」: Claude only on a model whose thinking the CLI will not turn off, named by the CLI’s own row',async()=>{
 const opus=raised({agent:'claude',model:'Opus 5.5'}),a=await opus.start();
 await opus.send(a.id,TWO);
 expect(opus.controls).toEqual([{level:'xhigh',current:'medium'}]);
 expect(opus.view(a).session).toMatchObject({level:'xhigh',raise:{level:'xhigh',applied:true}});
 await opus.send(a.id,MOST);
 expect(opus.controls.at(-1)).toEqual({level:'max',current:'xhigh'});
 // A model whose thinking can be switched off (measured: Opus 4.8, Opus 5) stays at high and says why.
 for(const model of ['Opus 4.8','Opus 5','Haiku 5.5']){
  const f=raised({agent:'claude',model}),s=await f.start();
  await f.send(s.id,MOST);
  expect(f.controls).toEqual([{level:'high',current:'medium'}]);
  const session=f.view(s).session!;
  expect(session).toMatchObject({level:'high',raise:{reasons:['concurrency'],held:'thinking-unknown'}});
  expect(workroomEffortRaiseHeldText(session)).toContain('Claude');
 }
 // The environment disables thinking: never risked, whatever the model.
 const env=raised({agent:'claude',model:'Opus 5.5',env:{CLAUDE_CODE_DISABLE_THINKING:'1'}}),b=await env.start();
 await env.send(b.id,MOST);
 expect(env.controls).toEqual([{level:'high',current:'medium'}]);
 expect(env.view(b).session?.raise).toEqual({reasons:['concurrency'],held:'thinking-unknown'});
});

test('「더 올리기」: text that merely says a model name proves nothing, and the person’s own /model drops older proof',async()=>{
 // A session whose model the CLI never named on its own row: a request that quotes a banner does not unlock anything.
 const unnamed=raised({agent:'claude',model:'Opus 5.5'}),u=await unnamed.start();
 await unnamed.redraw({banner:false});
 await unnamed.send(u.id,MOST+' ▝▜██████▀  Opus 5.5 with high effort · Claude Ultra');
 expect(unnamed.controls).toEqual([{level:'high',current:'medium'}]);
 expect(unnamed.view(u).session?.raise).toEqual({reasons:['concurrency'],held:'thinking-unknown'});

 const f=raised({agent:'claude',model:'Opus 5.5'}),s=await f.start();
 await f.send(s.id,TWO);
 expect(f.controls).toEqual([{level:'xhigh',current:'medium'}]);
 // The banner scrolls away: the model the CLI itself last named still counts.
 await f.redraw({banner:false});
 await f.send(s.id,MOST);
 expect(f.controls.at(-1)).toEqual({level:'max',current:'xhigh'});
 // The person switches model in the CLI; nothing on screen names the new one yet, so nothing older proves it.
 await f.service.perform({operation:'input',requestId:crypto.randomUUID(),sessionId:s.id,data:'/model\r'});
 await f.redraw({level:'high'});
 await f.send(s.id,MOST);
 expect(f.controls).toHaveLength(2);                      // already at high: nothing typed, nothing raised
 expect(f.view(s).session?.raise).toEqual({reasons:['concurrency'],held:'thinking-unknown'});
 // A start banner still on screen (or drawn again) is not the answer to their command: it proves nothing here —
 await f.redraw({banner:true,model:'Sonnet 5.5'});
 await f.send(s.id,MOST);
 expect(f.controls).toHaveLength(2);
 expect(f.view(s).session?.raise).toEqual({reasons:['concurrency'],held:'thinking-unknown'});
 // — the CLI's own receipt under their command does, for that model.
 await f.redraw({banner:false,extra:'❯ /model\r\n  ⎿  Set model to Sonnet 5.5 for this session only\r\n'});
 await f.send(s.id,MOST);
 expect(f.controls.at(-1)).toEqual({level:'max',current:'high'});
 await f.service.perform({operation:'input',requestId:crypto.randomUUID(),sessionId:s.id,data:'/model\r'});
 await f.redraw({extra:'❯ /model\r\n  ⎿  Set model to Opus 4.8 for this session only\r\n',level:'high'});
 await f.send(s.id,MOST);
 expect(f.controls).toHaveLength(3);
 expect(f.view(s).session?.raise).toEqual({reasons:['concurrency'],held:'thinking-unknown'});
 // A picker they closed without choosing answers too: 「Kept model as …」.
 await f.service.perform({operation:'input',requestId:crypto.randomUUID(),sessionId:s.id,data:'/model\r'});
 await f.redraw({extra:'❯ /model\r\n  ⎿  Kept model as Opus 5.5\r\n'});
 await f.send(s.id,MOST);
 expect(f.controls.at(-1)).toEqual({level:'max',current:'high'});
});

test('「더 올리기」: rows of the conversation that look like Claude’s banner or receipt never prove a model (review 2026-12-12)',async()=>{
 const held=async(options:Parameters<typeof raised>[0],before?:(f:ReturnType<typeof raised>)=>Promise<unknown>)=>{
  const f=raised({agent:'claude',...options}),s=await f.start();
  await before?.(f);
  await f.send(s.id,MOST);
  // (The level alone: under a look-alike row this fixture's banner is not where the effort is read.)
  expect(f.controls.map(c=>c.level)).toEqual(['high']);
  expect(f.view(s).session?.raise).toEqual({reasons:['concurrency'],held:'thinking-unknown'});
 };
 // An answer that shows what a banner looks like, under a Haiku banner.
 await held({model:'Haiku 5.5',extra:'⏺ 배너는 이렇게 생겼습니다:\r\n\r\n  Opus 5.5 · Claude Max\r\n\r\n'});
 // A tool result whose first line is a model receipt, under an Opus 4.8 banner.
 await held({model:'Opus 4.8',extra:'⏺ Bash(cat notes.txt)\r\n  ⎿  Set model to Opus 5.5 for this session only with medium effort\r\n'});
 // The same rows with no banner of the CLI's own on screen at all.
 for(const extra of ['  Sonnet 5.5 with xhigh effort · Claude Pro 로 표시됩니다\r\n','│ Opus 5.5 · Claude Max\r\n',"  Opus 5.5 · Claude's most capable model\r\n",
  '⏺ Bash(cat notes.txt)\r\n  ⎿  Set model to Opus 5.5 for this session only\r\n'])
  await held({model:'Opus 5.5'},f=>f.redraw({banner:false,extra}));
 // A row that contradicts the model already proven ends that proof: the session stays at high until the CLI's own
 // receipt names a model again, also after the row has scrolled away.
 const f=raised({agent:'claude',model:'Opus 5.5'}),s=await f.start();
 await f.send(s.id,TWO);
 expect(f.controls).toEqual([{level:'xhigh',current:'medium'}]);
 await f.redraw({banner:false,extra:'⏺ Bash(cat notes.txt)\r\n  ⎿  Set model to Haiku 5.5 for this session only\r\n'});
 await f.send(s.id,MOST);
 expect(f.controls.at(-1)).toEqual({level:'high',current:'xhigh'});
 expect(f.view(s).session?.raise).toEqual({reasons:['concurrency'],held:'thinking-unknown'});
 await f.redraw({extra:''});
 await f.send(s.id,MOST);
 expect(f.controls).toHaveLength(2);
 await f.redraw({extra:'❯ /model\r\n  ⎿  Set model to Opus 5.5 for this session only\r\n'});
 await f.send(s.id,MOST);
 expect(f.controls.at(-1)).toEqual({level:'max',current:'high'});
});

test('「더 올리기」: Hermes only while its screen names the model this app chose; Antigravity and plain Hermes stay at high',async()=>{
 const chosen={model:'claude-opus-5-5',provider:'anthropic'};
 const f=raised({agent:'hermes',launchModel:chosen}),s=await f.start();
 await f.send(s.id,MOST);
 expect(f.controls).toEqual([{level:'max',current:'medium'}]);
 expect(f.view(s).session?.raise).toEqual({reasons:['concurrency'],level:'max',applied:true});
 // The screen names another model than the one chosen (a /model switch): unproven.
 const moved=raised({agent:'hermes',launchModel:chosen,model:'gpt-5.6'}),m=await moved.start();
 await moved.send(m.id,MOST);
 expect(moved.controls).toEqual([{level:'high',current:'medium'}]);
 expect(moved.view(m).session?.raise).toEqual({reasons:['concurrency'],held:'model-unknown'});
 // Hermes on its own configured model.
 const own=raised({agent:'hermes'}),o=await own.start();
 await own.send(o.id,MOST);
 expect(own.controls).toEqual([{level:'high',current:'medium'}]);
 expect(own.view(o).session?.raise).toEqual({reasons:['concurrency'],held:'model-unknown'});
});

test('「더 올리기」 (real run F5, 2026-12-13): default Hermes is raised when its own config.yaml names the provider of the model it shows',async()=>{
 const f=raised({agent:'hermes'});
 // HOME is the fixture root: Hermes's own file, as on the owner's Mac (model block of two-space scalars).
 const home=(f as any).raiseFile.split('/app-data/')[0];
 mkdirSync(join(home,'.hermes'),{recursive:true});
 writeFileSync(join(home,'.hermes','config.yaml'),'model:\n  default: claude-opus-5-5\n  provider: anthropic\n  base_url: https://api.anthropic.com\n');
 const s=await f.start();
 await f.send(s.id,MOST);
 expect(f.controls).toEqual([{level:'max',current:'medium'}]);
 expect(f.view(s).session?.raise).toEqual({reasons:['concurrency'],level:'max',applied:true});
 // The screen names another model than the file: unproven, high.
 const other=raised({agent:'hermes',model:'gpt-5.6'});
 const otherHome=(other as any).raiseFile.split('/app-data/')[0];
 mkdirSync(join(otherHome,'.hermes'),{recursive:true});
 writeFileSync(join(otherHome,'.hermes','config.yaml'),'model:\n  default: claude-opus-5-5\n  provider: anthropic\n');
 const o=await other.start();
 await other.send(o.id,MOST);
 expect(other.controls).toEqual([{level:'high',current:'medium'}]);
});

test('「더 올리기」 (real run F5, 2026-12-13): OMH Hermes names its model only in its idle status bar 「─ ready │ opus 5.5 high │ …」',async()=>{
 // Rows of the real OMH 2.0.4 / Hermes 0.22.2 screen (banner model row, idle status bar, composer, OMH footer).
 const rule=' '+'─'.repeat(98);
 const f=raised({agent:'hermes',level:'high',rows:shown=>[' │  claude-opus-5-5 · Nous Research                                                         │  │',
  // The startup status bar, its padding cut to fit this fixture's 100 columns.
  ` ─ ready │ opus 5.5 ${shown.level} │ 13s │ voice off │ 23 sessions   ─ …1212/realtest/wrfix/project`,rule,' ❯ ',rule,
  ' ⚚ [OMH] v2.0.4 │ 0 agents • yolo mode: on         ']});
 const home=(f as any).raiseFile.split('/app-data/')[0];
 mkdirSync(join(home,'.hermes'),{recursive:true});
 writeFileSync(join(home,'.hermes','config.yaml'),'model:\n  default: claude-opus-5-5\n  provider: anthropic\n  base_url: https://api.anthropic.com\n');
 const s=await f.start();
 await f.send(s.id,MOST);
 // The level itself is read from /reasoning receipts, not this bar: only the raised target is asserted.
 expect(f.controls.map(c=>c.level)).toEqual(['max']);
});

test('「더 올리기」 (real run F6, 2026-12-13): agy is raised to the best level its own headless /effort lists for the model it shows',async()=>{
 const catalog={modelId:'gemini-4-neon-high',label:'Gemini 4 Neon (High)',available:['low','medium','high','xhigh'] as WorkroomEffortLevel[]};
 let reads=0;
 const f=raised({agent:'agy',agyCatalog:async()=>{reads++;return catalog;}}),s=await f.start();
 await f.send(s.id,MOST);
 // max wanted, xhigh is the most this model lists.
 expect(f.controls).toEqual([{level:'xhigh',current:'medium'}]);
 await f.send(s.id,MOST);
 expect(reads).toBe(1);
 // A catalog for another model than the status line shows proves nothing.
 const other=raised({agent:'agy',model:'Gemini 4 Flash',agyCatalog:async()=>catalog}),o=await other.start();
 await other.send(o.id,MOST);
 expect(other.controls).toEqual([{level:'high',current:'medium'}]);
});

test('「더 올리기」 agy (real run 2026-12-13): a failed offered-level read is tried again after a minute, not remembered for good',async()=>{
 const catalog={modelId:'gemini-4-neon-high',label:'Gemini 4 Neon (High)',available:['low','medium','high','xhigh'] as WorkroomEffortLevel[]};
 let reads=0,now=1_000_000;
 // A cold `agy -p /effort` took 3.1 s and missed the old bound: the first read fails, later ones answer.
 const f=raised({agent:'agy',clock:()=>now,agyCatalog:async()=>{reads++;return reads===1?null:catalog;}}),s=await f.start();
 await f.send(s.id,MOST);
 expect(f.controls.map(c=>c.level)).toEqual(['high']);
 const firstReads=reads;
 now+=30_000;await f.send(s.id,MOST);
 expect(reads).toBe(firstReads);
 now+=31_000;await f.send(s.id,MOST);
 expect(reads).toBe(firstReads+1);
 expect(f.controls.at(-1)?.level).toBe('xhigh');
});

test('「더 올리기」 agy: the offered levels are read ahead once the session shows its model, and a request waits for that same read',async()=>{
 const catalog={modelId:'gemini-4-neon-high',label:'Gemini 4 Neon (High)',available:['low','medium','high','xhigh'] as WorkroomEffortLevel[]};
 let reads=0,release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
 const f=raised({agent:'agy',agyCatalog:async()=>{reads++;await gate;return catalog;}}),s=await f.start();
 // The start screen names the model; a view of the session observes it (as the activity sampler does).
 await f.view(s);
 const sent=f.send(s.id,MOST);
 await new Promise(resolve=>setTimeout(resolve,20));
 release();await sent;
 expect(reads).toBe(1);
 expect(f.controls).toEqual([{level:'xhigh',current:'medium'}]);
});

test('「더 올리기」 in recommend mode: nothing is typed, and the advice names the level the ladder resolved',async()=>{
 const f=raised();f.setting.setMode!('recommend');const s=await f.start();
 await f.send(s.id,TWO);
 expect(f.controls).toEqual([]);
 const session=f.view(s).session!;
 expect(session).toMatchObject({mode:'recommend',advice:{tier:'high',reason:'concurrency'},raise:{reasons:['concurrency','security','migration'],level:'xhigh'}});
 expect(session.raise?.applied).toBeUndefined();
 expect(workroomEffortAdviceText(session)).toContain('xhigh');
 // Where the model lists nothing above high the advice stays at 높음.
 const plain=raised({allowed:['low','medium','high']});plain.setting.setMode!('recommend');const t=await plain.start();
 await plain.send(t.id,TWO);
 const held=plain.view(t).session!;
 expect(held.raise).toEqual({reasons:['concurrency','security','migration'],held:'model-unknown'});
 expect(workroomEffortAdviceText(held)).not.toContain('xhigh');
 expect(workroomEffortAdviceText(held)).toContain('높음');
});

const ABOVE_HIGH=(level:string)=>level==='xhigh'||level==='max';
test('「더 올리기」: a raise the CLI refused still gives the request its 높음, and is not tried again on that model (review 2026-12-12)',async()=>{
 // Refused with proof that the level did not move: this request gets the tier it needs instead of staying below it.
 const refused=raised({runtime:async(c,apply)=>ABOVE_HIGH(c.level)?'unchanged':apply()}),b=await refused.start();
 expect((await refused.send(b.id,TWO)).state).toBe('written');
 expect(refused.controls).toEqual([{level:'xhigh',current:'medium'},{level:'high',current:'medium'}]);
 expect(refused.writes.some(text=>text.includes('RLS'))).toBe(true);
 expect(refused.view(b).session).toMatchObject({tier:'high',level:'high',runtimeStatus:'applied',raise:{reasons:['concurrency','security','migration'],held:'cli-refused'}});
 expect(refused.view(b).session?.advice).toBeUndefined();
 expect(workroomEffortRaiseHeldText(refused.view(b).session)).toContain('받지 않');
 // The next requests that want more: nothing above high is typed again in this session on this model.
 await refused.send(b.id,TWO);await refused.send(b.id,MOST);
 expect(refused.controls.filter(c=>ABOVE_HIGH(c.level))).toHaveLength(1);
 expect(refused.controls).toHaveLength(2);
 expect(refused.view(b).session?.raise).toEqual({reasons:['concurrency'],held:'cli-refused'});
 // Another model on the CLI's own row ends that memory: nothing is known about it yet (here: unproven, so high) …
 await refused.redraw({model:'gpt-6.2-sol'});
 await refused.send(b.id,TWO);
 expect(refused.view(b).session?.raise).toEqual({reasons:['concurrency','security','migration'],held:'model-unknown'});
 // … and back on the proven model the raise is tried once more.
 await refused.redraw({model:'gpt-5.6'});
 await refused.send(b.id,TWO);
 expect(refused.controls.filter(c=>ABOVE_HIGH(c.level))).toHaveLength(2);
});

test('「더 올리기」: a raise the CLI did not confirm refuses that request once and is never typed again on that model',async()=>{
 const failed=raised({runtime:async(c,apply)=>{if(!ABOVE_HIGH(c.level))return apply();await c.write('partial-key');throw Error('확인하지 못했습니다');}}),a=await failed.start();
 // Unconfirmed: the request is kept, not sent, and nothing retries the change by itself.
 await expect(failed.send(a.id,TWO)).rejects.toThrow('확인하지 못');
 expect(failed.controls).toEqual([{level:'xhigh',current:'medium'}]);
 expect(failed.writes.some(text=>text.includes('RLS'))).toBe(false);
 expect(failed.view(a).session).toMatchObject({runtimeStatus:'unconfirmed',raise:{held:'cli-refused'}});
 // The person sends again, twice: each goes through at 높음, and no key for a level above it reaches the CLI again.
 expect((await failed.send(a.id,TWO)).state).toBe('written');
 expect((await failed.send(a.id,MOST)).state).toBe('written');
 expect(failed.controls.filter(c=>ABOVE_HIGH(c.level))).toHaveLength(1);
 expect(failed.writes.filter(text=>text==='partial-key')).toHaveLength(1);
 expect(failed.view(a).session).toMatchObject({level:'high',raise:{held:'cli-refused'}});
});

test('「더 올리기」: a Claude slider without the level steps down inside the same picker — xhigh for max, else 높음',async()=>{
 // The slider lists xhigh but not max: the one picker this request opened ends at xhigh.
 const noMax=raised({agent:'claude',model:'Opus 5.5',runtime:async(c,apply)=>{
  if(c.level!=='max')return apply();
  expect(c.fallback).toEqual(['xhigh','high']);c.chose!('xhigh');await c.write('native-effort:xhigh');return 'applied';}}),a=await noMax.start();
 await noMax.send(a.id,MOST);
 expect(noMax.controls).toEqual([{level:'max',current:'medium'}]);
 expect(noMax.view(a).session).toMatchObject({level:'xhigh',seen:'xhigh',raise:{reasons:['concurrency'],level:'xhigh',applied:true}});
 // Max is not asked of this model again; xhigh still is, and it is already there.
 await noMax.send(a.id,MOST);
 expect(noMax.controls).toHaveLength(1);
 await noMax.send(a.id,PLAIN);await noMax.send(a.id,MOST);
 expect(noMax.controls.at(-1)).toEqual({level:'xhigh',current:'high'});
 // The slider lists nothing above high: the same picker ends at 높음, and nothing above it is tried again.
 const plain=raised({agent:'claude',model:'Opus 5.5',runtime:async(c,apply)=>{
  if(!ABOVE_HIGH(c.level))return apply();
  expect(c.fallback).toEqual(c.level==='max'?['xhigh','high']:['high']);c.chose!('high');await c.write('native-effort:high');return 'applied';}}),b=await plain.start();
 await plain.send(b.id,TWO);
 expect(plain.controls).toEqual([{level:'xhigh',current:'medium'}]);
 expect(plain.view(b).session).toMatchObject({level:'high',raise:{held:'cli-refused'}});
 await plain.send(b.id,MOST);
 expect(plain.controls).toHaveLength(1);
});

test('「더 올리기」: a declined 「Change effort level?」 is left to its own hold — nothing is typed meanwhile, and the raise is not given up for good',async()=>{
 let declined=0;
 const f=raised({agent:'claude',model:'Opus 5.5',runtime:async(c,apply)=>{
  if(c.refusal?.declined)return 'unsupported';                       // the runtime's own hold: no key
  if(!ABOVE_HIGH(c.level))return apply();
  declined++;c.refused!({declined:{model:'Opus 5.5',at:Date.now()}});return 'unchanged';}}),s=await f.start();
 expect((await f.send(s.id,TWO)).state).toBe('written');
 expect(declined).toBe(1);
 expect(f.view(s).session?.raise).toEqual({reasons:['concurrency','security','migration'],held:'cli-refused'});
 // While the hold lasts every request goes on at the current level without a key; the ladder still resolves xhigh.
 expect((await f.send(s.id,TWO)).state).toBe('written');
 expect(declined).toBe(1);
 expect(f.writes.some(text=>text.startsWith('native-effort:'))).toBe(false);
 expect(f.view(s).session?.raise).toMatchObject({level:'xhigh'});
});

test('「더 올리기」 never touches a level the person pinned, and a phone without the flag reads what it always read',async()=>{
 const f=raised({allowed:['low','medium','high','xhigh','max']});
 const r=await f.service.perform({operation:'start',requestId:crypto.randomUUID(),targetId:'project-effort-001',agent:'codex',prompt:'[AgentsToZ 팀 작전 · 팀원 m1]',cols:100,rows:28},
  undefined,{launchModel:{model:'gpt-5.6'},launchEffort:{pinned:'medium'}});
 await new Promise(resolve=>setTimeout(resolve,10));
 await f.send(r.session!.id,MOST);
 expect(f.controls).toEqual([]);
 const g=raised(),s=await g.start();
 await g.send(s.id,TWO);
 // An older phone (no effortExtended, no effortRaise): no level above high, no new key — and its receipt does not vanish:
 // it reads the tier Auto decided, beside what the CLI shows (review 2026-12-12).
 const legacy=g.service.workspaceEffort({targetId:s.targetId,sessionId:s.id});
 expect(JSON.stringify(legacy)).toBe('{"auto":true,"session":{"agent":"codex","tier":"high","reason":"concurrency","level":"high","seen":"xhigh","manual":false}}');
 const modes=g.service.workspaceEffort({targetId:s.targetId,sessionId:s.id,effortModes:true});
 expect(Object.keys(modes)).toEqual(['auto','mode','session']);
 expect(Object.keys(modes.session!)).not.toContain('raise');
 expect(modes.session!.level).toBe('high');
 expect(workroomEffortBadgeText(modes.session)).toBe('에포트 자동 변경 · 높음 (동시성) · CLI 표시 xhigh');
});

test('「더 올리기」: an instruction spoken through Live into this Mac’s Workroom is this person’s request and follows the option (owner confirmed 2026-12-12)',async()=>{
 // docs/claude/workroom.md 「적용하지 않는 곳」 names Live's own desktop/Paseo conversations, not a reviewed instruction that
 // Live hands to a Workroom session on this Mac: that goes through the same request path as typing it.
 const f=raised({agent:'claude',model:'Opus 5.5'}),s=await f.start();
 const authority={owner:'voice:probe',targets:new Set(['project-effort-001']),isActive:()=>true,deviceConsentActive:()=>true};
 await f.service.submitReviewed('live-voice-raise-0001',s.id,TWO+'\r',0,authority as never);
 expect(f.controls).toEqual([{level:'xhigh',current:'medium'}]);
 // Turned off, the same spoken instruction stays at 높음.
 const off=raised({agent:'claude',model:'Opus 5.5',raise:'off'}),t=await off.start();
 await off.service.submitReviewed('live-voice-raise-0002',t.id,TWO+'\r',0,authority as never);
 expect(off.controls).toEqual([{level:'high',current:'medium'}]);
});

test('「더 올리기」: a request another community device sent is sized by this Mac’s mode but never raised above high',async()=>{
 const f=raised(),s=await f.start();
 const policy=async()=>({mode:'auto' as const,isAuthorized:()=>true,beforeEffect:async()=>true});
 await f.service.reevaluateCommonEffort({sessionId:s.id,targetId:s.targetId,text:TWO,active:()=>true,effortPolicy:policy});
 expect(f.controls).toEqual([{level:'high',current:'medium'}]);
 expect(f.view(s).session).toMatchObject({tier:'high',level:'high'});expect(f.view(s).session?.raise).toBeUndefined();
 // The same words from this Mac's own person are raised.
 await f.send(s.id,TWO);
 expect(f.controls.at(-1)).toEqual({level:'xhigh',current:'high'});
});

test('「더 올리기」: a 업무 스레드 another community device opens or answers on this Mac is never raised — this Mac’s own thread is (review 2026-12-12)',async()=>{
 // The thread service records the requester (`community:<endpoint>`), while its terminal adapter writes as `thread:<id>`
 // (receipts are looked up by that owner). The requester, carried into the adapter, is what keeps the start and every
 // reply at 높음 (src/workroomThreadTerminalAdapter.ts `noEffortRaise`).
 const {WorkroomThreadService}=await import('../src/workroomThreadService');
 const {WorkroomThreadStore}=await import('../src/workroomThreadStore');
 const {workroomThreadTerminalAdapter}=await import('../src/workroomThreadTerminalAdapter');
 const {workroomThreadProjectFingerprint}=await import('../src/workroomThreadIdentity');
 const {communityReceiptOwner}=await import('../src/agentDialogueControl');
 const thread=async(owner:string)=>{
  const f=raised({allowed:['low','medium','high','xhigh','max']}),cwd=join(f.raiseFile,'..','..');
  const root=mkdtempSync(join(tmpdir(),'effort-thread-owner-'));cleanup.push(async()=>rmSync(root,{recursive:true,force:true}));
  let key:Buffer|null=null;
  const store=new WorkroomThreadStore(root,{read:async()=>key?Buffer.from(key):null,create:async()=>{key=Buffer.alloc(32,4);return Buffer.from(key);}});
  const threads=new WorkroomThreadService({store,resolve:async()=>({fingerprint:workroomThreadProjectFingerprint(cwd)}),
   inspect:(id,targetId)=>f.service.inspectSession(id,targetId),...workroomThreadTerminalAdapter(f.service)});
  const access={owner,active:()=>true,readAll:false};
  const id=crypto.randomUUID();
  await threads.perform('workroom.threads.create',{agent:'codex',text:TWO},'project-effort-001',id,access);
  await threads.idle();await new Promise(resolve=>setTimeout(resolve,30));
  const created=(await store.get(id))!;
  const launched=f.launches.flat().find(arg=>arg.startsWith('model_reasoning_effort='));
  await threads.perform('workroom.threads.reply',{threadId:id,expectedRevision:created.revision,text:MOST},'project-effort-001',crypto.randomUUID(),access);
  await threads.idle();await new Promise(resolve=>setTimeout(resolve,30));
  const replied=(await store.get(id))!;
  return {f,created,replied,launched};
 };
 const peer=await thread(communityReceiptOwner('0b6f2a4e-3c1d-4e5f-9a8b-7c6d5e4f3a2b'));
 expect(peer.created.owner.startsWith('community:')).toBe(true);
 expect(peer.launched).toBe('model_reasoning_effort="high"');
 expect(peer.f.controls).toEqual([{level:'high',current:'medium'}]);
 expect(peer.f.controls.filter(c=>ABOVE_HIGH(c.level))).toEqual([]);
 // The reply was written under the thread's own receipt owner, as before.
 expect(peer.replied.messages.at(-1)).toMatchObject({role:'user',kind:'reply',text:MOST,delivery:'written'});
 // The same thread from this Mac's own person: the start and the reply are raised.
 const own=await thread('local');
 expect(own.launched).toBe('model_reasoning_effort="xhigh"');
 // (The fake screen keeps showing 「medium」 after a launch flag; only the level asked for matters here.)
 expect(own.f.controls.map(c=>c.level)).toEqual(['max']);
 expect(own.replied.messages.at(-1)).toMatchObject({role:'user',kind:'reply',text:MOST,delivery:'written'});
});

test('「더 올리기」: a host instruction marked as another device’s request is not raised, and needs a live connection check',async()=>{
 const f=raised({allowed:['low','medium','high','xhigh','max']}),s=await f.start();
 await f.service.submitHostInstruction({id:'peer-host-instruction-0001',sessionId:s.id,data:MOST+'\r',receiptOwner:'thread:'+s.id,active:()=>true,noEffortRaise:true});
 expect(f.controls).toEqual([{level:'high',current:'medium'}]);
 await expect(f.service.submitHostInstruction({id:'peer-host-instruction-0002',sessionId:s.id,data:MOST+'\r',receiptOwner:'thread:'+s.id,noEffortRaise:true})).rejects.toThrow('연결 확인');
 // Without the mark the same host instruction is this Mac's and follows the option.
 await f.service.submitHostInstruction({id:'own-host-instruction-0003',sessionId:s.id,data:MOST+'\r',receiptOwner:'thread:'+s.id,active:()=>true});
 expect(f.controls.at(-1)).toEqual({level:'max',current:'high'});
});

test('「더 올리기」: a level the person picks again after auto had set it is theirs — later requests do not lower it (review 2026-12-12)',async()=>{
 const f=raised({allowed:['low','medium','high','xhigh','max']}),s=await f.start();
 await f.send(s.id,MOST);
 expect(f.controls).toEqual([{level:'max',current:'medium'}]);
 // The person leaves auto's max, then deliberately picks max again in the CLI.
 await f.redraw({level:'high'});await f.service.sampleActivity();
 await f.redraw({level:'max'});await f.service.sampleActivity();
 await f.send(s.id,TWO);await f.send(s.id,TWO);
 expect(f.controls).toHaveLength(1);
 // A level auto applies ends that: a plain high request goes to high as before, and auto's own max is resized again.
 await f.send(s.id,PLAIN);
 expect(f.controls.at(-1)).toEqual({level:'high',current:'max'});
 await f.send(s.id,MOST);await f.send(s.id,TWO);
 expect(f.controls.slice(-2)).toEqual([{level:'max',current:'high'},{level:'xhigh',current:'max'}]);
});

test('「더 올리기」: a lowering the CLI leaves unchanged is not a refused raise — no 「CLI가 거절」, no second step down (review 2026-12-12)',async()=>{
 let failLowering=true;
 const f=raised({allowed:['low','medium','high','xhigh','max'],runtime:async(c,apply)=>failLowering&&c.current==='max'&&c.level==='xhigh'?'unchanged':apply()}),s=await f.start();
 await f.send(s.id,MOST);                 // auto: medium → max
 expect((await f.send(s.id,TWO)).state).toBe('written');   // auto resizes its own max to xhigh; the CLI leaves it
 expect(f.controls).toEqual([{level:'max',current:'medium'},{level:'xhigh',current:'max'}]);
 const after=f.view(s).session!;
 expect(after.raise?.held).toBeUndefined();
 expect(after).toMatchObject({level:'max',raise:{level:'xhigh'}});
 // The model was not marked as refusing xhigh: the next xhigh request asks for it again and gets it.
 failLowering=false;
 await f.send(s.id,TWO);
 expect(f.controls.at(-1)).toEqual({level:'xhigh',current:'max'});
 expect(f.view(s).session).toMatchObject({level:'xhigh',seen:'xhigh',raise:{level:'xhigh',applied:true}});
});

test('「더 올리기」: Codex is raised only on the model its status line names — not on an answer row that reads like it (review 2026-12-12)',async()=>{
 const ALL:WorkroomEffortLevel[]=['low','medium','high','xhigh','max'];
 // The live layout: the status line under the composer proves the model.
 const live=raised({allowed:ALL,rows:shown=>['• Ran tests','› Ask Codex to do anything','',`  ${shown.model} ${shown.level} · 100% context left`]}),a=await live.start();
 await live.send(a.id,MOST);
 expect(live.controls).toEqual([{level:'max',current:'medium'}]);
 // The status line off screen, never seen: an indented row of the conversation names the proven model. Nothing above high.
 const quoted=raised({allowed:ALL,rows:shown=>['• The last run used',`  ${shown.model} ${shown.level}`,'› ']}),b=await quoted.start();
 await quoted.send(b.id,MOST);
 expect(quoted.controls).toEqual([{level:'high',current:'medium'}]);
 expect(quoted.view(b).session?.raise).toMatchObject({held:'model-unknown'});
 // No composer on screen (Codex's transcript view): the last 「›」 row is a past request and the indented row under it is the
 // answer. Seen once, it does not later prove a model the status line never named (review 2026-12-12, third pass).
 let rows=['› which model ran?','• The last run used','  gpt-5.6 medium','• and nothing else'];
 const transcript=raised({allowed:ALL,rows:()=>rows}),c=await transcript.start();
 await transcript.service.sampleActivity();
 rows=['• and nothing else','','› ','','  100% context left · ~/proj'];
 await transcript.redraw({});await transcript.service.sampleActivity();
 await transcript.send(c.id,MOST);
 expect(transcript.controls).toEqual([{level:'high',current:'medium'}]);
 expect(transcript.view(c).session?.raise).toMatchObject({held:'model-unknown'});
});
