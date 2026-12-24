import {describe, expect, test} from 'bun:test';
import {CodexFirstConversationLaunchCoordinator} from '../src/codexFirstConversationLaunch';
import {openProjectCodexWorkspace, type ProjectCodexLaunchDependencies} from '../src/projectLaunchCoordinator';
import {projectCodexPrimaryAction} from '../src/projectLaunchPolicy';
import {ProjectWorkroomLauncher} from '../src/projectLaunchWorkroom';
import {localAiTerminalStart, localAiTerminalTransport} from '../src/aiTerminalClient';
import {normalizeAiTerminalResponse, type AiTerminalAgent, type AiTerminalRequest, type AiTerminalSummary} from '../src/aiTerminalProtocol';
import {normalizeHermesVariantView, type HermesVariant, type HermesVariantView} from '../src/hermesVariants';

function codexFixture() {
  const calls:string[]=[];
  const deps:ProjectCodexLaunchDependencies={coordinator:new CodexFirstConversationLaunchCoordinator(),latest:()=>({state:'none'}),verify:async()=> 'verified' as const,create:async retain=>{calls.push('create');retain('thread-1');return{threadId:'thread-1'};},finalize:async id=>{calls.push('finalize:'+id);},open:async id=>{calls.push('open:'+id);}};
  return {deps,calls};
}
const session=(targetId='project-1',agent:'codex'|'claude'='codex'):AiTerminalSummary=>({id:'session-1',targetId,agent,state:'running',createdAt:'2026-09-10T00:00:00Z',exitCode:null,cols:100,rows:28});

describe('project Codex first/continue entry',()=>{
  test('positive absence prepares once and reports OS delivery separately from GUI selection',async()=>{
    const f=codexFixture();const [a,b]=await Promise.all([openProjectCodexWorkspace('project-1',f.deps),openProjectCodexWorkspace('project-1',f.deps)]);
    expect(a).toEqual(b);expect(f.calls).toEqual(['create','finalize:thread-1','open:thread-1']);
    expect(a).toEqual({mode:'prepared',projectConfirmed:true,deliveryRequested:true,selectionVerified:false});
  });
  test('confirmed existing exact thread only reopens; unavailable metadata or wrong binding never creates',async()=>{
    const f=codexFixture();f.deps.latest=()=>({state:'found',sessionId:'old-thread'});
    expect(await openProjectCodexWorkspace('project-1',f.deps)).toMatchObject({mode:'reopened',selectionVerified:false});expect(f.calls).toEqual(['open:old-thread']);
    f.deps.verify=async()=> 'missing' as const;await expect(openProjectCodexWorkspace('project-1',f.deps)).rejects.toMatchObject({code:'CODEX_PROJECT_CONNECTION_UNAVAILABLE'});
    f.deps.latest=()=>({state:'unavailable'});await expect(openProjectCodexWorkspace('project-1',f.deps)).rejects.toMatchObject({code:'CODEX_PROJECT_CONNECTION_UNAVAILABLE'});
    expect(f.calls).toEqual(['open:old-thread']);expect(projectCodexPrimaryAction('unavailable',true).intent).toBe('check');
  });
  test('async OS failure retains first thread and finalizes it even when metadata now shows it',async()=>{
    const f=codexFixture();let fail=true;f.deps.open=async id=>{f.calls.push('open:'+id);await Promise.resolve();if(fail)throw Error('OS rejected');};
    await expect(openProjectCodexWorkspace('project-1',f.deps)).rejects.toMatchObject({code:'CODEX_FIRST_TURN_CREATED_OPEN_FAILED'});
    fail=false;f.deps.latest=()=>({state:'found',sessionId:'thread-1'});
    await openProjectCodexWorkspace('project-1',f.deps);expect(f.calls.filter(c=>c==='create')).toHaveLength(1);expect(f.calls.filter(c=>c==='finalize:thread-1')).toHaveLength(2);
  });
  test('explicit new intent creates beside an existing thread and coalesces simultaneous presses',async()=>{
    const f=codexFixture();f.deps.latest=()=>({state:'found',sessionId:'old-thread'});
    let sequence=0;
    f.deps.create=async retain=>{const id=`new-${++sequence}`;f.calls.push('create:'+id);await Bun.sleep(5);retain(id);return {threadId:id};};
    const [a,b]=await Promise.all([openProjectCodexWorkspace('project-1',f.deps,{intent:'new'}),openProjectCodexWorkspace('project-1',f.deps,{intent:'new'})]);
    expect(a).toEqual(b);expect(f.calls).toEqual(['create:new-1','finalize:new-1','open:new-1']);
    await openProjectCodexWorkspace('project-1',f.deps,{intent:'new'});
    expect(f.calls).toEqual(['create:new-1','finalize:new-1','open:new-1','create:new-2','finalize:new-2','open:new-2']);
  });
  test('explicit new intent fails closed when inventory unavailable',async()=>{
    const f=codexFixture();f.deps.latest=()=>({state:'unavailable'});
    await expect(openProjectCodexWorkspace('project-1',f.deps,{intent:'new'})).rejects.toMatchObject({code:'CODEX_PROJECT_CONNECTION_UNAVAILABLE'});
    expect(f.calls).toEqual([]);
  });
  test('failed exact new-thread binding keeps the same thread for safe recovery',async()=>{
    const f=codexFixture();f.deps.latest=()=>({state:'found',sessionId:'old-thread'});
    let binding=false;f.deps.verify=async id=>id==='thread-1' && binding ? 'verified' : 'unavailable';
    await expect(openProjectCodexWorkspace('project-1',f.deps,{intent:'new'})).rejects.toMatchObject({code:'CODEX_PROJECT_CONNECTION_UNAVAILABLE'});
    expect(f.calls).toEqual(['create','finalize:thread-1']);
    binding=true;
    const recovered=await openProjectCodexWorkspace('project-1',f.deps,{intent:'new'});
    expect(recovered.mode).toBe('reopened');
    expect(f.calls).toEqual(['create','finalize:thread-1','finalize:thread-1','open:thread-1']);
  });
  test('binding lost after opening retains the exact thread for recovery',async()=>{
    const f=codexFixture();f.deps.latest=()=>({state:'found',sessionId:'old-thread'});
    let checks=0;f.deps.verify=async id=>{expect(id).toBe('thread-1');return ++checks===2?'unavailable':'verified';};
    await expect(openProjectCodexWorkspace('project-1',f.deps,{intent:'new'})).rejects.toMatchObject({code:'CODEX_PROJECT_CONNECTION_UNAVAILABLE'});
    expect(f.deps.coordinator.hasPending('project-1')).toBe(true);
    expect((await openProjectCodexWorkspace('project-1',f.deps,{intent:'new'})).mode).toBe('reopened');
    expect(f.calls.filter(c=>c==='create')).toHaveLength(1);
  });
  test('after restart pending recovery checks exact binding before any new creation',async()=>{
    const f=codexFixture();f.deps.latest=()=>({state:'found',sessionId:'old-thread'});
    const entries=new Map<string,string>();
    const store={load:(key:string)=>entries.get(key)??null,save:(key:string,id:string)=>{entries.set(key,id);},clear:(key:string)=>{entries.delete(key);}};
    f.deps.coordinator=new CodexFirstConversationLaunchCoordinator(store);
    f.deps.open=async()=>{throw new Error('URL handler unavailable');};
    await expect(openProjectCodexWorkspace('project-1',f.deps,{intent:'new'})).rejects.toMatchObject({code:'CODEX_FIRST_TURN_CREATED_OPEN_FAILED'});
    f.deps.coordinator=new CodexFirstConversationLaunchCoordinator(store);
    f.deps.verify=async()=> 'unavailable' as const;
    await expect(openProjectCodexWorkspace('project-1',f.deps,{intent:'new'})).rejects.toMatchObject({code:'CODEX_FIRST_TURN_RECOVERY_UNVERIFIED'});
    expect(f.calls.filter(c=>c==='create')).toHaveLength(1);
    f.deps.verify=async()=> 'verified' as const;f.deps.open=async id=>{f.calls.push('open:'+id);};
    expect((await openProjectCodexWorkspace('project-1',f.deps,{intent:'new'})).mode).toBe('reopened');
    expect(f.calls.filter(c=>c==='create')).toHaveLength(1);expect(entries.size).toBe(0);
  });
});

describe('project Workroom entry',()=>{
  test('reconnects exact running target and agent without spawning a second CLI',async()=>{
    const requests:AiTerminalRequest[]=[];const launcher=new ProjectWorkroomLauncher(async r=>{requests.push(r);return{sessions:[session('other'),session('project-1','claude'),session()]};});
    expect(await launcher.open('project-1','codex')).toEqual(session());expect(requests.map(r=>r.operation)).toEqual(['list']);
  });
  test('reconnecting a live session changes only the view; new-launch preferences do not restart it',async()=>{
    const requests:AiTerminalRequest[]=[];
    const existing=session();
    const launcher=new ProjectWorkroomLauncher(async r=>{requests.push(r);return{sessions:[existing]};});
    expect(await launcher.open('project-1','codex',false)).toEqual(existing);
    expect(await launcher.open('project-1','codex',true)).toEqual(existing);
    expect(requests.map(r=>r.operation)).toEqual(['list','list']);
  });
  test('an explicit launch mode is not replaced by a running session known to use the other mode',async()=>{
    const previous={...session(),launchBypass:false};
    const next={...session(),id:'session-2',launchBypass:true};
    const requests:AiTerminalRequest[]=[];
    const launcher=new ProjectWorkroomLauncher(async request=>{
      requests.push(request);
      return request.operation==='list'?{sessions:[previous]}:{session:next};
    });
    expect(normalizeAiTerminalResponse({sessions:[previous,next]}).sessions).toEqual([previous,next]);
    expect(()=>normalizeAiTerminalResponse({sessions:[{...next,launchBypass:'yes'}]})).toThrow();
    expect(await launcher.open('project-1','codex',true)).toEqual(next);
    expect(requests[1]).toMatchObject({operation:'start',bypassPermissions:true});
    expect(await launcher.open('project-1','codex',false)).toEqual(previous);
    expect(requests.map(r=>r.operation)).toEqual(['list','start','list']);
  });
  test('coalesces clicks and retries an uncertain start with the same id',async()=>{
    const starts:string[]=[];let fail=true;const launcher=new ProjectWorkroomLauncher(async r=>{
      if(r.operation==='list')return{sessions:[]};starts.push(r.requestId);if(fail)throw Error('lost response');return{session:session()};
    });
    const a=launcher.open('project-1','codex'),b=launcher.open('project-1','codex');expect(a).toBe(b);
    await expect(a).rejects.toThrow('lost response');fail=false;await launcher.open('project-1','codex');expect(starts).toHaveLength(2);expect(starts[0]).toBe(starts[1]);
  });
  test('a received rejection permits retry after CLI setup while metadata errors never launch',async()=>{
    const starts:string[]=[];let fail=true;const launcher=new ProjectWorkroomLauncher(async r=>{
      if(r.operation==='list')return{sessions:[]};starts.push(r.requestId);if(fail)throw Object.assign(Error('CLI missing'),{serverRejected:true});return{session:session()};
    });
    await expect(launcher.open('project-1','codex')).rejects.toThrow('CLI missing');fail=false;await launcher.open('project-1','codex');expect(starts[0]).not.toBe(starts[1]);
    const bad=new ProjectWorkroomLauncher(async()=>{throw Error('inventory offline');});await expect(bad.open('project-1','codex')).rejects.toThrow('inventory offline');
  });
  // App gives the launcher localAiTerminalStart (2026-12-06): localAiTerminalTransport dropped the 「Hermes · Claude/Codex」
  // variant the launcher hands on. The list before each start and every start without a variant must not change.
  test('its transport sends the list and a start without a variant as before, and a variant only beside its start',async()=>{
    const sent:Record<string,unknown>[]=[];const original=globalThis.fetch;
    globalThis.fetch=(async(_path:unknown,init?:RequestInit)=>{
      const body=JSON.parse(String(init?.body));sent.push(body);
      return Response.json(body.operation==='list'?{sessions:[]}:{session:{...session(body.targetId),agent:body.agent}});
    }) as typeof fetch;
    const through=async(transport:ConstructorParameters<typeof ProjectWorkroomLauncher>[0],agent:AiTerminalAgent,variant?:HermesVariant)=>{
      sent.length=0;let id=0;
      await new ProjectWorkroomLauncher(transport,()=>`request-${++id}`,()=>null).open('project-1',agent,true,variant);
      return sent.map(body=>({...body}));
    };
    try{
      for(const agent of ['claude','codex','hermes','agy'] as const){
        const bodies=await through(localAiTerminalStart,agent);
        expect(bodies.map(body=>body.operation)).toEqual(['list','start']);expect(bodies).toEqual(await through(localAiTerminalTransport,agent));
      }
      for(const variant of ['claude','codex'] as const){
        const [list,start]=await through(localAiTerminalStart,'hermes',variant),[plainList,plainStart]=await through(localAiTerminalTransport,'hermes',variant);
        expect(list).toEqual({operation:'list',requestId:'request-1'});expect(list).toEqual(plainList!);
        expect(start).toEqual({...plainStart,hermesVariant:variant});
      }
    }finally{globalThis.fetch=original;}
  });
});

// 「Hermes」, 「Hermes · Claude」 and 「Hermes · Codex」 are three launches, never one another's session (2026-12-06). The
// shared view a window keeps (variantOf) is read at most every 20 s, so here it has not seen the sessions these tests
// start — as on a Mac right after a start.
describe('project Workroom entry: which Hermes session is the same launch',()=>{
  const hermes=(id:string,targetId='alpha'):AiTerminalSummary=>({id,targetId,agent:'hermes',state:'running',createdAt:'2026-12-06T00:00:00Z',exitCode:null,cols:100,rows:28});
  const view=(...sessions:Array<[string,HermesVariant]>):HermesVariantView=>({items:[],sessions:sessions.map(([sessionId,variant])=>({sessionId,variant})),plainSessions:[],checked:true});
  function host(listed:AiTerminalSummary[]=[]){
    const starts:Array<HermesVariant|null|undefined>=[];
    const transport=async(request:AiTerminalRequest,variant?:HermesVariant|null)=>{
      if(request.operation==='list')return {sessions:[...listed]};
      starts.push(variant);const started=hermes(`started-${starts.length}`,request.targetId);listed.push(started);return {session:started};
    };
    return {transport,starts};
  }
  test('plain 「Hermes」 after 「Hermes · Claude」 on the same target starts a new plain session, not a reuse',async()=>{
    const {transport,starts}=host();let reads=0;
    const launcher=new ProjectWorkroomLauncher(transport,undefined,()=>null,async()=>{reads++;return view();});
    const claude=await launcher.open('alpha','hermes',true,'claude');
    const plain=await launcher.open('alpha','hermes',true);
    expect(plain.id).not.toBe(claude.id);expect(starts).toEqual(['claude',undefined]);
    expect(reads).toBe(0);
  });
  test('the same Hermes choice twice reuses the session it started, without asking this Mac',async()=>{
    const {transport,starts}=host();let reads=0;
    const launcher=new ProjectWorkroomLauncher(transport,undefined,()=>null,async()=>{reads++;return view();});
    const claude=await launcher.open('alpha','hermes',true,'claude'),plain=await launcher.open('alpha','hermes',true,null);
    expect((await launcher.open('alpha','hermes',true,'claude')).id).toBe(claude.id);
    expect((await launcher.open('alpha','hermes',false)).id).toBe(plain.id);
    expect(starts).toEqual(['claude',null]);expect(reads).toBe(0);
  });
  test('a Hermes session started elsewhere is reused only for the variant this Mac names, and a variant never for plain',async()=>{
    // `shared` names a session the window's view already knows; `fresh` is a session only a new read names.
    const {transport,starts}=host([hermes('shared'),hermes('fresh')]);let reads=0;
    const launcher=new ProjectWorkroomLauncher(transport,undefined,id=>id==='shared'?'claude':null,async()=>{reads++;return view(['shared','claude'],['fresh','codex']);});
    expect((await launcher.open('alpha','hermes',true,'claude')).id).toBe('shared');expect(reads).toBe(0);
    expect((await launcher.open('alpha','hermes',true,'codex')).id).toBe('fresh');expect(reads).toBe(1);
    const plain=await launcher.open('alpha','hermes',true);
    expect(plain.id).toBe('started-1');expect(starts).toEqual([undefined]);
  });
  test('a Hermes session whose variant stays unknown is never reused, also when this Mac cannot be asked',async()=>{
    const {transport,starts}=host([hermes('unknown')]);let answer:()=>Promise<HermesVariantView>=async()=>view();
    const launcher=new ProjectWorkroomLauncher(transport,undefined,()=>null,()=>answer());
    expect((await launcher.open('alpha','hermes',true,'claude')).id).toBe('started-1');
    answer=async()=>{throw Error('sidecar unreachable');};
    expect((await launcher.open('alpha','hermes',true,'codex')).id).toBe('started-2');
    expect((await launcher.open('alpha','hermes',true)).id).toBe('started-3');
    expect(starts).toEqual(['claude','codex',undefined]);
  });
  test('Claude, Codex and Antigravity reuse exactly as before and never ask which Hermes variant runs',async()=>{
    for(const agent of ['claude','codex','agy'] as const){
      const existing={...hermes('live'),agent};const requests:AiTerminalRequest[]=[];
      const launcher=new ProjectWorkroomLauncher(async request=>{requests.push(request);return {sessions:[hermes('other'),existing]};},undefined,
        ()=>{throw Error('asked the shared view');},async()=>{throw Error('asked this Mac');},()=>{throw Error('asked the shared view');});
      expect(await launcher.open('alpha',agent,true)).toEqual(existing);expect(requests.map(request=>request.operation)).toEqual(['list']);
    }
  });
});

// Plain 「Hermes」 started elsewhere (the Workroom panel, a phone, MCP, or before this window reopened) is reused once this Mac
// names it plain (2026-12-06). Named plain is positive evidence; a session in neither list stays unknown and is never reused.
describe('project Workroom entry: a plain Hermes session this Mac names plain',()=>{
  const hermes=(id:string,targetId='alpha'):AiTerminalSummary=>({id,targetId,agent:'hermes',state:'running',createdAt:'2026-12-06T00:00:00Z',exitCode:null,cols:100,rows:28});
  const view=(sessions:Array<[string,HermesVariant]>=[],plainSessions:string[]=[]):HermesVariantView=>({items:[],sessions:sessions.map(([sessionId,variant])=>({sessionId,variant})),plainSessions,checked:true});
  function host(listed:AiTerminalSummary[]=[]){
    const starts:Array<HermesVariant|null|undefined>=[];
    const transport=async(request:AiTerminalRequest,variant?:HermesVariant|null)=>{
      if(request.operation==='list')return {sessions:[...listed]};
      starts.push(variant);const started=hermes(`started-${starts.length}`,request.targetId);listed.push(started);return {session:started};
    };
    return {transport,starts};
  }
  test('the shared view names it plain: reused without asking, past a running session it names neither way',async()=>{
    const {transport,starts}=host([hermes('unknown'),hermes('outside')]);let reads=0;
    const launcher=new ProjectWorkroomLauncher(transport,undefined,()=>null,async()=>{reads++;return view();},id=>id==='outside');
    expect((await launcher.open('alpha','hermes',true)).id).toBe('outside');
    expect((await launcher.open('alpha','hermes',false,null)).id).toBe('outside');
    expect(starts).toEqual([]);expect(reads).toBe(0);
  });
  test('the shared view names none of them: this Mac is asked once, and the session it names plain now is reused',async()=>{
    const {transport,starts}=host([hermes('claude-run'),hermes('outside')]);const asked:string[]=[];
    const launcher=new ProjectWorkroomLauncher(transport,undefined,id=>id==='claude-run'?'claude':null,async()=>{asked.push('read');return view([['claude-run','claude']],['outside']);},()=>false);
    expect((await launcher.open('alpha','hermes',true)).id).toBe('outside');
    expect(asked).toEqual(['read']);expect(starts).toEqual([]);
  });
  test('only sessions the shared view names a variant: nothing to ask, a new plain session',async()=>{
    const {transport,starts}=host([hermes('claude-run'),hermes('codex-run')]);let reads=0;
    // Were this Mac asked, this answer would name both plain: the press must not ask.
    const launcher=new ProjectWorkroomLauncher(transport,undefined,id=>id==='claude-run'?'claude':'codex',async()=>{reads++;return view([],['claude-run','codex-run']);},()=>false);
    expect((await launcher.open('alpha','hermes',true)).id).toBe('started-1');
    expect(starts).toEqual([undefined]);expect(reads).toBe(0);
  });
  test('in neither list, from an older host without the list, or when this Mac cannot be asked: a new plain session',async()=>{
    const answers:Array<()=>Promise<HermesVariantView>>=[
      async()=>view([['other','codex']],['elsewhere']),
      async()=>normalizeHermesVariantView({checked:true,items:[],sessions:[]}),
      async()=>{throw Error('sidecar unreachable');},
    ];
    for(const answer of answers){
      const {transport,starts}=host([hermes('outside')]);
      // Also the window's own shared view as an older host leaves it: no plain list (the default reader).
      const launcher=new ProjectWorkroomLauncher(transport,undefined,()=>null,answer);
      expect((await launcher.open('alpha','hermes',true)).id).toBe('started-1');expect(starts).toEqual([undefined]);
    }
  });
  test('「Hermes · Claude/Codex」 never reuse a session named plain, and plain then still finds it',async()=>{
    const {transport,starts}=host([hermes('outside')]);
    const launcher=new ProjectWorkroomLauncher(transport,undefined,()=>null,async()=>view([],['outside']),id=>id==='outside');
    expect((await launcher.open('alpha','hermes',true,'claude')).id).toBe('started-1');
    expect((await launcher.open('alpha','hermes',true,'codex')).id).toBe('started-2');
    expect((await launcher.open('alpha','hermes',true)).id).toBe('outside');
    expect(starts).toEqual(['claude','codex']);
  });
  test('another project\'s or worktree\'s plain session is never this target\'s',async()=>{
    const {transport,starts}=host([hermes('elsewhere','beta')]);
    const launcher=new ProjectWorkroomLauncher(transport,undefined,()=>null,async()=>view([],['elsewhere']),()=>true);
    expect((await launcher.open('alpha','hermes',true)).id).toBe('started-1');expect(starts).toEqual([undefined]);
  });
});
