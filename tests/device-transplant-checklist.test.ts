import {describe,expect,test} from 'bun:test';
import {
  buildTransplantChecklist,DEVICE_TRANSPLANT_CHECKLIST_MAX,quoteTransplantShellArg,safeBranchName,safeSecretName,
  type DeviceTransplantChecklistItem,type DeviceTransplantChecklistTarget,
} from '../src/deviceTransplantChecklist';

const SHA='d'.repeat(40);
function item(over:Partial<DeviceTransplantChecklistItem>={}):DeviceTransplantChecklistItem{
  return {itemKey:'k1',name:'app',relPath:'app',ignoredSecretNames:[],lfs:false,submodules:[],worktrees:[{key:'main',relPath:'app',branch:'main',head:SHA}],...over};
}
const macTarget=(over:Partial<DeviceTransplantChecklistTarget>={}):DeviceTransplantChecklistTarget=>
  ({itemKey:'k1',folderPath:'/Users/new/p/app',targetRootPath:'/Users/new/p',clearedCommands:[],...over});
const GLOBAL_MAC=['cli:gh','cli:claude','cli:codex','cli:hermes','cli:agy','supabase:check','agent-instructions:consent','phone:pair','ops-mcp:reconnect','personal-data:not-moved'];

describe('device-wide steps',()=>{
  test('Mac target: CLI logins, Supabase, consent, phone, OPS MCP, personal data note — in a fixed order',()=>{
    const list=buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'darwin',items:[]});
    expect(list.map(e=>e.id)).toEqual(GLOBAL_MAC);
    expect(list.find(e=>e.id==='cli:gh')!.command).toBe('gh auth login');
    expect(list.find(e=>e.id==='cli:codex')!.command).toBe('codex login');
    expect(list.every(e=>e.state==='todo'&&e.title.length>0)).toBe(true);
  });
  test('Windows target adds signed build and opsReceiveReady; known-true marks done',()=>{
    const ids=(s?:{signedBuild?:boolean|null;opsReceiveReady?:boolean|null})=>buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'win32',items:[],targetState:s});
    const list=ids();
    expect(list.map(e=>e.id)).toEqual([...GLOBAL_MAC.slice(0,-1),'windows:signed-build','windows:ops-receive','personal-data:not-moved']);
    expect(list.filter(e=>e.kind.startsWith('windows')).map(e=>e.state)).toEqual(['todo','todo']);
    const done=ids({signedBuild:true,opsReceiveReady:null});
    expect(done.find(e=>e.id==='windows:signed-build')!.state).toBe('done');
    expect(done.find(e=>e.id==='windows:ops-receive')!.state).toBe('todo');
    expect(ids({opsReceiveReady:false}).find(e=>e.id==='windows:ops-receive')!.state).toBe('todo');
  });
});

describe('per-project steps',()=>{
  test('secret files by name only, deduped and sorted; unsafe names dropped',()=>{
    const list=buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'darwin',targets:[macTarget()],
      items:[item({ignoredSecretNames:['keys\\dev.pem','.env.local','.env.local','../../etc/passwd','/abs/.env','C:\\x.env','a\nb','']})]});
    const secrets=list.filter(e=>e.kind==='secret');
    expect(secrets.map(e=>e.id)).toEqual(['secret:k1:.env.local','secret:k1:keys/dev.pem']);
    expect(secrets[0]).toMatchObject({itemKey:'k1',project:'app',cwd:'/Users/new/p/app',command:null});
    expect(secrets[0]!.title).toContain('.env.local');
  });
  test('cross-OS cleared commands become one entry naming the fields, never the command text',()=>{
    const list=buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'win32',items:[item()],
      targets:[{itemKey:'k1',folderPath:'C:\\p\\app',targetRootPath:'C:\\p',clearedCommands:['terminalCommand','commandPath']}]});
    const run=list.filter(e=>e.kind==='run-command');
    expect(run).toHaveLength(1);
    expect(run[0]!.title).toContain('Windows');
    expect(run[0]!.title).toContain('.command 파일 경로');
    expect(run[0]!.title).toContain('터미널 실행 명령');
    expect(run[0]!.command).toBeNull();
    expect(buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'darwin',items:[item()],targets:[macTarget()]}).some(e=>e.kind==='run-command')).toBe(false);
  });
  test('LFS and submodules get their git commands in the project folder',()=>{
    const subs=Array.from({length:10},(_,i)=>`vendor/m${i}`);
    const list=buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'darwin',targets:[macTarget()],items:[item({lfs:true,submodules:[...subs,'vendor/m0']})]});
    expect(list.find(e=>e.kind==='lfs')).toMatchObject({command:'git lfs pull',cwd:'/Users/new/p/app'});
    const sub=list.find(e=>e.kind==='submodule')!;
    expect(sub).toMatchObject({command:'git submodule update --init --recursive',cwd:'/Users/new/p/app'});
    expect(sub.title).toContain('외 2개');
  });
  test('linked worktrees: git worktree add <path> <branch>; main worktree excluded; detached uses --detach',()=>{
    const list=buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'darwin',targets:[macTarget()],items:[item({worktrees:[
      {key:'main',relPath:'app',branch:'main',head:SHA},
      {key:'wt-1',relPath:'app/.claude/worktrees/feat',branch:'feature/x',head:SHA},
      {key:'wt-2',relPath:'app-hotfix',branch:null,head:SHA},
      {key:'wt-3',relPath:'my work',branch:"it's",head:SHA},
      {key:'wt-4',relPath:'../escape',branch:'b',head:SHA},
      {key:'wt-5',relPath:'x',branch:'--upload-pack=evil',head:SHA},
    ]})]});
    const wts=list.filter(e=>e.kind==='worktree');
    expect(wts.map(e=>[e.id,e.command])).toEqual([
      ['worktree:k1:wt-1','git worktree add /Users/new/p/app/.claude/worktrees/feat feature/x'],
      ['worktree:k1:wt-2',`git worktree add --detach /Users/new/p/app-hotfix ${SHA}`],
      ['worktree:k1:wt-3',"git worktree add '/Users/new/p/my work' 'it'\\''s'"],
      ['worktree:k1:wt-4',null],
      ['worktree:k1:wt-5',null],
    ]);
  });
  test('worktree commands are quoted for the target shell',()=>{
    const list=buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'win32',items:[item({worktrees:[{key:'wt-1',relPath:'My Work\\wt',branch:'feat/a',head:SHA}]})],
      targets:[{itemKey:'k1',folderPath:'C:\\Users\\new\\p\\app',targetRootPath:'C:\\Users\\new\\p',clearedCommands:[]}]});
    expect(list.find(e=>e.kind==='worktree')!.command).toBe("git worktree add 'C:\\Users\\new\\p\\My Work\\wt' feat/a");
    const mac=buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'darwin',targets:[macTarget()],items:[item({worktrees:[{key:'wt-1',relPath:"o'k dir",branch:'b',head:SHA}]})]});
    expect(mac.find(e=>e.kind==='worktree')!.command).toBe("git worktree add '/Users/new/p/o'\\''k dir' b");
  });
  test('without a mapped folder, folder-bound steps still appear but without a path',()=>{
    const list=buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'darwin',items:[item({lfs:true,ignoredSecretNames:['.env'],worktrees:[{key:'wt-1',relPath:'x',branch:'b',head:SHA}]})]});
    expect(list.find(e=>e.kind==='lfs')!.cwd).toBeNull();
    expect(list.find(e=>e.kind==='worktree')!.command).toBeNull();
    expect(list.find(e=>e.kind==='secret')!.cwd).toBeNull();
  });
});

describe('order, dedupe, bounds',()=>{
  test('global first, then projects by name; deterministic for the same input',()=>{
    const items=[item({itemKey:'kb',name:'beta',lfs:true}),item({itemKey:'ka',name:'alpha',ignoredSecretNames:['.env'],lfs:true}),item({itemKey:'ka',name:'alpha-dup',lfs:true})];
    const a=buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'darwin',items});
    const b=buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'darwin',items});
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.slice(GLOBAL_MAC.length).map(e=>e.id)).toEqual(['secret:ka:.env','lfs:ka','lfs:kb']);
    expect(new Set(a.map(e=>e.id)).size).toBe(a.length);
  });
  test('includeItemKeys limits the projects',()=>{
    const list=buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'darwin',includeItemKeys:new Set(['kb']),
      items:[item({itemKey:'ka',lfs:true}),item({itemKey:'kb',name:'b',lfs:true})]});
    expect(list.filter(e=>e.kind==='lfs').map(e=>e.itemKey)).toEqual(['kb']);
  });
  test('bounded: device-wide steps are kept, the tail is cut with one truncated entry',()=>{
    const items=Array.from({length:20},(_,i)=>item({itemKey:`k${String(i).padStart(2,'0')}`,name:`p${String(i).padStart(2,'0')}`,
      ignoredSecretNames:Array.from({length:30},(_,j)=>`.env.${j}`)}));
    const list=buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'win32',items});
    expect(list).toHaveLength(DEVICE_TRANSPLANT_CHECKLIST_MAX);
    expect(list.at(-1)).toMatchObject({id:'truncated',kind:'truncated'});
    expect(list.at(-1)!.title).toContain(`${20*30+12-(DEVICE_TRANSPLANT_CHECKLIST_MAX-1)}개`);
    expect(list.slice(0,12).map(e=>e.kind)).not.toContain('secret');
    expect(list.filter(e=>e.kind==='cli-login')).toHaveLength(5);
  });
  test('secret names per project are capped at 64',()=>{
    const list=buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'darwin',items:[item({ignoredSecretNames:Array.from({length:100},(_,i)=>`s${String(i).padStart(3,'0')}`)})]});
    expect(list.filter(e=>e.kind==='secret')).toHaveLength(64);
  });
});

describe('helpers',()=>{
  test('safeSecretName',()=>{
    expect(safeSecretName('keys\\a.pem')).toBe('keys/a.pem');
    for(const v of ['../x','/x','C:\\x','a//b','',' ','x\u0000',7,null,'a'.repeat(300)])expect(safeSecretName(v)).toBeNull();
  });
  test('safeBranchName',()=>{
    for(const v of ['main','feature/x','agentstoz/restore/abcd1234/main','v1.2'])expect(safeBranchName(v)).toBe(v);
    for(const v of ['-x','--upload-pack=x','a b','a..b','a~1','a^','a:b','a?','a*','a[','a\\b','/a','a/','a.lock','a.','a@{1}','a//b',null,''])expect(safeBranchName(v)).toBeNull();
  });
  test('quoteTransplantShellArg',()=>{
    expect(quoteTransplantShellArg('/a/b-c_d.e','darwin')).toBe('/a/b-c_d.e');
    expect(quoteTransplantShellArg('a b','darwin')).toBe("'a b'");
    expect(quoteTransplantShellArg("o'k",'linux')).toBe("'o'\\''k'");
    expect(quoteTransplantShellArg('C:\\a\\b','win32')).toBe('C:\\a\\b');
    expect(quoteTransplantShellArg("C:\\o'k dir",'win32')).toBe("'C:\\o''k dir'");
    expect(quoteTransplantShellArg('-x','darwin')).toBe("'-x'");
  });
  test('a crafted branch name cannot leave PowerShell\'s quotes, and cmd.exe metacharacters get no command at all',()=>{
    // PowerShell also closes a single-quoted string on ‘ ’ ‚ ‛.
    const crafted='x’;Start-Process("calc");’';
    expect(quoteTransplantShellArg(crafted,'win32')).toBe("'x’’;Start-Process(\"calc\");’’'");
    for(const v of ['a&b','a|b','a<b','a>b','a^b','%PATH%','a\nb'])expect(quoteTransplantShellArg(v,'win32')).toBeNull();
    expect(quoteTransplantShellArg('a\nb','darwin')).toBeNull();
    const entries=buildTransplantChecklist({sourcePlatform:'darwin',targetPlatform:'win32',
      items:[{itemKey:'k'.repeat(64),name:'p',relPath:'p',ignoredSecretNames:[],lfs:false,submodules:[],
        worktrees:[{key:'wt1',relPath:'p-wt',branch:crafted,head:'a'.repeat(40)},{key:'wt2',relPath:'p-wt2',branch:'a&calc',head:'b'.repeat(40)}]}],
      targets:[{itemKey:'k'.repeat(64),folderPath:'C:\\root\\p',targetRootPath:'C:\\root',clearedCommands:[]}]});
    const wt=entries.filter(e=>e.kind==='worktree');
    expect(wt[0]!.command).toBe("git worktree add C:\\root\\p-wt 'x’’;Start-Process(\"calc\");’’'");
    expect(wt[1]!.command).toBeNull();
  });
});
