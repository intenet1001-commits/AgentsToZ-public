import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, linkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPaseoTaskApproval } from '../src/paseoTaskApproval';

type Options = NonNullable<Parameters<typeof runPaseoTaskApproval>[3]>;
type Port = ReturnType<NonNullable<Options['open']>>;
type Row = NonNullable<Awaited<ReturnType<Port['read']>>>;
type Request = NonNullable<Row['pendingPermissions']>[number];
const agent = '1cf10240-c9ea-4b59-838b-d452c66325bd';
const req = (n: number) => 'permission-00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const tools = ['mcp__craft-anything__core_session_show', 'mcp__craft-anything__core_investigation_show'];
const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, {recursive: true, force: true}); });

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'atz-paseo-policy-'))); dirs.push(root);
  const home = join(root, 'daemon'), folder = join(root,'work'), artifacts = join(root,'artifacts');
  const file = join(artifacts,'external-report.md');
  mkdirSync(home); mkdirSync(folder); mkdirSync(artifacts);
  writeFileSync(join(home,'config.json'), JSON.stringify({daemon:{listen:'127.0.0.1:12345'}}), {mode:0o600});
  writeFileSync(join(home,'server-id'), 'srv_localABC', {mode:0o600});
  writeFileSync(file, 'fixture');
  const row: Row = {id:agent,cwd:folder,workspaceId:'wks_testing',provider:'claude',status:'running',
    activeTurn:{turnId:'turn-1',startedAt:null},pendingPermissions:[]};
  const finished = () => {row.status='idle';row.activeTurn=null;row.pendingPermissions=[];};
  const permission = (n:number,name:string,input:Record<string,unknown>): Request => ({id:req(n),kind:'tool',name,provider:'claude',input});
  const write = (n:number) => permission(n, 'Write', {file_path:file,content:'private test content'});
  const edit = (n:number) => permission(n, 'Edit', {file_path:file,old_string:'private test content',new_string:'changed',replace_all:false});
  let clock = 1;
  const events: Parameters<NonNullable<Options['emit']>>[0][] = [], sent: string[] = [];
  const port: Port = {connect:async()=>{},close:async()=>{},serverId:()=>'srv_localABC',read:async()=>structuredClone(row),
    wait:async()=>{finished();},allow:async id=>{sent.push(id);row.pendingPermissions=row.pendingPermissions?.filter(v=>v.id!==id);
      return {agentId:agent,requestId:id,resolution:{behavior:'allow'}};}};
  const hooks: Options = {open:()=>port, now:()=>clock, sleep:async()=>{finished();},emit:e=>events.push(e)};
  return {root,home,folder,artifacts,file,row,port,events,sent,hooks,permission,write,edit,finished,
    advance:(ms:number)=>{clock+=ms;}, run:(...args:string[])=>runPaseoTaskApproval([agent,...args],home,folder,hooks)};
}

describe('turn-bound local Paseo approval',()=>{
  test('follows two pending reads and a later exact external edit after a wait timeout; emits no input or transcript',async()=>{
    const f=fixture(); f.row.pendingPermissions=tools.map((tool,i)=>f.permission(i+1,tool,{}));
    let waits=0; f.port.wait=async()=>{if(!waits++) f.row.pendingPermissions=[f.edit(3),f.write(4)];else f.finished();};
    expect(await f.run('--edit-existing',f.file,'--craft-read-only')).toBe(0);
    expect(f.sent).toEqual([1,2,3,4].map(req));
    expect(f.events.filter(e=>e.state==='allowed-once-observed')).toHaveLength(4);
    expect(f.events.at(-1)?.state).toBe('completed');
    expect(JSON.stringify(f.events)).not.toContain('private test content');
    expect(JSON.stringify(f.events)).not.toContain(f.file);
  });

  test('an exact pre-edit Read and two atomic saves stay bound to the original directory and pathname',async()=>{
    const f=fixture();
    f.row.pendingPermissions=[f.permission(1,'Read',{file_path:f.file}),f.edit(2)];
    const approve=f.port.allow;
    f.port.allow=async id=>{
      const reply=await approve(id);
      if(id===req(2)){
        writeFileSync(f.file+'.tmp','new file inode');renameSync(f.file+'.tmp',f.file);
        f.row.pendingPermissions=[f.edit(3), f.permission(4,'Read',{file_path:f.file,offset:1}),
          f.permission(5,'Read',{file_path:join(f.folder,'other')})];
      }
      return reply;
    };
    expect(await f.run('--edit-existing',f.file)).toBe(0);expect(f.sent).toEqual([1,2,3].map(req));
    expect(f.events.filter(e=>e.state==='manual-review')).toHaveLength(2);
  });

  test('installed Claude can carry empty Craft arguments only in unknown-tool detail; missing or inconsistent arguments are held',async()=>{
    const f=fixture();
    const native=(n:number, name:string):Request=>{
      const request=f.permission(n,name,{});
      delete request.input;
      return {...request,detail:{type:'unknown',input:{},output:null},metadata:{toolUseId:'test-'+n}};
    };
    const absent=native(4,tools[0]!);delete absent.detail;
    f.row.pendingPermissions=[
      native(1,tools[0]!),native(2,tools[1]!),
      {...native(3,tools[1]!),input:{}},absent,
      {...native(5,tools[0]!),input:{resource:'another'}},
      {...native(6,tools[1]!),input:{},detail:{type:'unknown',input:{resource:'another'},output:null}},
      {...native(7,tools[0]!),detail:{type:'unknown',input:null,output:null}},
      native(8,tools[0]+'X'),
    ];
    expect(await f.run('--craft-read-only')).toBe(0);
    expect(f.sent).toEqual([req(1),req(2),req(3)]);
    expect(f.events.filter(e=>e.state==='manual-review')).toHaveLength(5);
  });

  test('only the exact empty input and explicit selected operation may run',async()=>{
    const f=fixture(); f.row.pendingPermissions=[
      f.permission(1,tools[0]!,{resource:'another'}),f.permission(2,tools[1]+'X',{}),
      f.permission(3,'Bash',{command:'example'}),f.write(4),f.permission(5,tools[0]!,{}),
    ];
    let sleeps=0; f.hooks.sleep=async()=>{if(++sleeps===3) f.finished();};
    expect(await f.run('--craft-read-only')).toBe(0);
    expect(f.sent).toEqual([req(5)]);
    expect(f.events.filter(e=>e.state==='manual-review')).toHaveLength(4);
    expect(sleeps).toBe(3);
  });

  test('does not broaden edit scope to paths, new fields, or permanent choices',async()=>{
    const f=fixture(); const other=join(f.folder,'other'); writeFileSync(other,'unrelated');
    f.row.pendingPermissions=[f.permission(1,'Write',{file_path:other,content:'no'}),
      f.permission(2,'Write',{file_path:f.file,content:'no',path:other}),
      {...f.edit(3),actions:[{id:'always',label:'always',behavior:'allow'}]},
      {...f.edit(4),provider:'codex'},f.permission(5,tools[0]!,{}), f.write(6)];
    expect(await f.run('--edit-existing', f.file)).toBe(0); expect(f.sent).toEqual([req(6)]);
  });

  test.each(['request-input','turn','workspace','server','provider','cwd','file-symlink','file-hardlink','parent-directory','vanished'] as const)(
    'rechecks %s just before answering',async change=>{
      const f=fixture(); f.row.pendingPermissions=[f.edit(1)]; let reads=0;
      const read=f.port.read;
      f.port.read=async()=>{
        if(++reads===2){
          if(change==='request-input') f.row.pendingPermissions![0]!.input!.new_string='different edit';
          if(change==='turn') f.row.activeTurn!.turnId='someone-else';
          if(change==='workspace') f.row.workspaceId='wks_elsewhere';
          if(change==='server') f.port.serverId=()=>'srv_otherABC';
          if(change==='provider') f.row.provider='codex';
          if(change==='cwd') f.row.cwd=f.root;
          if(change==='file-symlink') {renameSync(f.file,f.file+'.old');symlinkSync(f.file+'.old',f.file);}
          if(change==='file-hardlink') {renameSync(f.file,f.file+'.old');linkSync(f.file+'.old',f.file);}
          if(change==='parent-directory') {renameSync(f.artifacts,f.artifacts+'.old');mkdirSync(f.artifacts);writeFileSync(f.file,'replacement');}
          if(change==='vanished') f.row.pendingPermissions=[];
        }
        return read();
      };
      await f.run('--edit-existing', f.file); expect(f.sent).toEqual([]);
      expect(f.events.map(e=>e.state)).not.toContain('allowed-once-observed');
      if(change==='vanished') expect(f.events.map(e=>e.state)).toContain('request-gone');
    });

  test('uncertain or different receipt is never replayed or counted as success',async()=>{
    const f=fixture();f.row.pendingPermissions=[f.edit(1),f.edit(2)];
    f.port.allow=async id=>{f.sent.push(id);if(id===req(1))throw Error('delayed or refused');
      return {requestId:req(99),agentId:agent,resolution:{behavior:'allow'}};};
    expect(await f.run('--edit-existing',f.file)).toBe(0);expect(f.sent).toEqual([req(1),req(2)]);
    expect(f.events.filter(e=>e.state==='unconfirmed')).toHaveLength(2);
  });

  test('simultaneous human or watcher resolution is not reported as approval by this process',async()=>{
    const f=fixture(); f.row.pendingPermissions=[f.edit(1),f.edit(2)];
    f.port.allow=async id=>{
      f.sent.push(id);
      f.row.pendingPermissions=f.row.pendingPermissions?.filter(q=>q.id!==id);
      return {requestId:id,agentId:agent,resolution:id===req(1)?{behavior:'deny'}:{behavior:'allow',updatedPermissions:[{}]}};
    };
    expect(await f.run('--edit-existing',f.file)).toBe(0);
    expect(f.events.filter(e=>e.state==='other-resolution-observed')).toHaveLength(2);
    expect(f.events.map(e=>e.state)).not.toContain('allowed-once-observed');
  });

  test('duplicate IDs, idle restart, missing or linked files and invalid switches are refused',async()=>{
    const f=fixture();f.row.pendingPermissions=[f.edit(1),f.edit(1)];
    expect(await f.run('--edit-existing',f.file)).toBe(0);
    expect(await f.run('--craft-read-only')).toBe(1);
    const link=f.file+'.link';symlinkSync(f.file,link);
    expect(await f.run('--edit-existing',link)).toBe(1);
    expect(await f.run('--edit-existing',f.file+'.missing')).toBe(1);
    expect(await f.run('--edit-existing','relative')).toBe(2);
    expect(await f.run('--craft-read-only','--craft-read-only')).toBe(2);
    expect(await f.run('--anything')).toBe(2);
    expect(f.sent).toEqual([]);
  });

  test('ends at one hour even when a new approval appears at the deadline',async()=>{
    const f=fixture();f.port.wait=async()=>{f.advance(3_600_001);f.row.pendingPermissions=[f.edit(1)];};
    expect(await f.run('--edit-existing',f.file)).toBe(1);expect(f.events.at(-1)?.state).toBe('expired');
    expect(f.sent).toEqual([]);
  });
});
