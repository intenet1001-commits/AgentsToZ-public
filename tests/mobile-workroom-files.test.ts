import {expect,test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,realpathSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createMobileWorkroomFilesReader} from '../src/mobileWorkroomFilesHost';
import {createMobileWorkspaceGateway} from '../src/mobileWorkspaceGateway';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult,type MobileWorkspaceRequest,type MobileWorkspaceScope} from '../src/mobileWorkspaceProtocol';
import {MOBILE_FILES_COMMUNITY_REFUSAL,MOBILE_FILES_PERMISSION,type MobileFileAction,type MobileFileLane} from '../src/mobileWorkroomFilesProtocol';

const targetId='targetId-0001',owner='phone-0001';
function request(action:MobileFileAction,fileId?:string,fileLane?:MobileFileLane):MobileWorkspaceRequest {
  return {operation:'workspace',requestId:crypto.randomUUID(),targetId,workspace:{action,...(fileId?{fileId}:{}),...(fileLane?{fileLane}:{})}};
}
function checkout(){
  const parent=realpathSync(mkdtempSync(join(tmpdir(),'agentstoz-mobile-files-'))),root=join(parent,'project');mkdirSync(root);
  const git=(...args:string[])=>execFileSync('/usr/bin/git',args,{cwd:root,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',LC_ALL:'C'},stdio:['ignore','pipe','pipe']});
  const put=(name:string,text:string)=>writeFileSync(join(root,name),text);
  git('init','-q');git('config','user.name','Test Agent');git('config','user.email','agent@example.invalid');
  return {root,parent,git,put,commit(){git('add','.');git('commit','-qm','tracked');},close(){rmSync(parent,{recursive:true,force:true});}};
}
const list=(result:Awaited<ReturnType<ReturnType<typeof createMobileWorkroomFilesReader>>>)=>{
  if(!('entries' in result))throw Error('expected rows');return result.entries;
};
const content=(result:Awaited<ReturnType<ReturnType<typeof createMobileWorkroomFilesReader>>>)=>{
  if(!('content' in result))throw Error('expected content');return result.content;
};

test('a real worktree shows tracked source only, separates staged and live changes and explains a rename',async()=>{
  const f=checkout();
  try{
    f.put('app.ts','export const name = "old";\n');f.put('before.ts','export const stable = true;\n');
    f.put('gone.ts','export const removed = true;\n'); f.put('.env','NEVER_EXPORT=hidden\n');f.put('credentials.json','{ "value": "hidden" }');
    f.put('secret-example.ts','hidden');f.put('passwords.txt','hidden');f.commit();
    f.put('app.ts','export const name = "staged";\n');f.git('add','app.ts');f.put('app.ts','export const name = "live";\n');
    f.git('mv','before.ts','after.ts');f.git('rm','gone.ts');f.put('new.ts','untracked');
    const read=createMobileWorkroomFilesReader(async()=>({cwd:f.root}));
    const files=list(await read(request('files.list'),targetId,owner,()=>true));
    expect(files.map(row=>row.label)).toEqual(['after.ts','app.ts']);
    const app=files.find(row=>row.label==='app.ts')!;
    expect(content(await read(request('files.read',app.id),targetId,owner,()=>true)).text).toContain('"live"');
    const changes=list(await read(request('changes.list'),targetId,owner,()=>true));
    expect(changes).toMatchObject([{label:'after.ts',before:'before.ts',staged:'renamed',worktree:'unchanged'},
      {label:'app.ts',staged:'modified',worktree:'modified'},{label:'gone.ts',staged:'deleted',worktree:'unchanged'}]);
    const staged=content(await read(request('changes.read',app.id,'index'),targetId,owner,()=>true));
    expect(staged.text).toContain('"old"');expect(staged.text).toContain('"staged"');expect(staged.text).not.toContain('"live"');
    const live=content(await read(request('changes.read',app.id,'worktree'),targetId,owner,()=>true));
    expect(live.text).toContain('"staged"');expect(live.text).toContain('"live"');
    await expect(read(request('files.read',app.id),targetId,'other-phone',()=>true)).rejects.toThrow();
    await expect(read(request('files.read',app.id),'other-target',owner,()=>true)).rejects.toThrow();
    await expect(read(request('files.read',app.id),targetId,owner,()=>false)).rejects.toThrow();
    expect(f.git('status','--porcelain').toString()).toContain('MM app.ts');
    for(let i=0;i<25;i++)f.put(`more-${i.toString().padStart(2,'0')}.ts`,'export const line = "added";');
    f.put('zzz-find-me.ts','export const searchable = true;');f.git('add','.');
    expect(await read(request('files.list'),targetId,owner,()=>true)).toMatchObject({more:true});
    const search=request('files.list');search.workspace.query='FIND-ME';
    expect(list(await read(search,targetId,owner,()=>true))).toMatchObject([{label:'zzz-find-me.ts'}]);
    const oldName=request('changes.list');oldName.workspace.query='before.ts';
    expect(list(await read(oldName,targetId,owner,()=>true))).toMatchObject([{label:'after.ts',before:'before.ts'}]);
  }finally{f.close();}
});

test('read preview rejects symlinks, disguised secrets, and does not run a Git filter',async()=>{
  const f=checkout();
  try{
    mkdirSync(join(f.root,'parent'));f.put('parent/app.ts','local\n');f.put('ordinary.ts','first\n');f.put('link.ts','regular\n');f.commit();
    const read=createMobileWorkroomFilesReader(async()=>({cwd:f.root}));
    const files=list(await read(request('files.list'),targetId,owner,()=>true));
    const outside=join(f.parent,'outside');mkdirSync(outside);writeFileSync(join(outside,'app.ts'),'outside-local-secret');
    renameSync(join(f.root,'parent'),join(f.root,'original'));symlinkSync(outside,join(f.root,'parent'));
    rmSync(join(f.root,'link.ts'));symlinkSync(join(outside,'app.ts'),join(f.root,'link.ts'));
    f.put('ordinary.ts','const password = "small-secret";\n');f.git('add','ordinary.ts');
    const marker=join(f.parent,'executed');
    f.put('.gitattributes','*.ts filter=malicious\n');f.git('config','filter.malicious.clean',`touch ${marker}`);
    for(const row of files)expect(content(await read(request('files.read',row.id),targetId,owner,()=>true))).toMatchObject({state:'withheld',text:''});
    const diff=content(await read(request('changes.read',files.find(row=>row.label==='ordinary.ts')!.id,'index'),targetId,owner,()=>true));
    expect(diff).toMatchObject({state:'withheld',text:''});
    expect(()=>readFileSync(marker)).toThrow();
  }finally{f.close();}
});

test('a real linked worktree passes, while foreign alternates and symlinked object metadata fail closed',async()=>{
  const f=checkout();
  try{
    f.put('tracked.ts','export const tracked = true;\n');f.commit();
    const linked=join(f.parent,'linked');f.git('worktree','add','-qb','linked',linked);
    const read=createMobileWorkroomFilesReader(async()=>({cwd:linked}));
    const row=list(await read(request('files.list'),targetId,owner,()=>true))[0]!;
    expect(content(await read(request('files.read',row.id),targetId,owner,()=>true)).text).toContain('tracked = true');
    const objects=join(f.root,'.git','objects'),foreign=join(f.parent,'foreign');mkdirSync(foreign);
    const alternate=join(objects,'info','alternates');writeFileSync(alternate,foreign+'\n');
    await expect(read(request('files.list'),targetId,owner,()=>true)).rejects.toThrow();
    rmSync(alternate);
    const pack=join(objects,'pack');rmSync(pack,{recursive:true});symlinkSync(foreign,pack);
    await expect(read(request('files.list'),targetId,owner,()=>true)).rejects.toThrow();
  }finally{f.close();}
});

test('the workspace protocol and gateway require the direct, live target and the separate files.read scope',async()=>{
  expect(()=>normalizeMobileWorkspaceRequest({...request('files.read','1'.repeat(64)),workspace:{action:'files.read',path:'/tmp/id_rsa'}})).toThrow();
  expect(()=>normalizeMobileWorkspaceRequest(request('changes.read','1'.repeat(64)))).toThrow();
  expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:'files.list',files:{entries:[{id:'1'.repeat(64),label:'/private/test',staged:'unchanged',worktree:'unchanged'}],more:false}})).toThrow();
  expect(normalizeMobileWorkspaceResult({kind:'workspace',action:'changes.list',files:{entries:[
    {id:'1'.repeat(64),label:'after.ts',before:'before.ts',staged:'unchanged',worktree:'renamed'}],more:false}})).toMatchObject({files:{more:false}});
  let scopes:MobileWorkspaceScope[]=['records.read'],allowed=true,active=true,revoke=false,calls=0;
  const gateway=createMobileWorkspaceGateway({terminal:async()=>{throw Error('unexpected PTY');},active:()=>active,
    resolve:async()=>[{controlId:targetId,runtimeTargetId:'internal'}],
    consent:async()=>({targetIds:new Set(allowed?['internal']:[]),workspaceScopes:scopes,isActive:()=>active,requestOwner:owner}),
    perform:async()=>{throw Error('unexpected workspace result');},files:async(_request,id,who,check)=>{
      calls++;expect(id).toBe('internal');expect(who).toBe(owner);expect(check()).toBe(true);if(revoke)active=false;return {entries:[],more:false};
    }});
  await expect(gateway(request('files.list'),[],owner)).rejects.toThrow(MOBILE_FILES_PERMISSION);
  scopes=['files.read'];allowed=false;
  await expect(gateway(request('files.list'),[],owner)).rejects.toThrow(MOBILE_FILES_PERMISSION);
  allowed=true;
  await expect(gateway(request('files.list'),[],owner,()=>true,'another-mac')).rejects.toThrow(MOBILE_FILES_COMMUNITY_REFUSAL);
  expect(calls).toBe(0);
  expect(await gateway(request('files.list'),[],owner)).toMatchObject({files:{entries:[],more:false}});
  revoke=true;await expect(gateway(request('files.list'),[],owner)).rejects.toThrow(MOBILE_FILES_PERMISSION);
});

// 「변경 보기」 (2026-12-07): the +/− counts under an opened change come from the Mac's one-hunk preview.
test('the diff counts read only the lines after the @@ header, and say so when the preview was cut',async()=>{
  const {mobileWorkroomDiffStats,mobileWorkroomDiffStatsText}=await import('../src/mobileWorkroomDiffStats');
  expect(mobileWorkroomDiffStats('@@ -1,3 +1,4 @@\n a\n-b\n+c\n+d\n e')).toEqual({added:2,removed:1});
  // A context line that starts with a space and text that looks like a marker inside a line do not count.
  expect(mobileWorkroomDiffStats('@@ -1,2 +1,2 @@\n --- not removed\n +++ not added\n-x\n+--- added')).toEqual({added:1,removed:1});
  // Anything before the header is not part of the hunk.
  expect(mobileWorkroomDiffStats('+ignored\n-ignored\n@@ -1 +1 @@\n+y')).toEqual({added:1,removed:0});
  expect(mobileWorkroomDiffStats('')).toBeNull();
  expect(mobileWorkroomDiffStats('export const a = 1;')).toBeNull();
  expect(mobileWorkroomDiffStatsText('@@ -1,3 +1,4 @@\n a\n-b\n+c\n+d',false)).toBe('+2 −1');
  expect(mobileWorkroomDiffStatsText('@@ -1,3 +1,4 @@\n a\n-b\n+c\n+d',true)).toBe('+2 −1 이상 · 미리보기 기준');
  expect(mobileWorkroomDiffStatsText('',true)).toBeNull();
  // A real change read through the Mac's reader.
  const f=checkout();
  try{
    f.put('app.ts','export const a = 1;\nexport const name = "old";\nexport const z = 0;\n');f.commit();
    f.put('app.ts','export const a = 1;\nexport const name = "new";\nexport const more = true;\nexport const z = 0;\n');
    const read=createMobileWorkroomFilesReader(async()=>({cwd:f.root}));
    const [row]=list(await read(request('changes.list'),targetId,owner,()=>true));
    const live=content(await read(request('changes.read',row!.id,'worktree'),targetId,owner,()=>true));
    expect(mobileWorkroomDiffStatsText(live.text,live.truncated)).toBe('+2 −1');
  }finally{f.close();}
});

test('「변경 보기」 wiring: the strip\'s entry starts in the 변경 view, reads once per opening, and never says 「이번 턴 변경」',()=>{
  const panel=readFileSync(new URL('../src/RemoteWorkroomFilesPanel.tsx',import.meta.url),'utf8');
  expect(panel).toContain("if(!startView||started.current||!id||availability!=='ready'||!online)return;");
  expect(panel).toContain('started.current=true;');
  expect(panel.match(/fetchList\(startView\)/g)?.length).toBe(1);
  // The start read is a list; a change is read only when the person opens one.
  expect(panel).not.toMatch(/useEffect\([^)]*read\(/);
  // A list narrowed by 「찾기」 is 「찾은 변경 N개」, never the folder's count (review 2026-12-07).
  expect(panel).toContain("const heading=view==='files'?'파일':rows?`${listQuery?'찾은 변경':'변경'} ${rows.length}개${more?' 이상':''}`:'변경';");
  expect(panel).toContain('setFilter(query);setListQuery(query);');
  // The entry tells its holder when its dialog opens, closes or unmounts open.
  expect(panel).toContain('useEffect(()=>{if(!open)return;told.current?.(true);return()=>told.current?.(false);},[open]);');
  const ui=readFileSync(new URL('../src/AiTerminalPanel.tsx',import.meta.url),'utf8');
  expect(ui).toContain('changes={mobileFiles&&workspaceTransport?<RemoteWorkroomFilesEntry key={`${sessionScope}:${activeSession.id}:${activeSession.targetId}:${phoneOnline}`} startView="changes" triggerLabel="변경 보기" triggerTestId="workroom-live-changes"');
  // (The desktop's turn-end strip has its own 「이번 턴 변경」 from the turn's own record; the phone's entry reads the folder.)
  const slot=ui.slice(ui.indexOf('changes={mobileFiles&&workspaceTransport?'),ui.indexOf(':undefined}/>}',ui.indexOf('changes={mobileFiles&&workspaceTransport?')));
  for(const source of [panel,slot,readFileSync(new URL('../src/WorkroomLiveStrip.tsx',import.meta.url),'utf8')])expect(source).not.toContain('이번 턴 변경');
});
