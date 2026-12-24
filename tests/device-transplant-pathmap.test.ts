import {describe,expect,test} from 'bun:test';
import {
  checkTreeForTarget,detectTransplantPortCollisions,findCaseCollisions,hasTrailingDotOrSpace,hasWindowsForbiddenChar,isCrossOsTransplant,
  isWindowsReservedName,mapTransplantItems,pairTransplantRoots,parseLsTreeOutput,readTransplantTrees,transplantCommands,
  transplantTargetFolderPath,unquoteGitPath,validateTransplantRelPath,WINDOWS_MAX_PATH_CHARS,
  type DeviceTransplantItemInput,type DeviceTransplantRootPair,type DeviceTransplantTargetRoot,type DeviceTransplantTreeEntry,
} from '../src/deviceTransplantPathMap';

const MAC_ROOTS:DeviceTransplantTargetRoot[]=[{id:'t1',name:'product_2026',path:'/Users/new/product_2026'},{id:'t2',name:'labs',path:'/Users/new/labs'}];
const WIN_ROOTS:DeviceTransplantTargetRoot[]=[{id:'w1',name:'product_2026',path:'C:\\Users\\new\\product_2026'}];
const codes=(ws:{code:string}[])=>ws.map(w=>w.code);
function confirmed(roots:DeviceTransplantTargetRoot[],sourceKey='r1',targetId=roots[0]!.id):DeviceTransplantRootPair[]{
  return pairTransplantRoots([{rootKey:sourceKey,name:'product_2026'}],roots,{[sourceKey]:targetId});
}
const item=(over:Partial<DeviceTransplantItemInput>={}):DeviceTransplantItemInput=>({itemKey:'k1',name:'app',rootKey:'r1',relPath:'app',...over});
const tree=(...paths:string[]):DeviceTransplantTreeEntry[]=>paths.map(path=>({path,mode:'100644'}));

describe('root pairing',()=>{
  test('same name is only suggested until a person confirms',()=>{
    const pairs=pairTransplantRoots([{rootKey:'r1',name:'product_2026'}],MAC_ROOTS);
    expect(pairs).toEqual([{sourceRootKey:'r1',sourceName:'product_2026',targetRootId:'t1',targetName:'product_2026',targetPath:'/Users/new/product_2026',state:'suggested',reason:null}]);
    expect(pairTransplantRoots([{rootKey:'r1',name:'product_2026'}],MAC_ROOTS,{r1:'t1'})[0]!.state).toBe('confirmed');
  });
  test('case-insensitive name match when no exact match; exact wins over loose',()=>{
    expect(pairTransplantRoots([{rootKey:'r1',name:'Product_2026 '}],MAC_ROOTS)[0]!.targetRootId).toBe('t1');
    const roots=[...MAC_ROOTS,{id:'t3',name:'PRODUCT_2026',path:'/x/P'}];
    expect(pairTransplantRoots([{rootKey:'r1',name:'PRODUCT_2026'}],roots)[0]!.targetRootId).toBe('t3');
  });
  test('ambiguous and missing names are unmatched with a reason',()=>{
    const roots=[{id:'a',name:'Work',path:'/a'},{id:'b',name:'work',path:'/b'}];
    expect(pairTransplantRoots([{rootKey:'r1',name:'WORK'}],roots)[0]).toMatchObject({state:'unmatched',reason:'AMBIGUOUS_NAME',targetRootId:null});
    expect(pairTransplantRoots([{rootKey:'r1',name:'nothing'}],roots)[0]).toMatchObject({state:'unmatched',reason:'NO_SAME_NAME'});
  });
  test('a choice can skip a root, pick another root, or name an unknown id',()=>{
    const src=[{rootKey:'r1',name:'product_2026'},{rootKey:'r2',name:'labs'},{rootKey:'r3',name:'x'}];
    const pairs=pairTransplantRoots(src,MAC_ROOTS,{r1:null,r2:'t1',r3:'nope'});
    expect(pairs.map(p=>[p.state,p.targetRootId,p.reason])).toEqual([['skipped',null,null],['confirmed','t1',null],['unmatched',null,'CHOICE_UNKNOWN']]);
  });
  test('duplicate source rootKeys are paired once',()=>{
    expect(pairTransplantRoots([{rootKey:'r1',name:'labs'},{rootKey:'r1',name:'labs'}],MAC_ROOTS)).toHaveLength(1);
  });
});

describe('relPath validation',()=>{
  test('accepts plain relative paths and normalizes backslashes',()=>{
    expect(validateTransplantRelPath('a/b/c')).toEqual({ok:true,relPath:'a/b/c',segments:['a','b','c']});
    expect(validateTransplantRelPath('a\\b\\c')).toEqual({ok:true,relPath:'a/b/c',segments:['a','b','c']});
    expect(validateTransplantRelPath('a\\b/c')).toMatchObject({ok:true,relPath:'a/b/c'});
    expect(validateTransplantRelPath('한글 폴더/앱')).toMatchObject({ok:true,relPath:'한글 폴더/앱'});
    expect(validateTransplantRelPath('.hidden/x')).toMatchObject({ok:true});
  });
  const reject:[string|null,string][]=[
    [null,'TRANSPLANT_RELPATH_MISSING'],['','TRANSPLANT_RELPATH_EMPTY'],
    ['..','TRANSPLANT_RELPATH_TRAVERSAL'],['../x','TRANSPLANT_RELPATH_TRAVERSAL'],['a/../../x','TRANSPLANT_RELPATH_TRAVERSAL'],
    ['a\\..\\..\\x','TRANSPLANT_RELPATH_TRAVERSAL'],['a/..','TRANSPLANT_RELPATH_TRAVERSAL'],
    ['/etc/x','TRANSPLANT_RELPATH_ABSOLUTE'],['\\x','TRANSPLANT_RELPATH_ABSOLUTE'],['\\\\server\\share\\x','TRANSPLANT_RELPATH_ABSOLUTE'],['//server/share','TRANSPLANT_RELPATH_ABSOLUTE'],
    ['C:\\x','TRANSPLANT_RELPATH_DRIVE'],['c:/x','TRANSPLANT_RELPATH_DRIVE'],['D:x','TRANSPLANT_RELPATH_DRIVE'],
    ['a//b','TRANSPLANT_RELPATH_EMPTY_SEGMENT'],['a/','TRANSPLANT_RELPATH_EMPTY_SEGMENT'],['a\\\\b','TRANSPLANT_RELPATH_EMPTY_SEGMENT'],
    ['./a','TRANSPLANT_RELPATH_DOT_SEGMENT'],['a/./b','TRANSPLANT_RELPATH_DOT_SEGMENT'],
    ['a\0b','TRANSPLANT_RELPATH_NUL'],['a\nb','TRANSPLANT_RELPATH_CONTROL'],['a\u007fb','TRANSPLANT_RELPATH_CONTROL'],
    ['repo/.git/x','TRANSPLANT_RELPATH_GIT_DIR'],['repo/.GIT','TRANSPLANT_RELPATH_GIT_DIR'],
    ['a/'.repeat(600),'TRANSPLANT_RELPATH_TOO_LONG'],
  ];
  for(const [value,code] of reject)test(`rejects ${JSON.stringify(value)?.slice(0,40)} as ${code}`,()=>{
    const r=validateTransplantRelPath(value);
    expect(r.ok).toBe(false);if(!r.ok){expect(r.code as string).toBe(code);expect(r.message.length).toBeGreaterThan(0);}
  });
});

describe('target folder path',()=>{
  test('joins with the target OS separator and stays inside the root',()=>{
    expect(transplantTargetFolderPath('/Users/new/p',['a','b'],'darwin')).toBe('/Users/new/p/a/b');
    expect(transplantTargetFolderPath('/Users/new/p/',['a'],'linux')).toBe('/Users/new/p/a');
    expect(transplantTargetFolderPath('C:\\Users\\new\\p',['a','b'],'win32')).toBe('C:\\Users\\new\\p\\a\\b');
    expect(transplantTargetFolderPath('C:/Users/new/p',['a'],'win32')).toBe('C:\\Users\\new\\p\\a');
    expect(transplantTargetFolderPath('\\\\nas\\share\\p',['a'],'win32')).toBe('\\\\nas\\share\\p\\a');
  });
  test('refuses a root that is not absolute for the target OS',()=>{
    expect(transplantTargetFolderPath('relative/root',['a'],'darwin')).toBeNull();
    expect(transplantTargetFolderPath('/Users/new/p',['a'],'win32')).toBeNull();
    expect(transplantTargetFolderPath('C:\\p',['a'],'darwin')).toBeNull();
    expect(transplantTargetFolderPath('/p',[],'darwin')).toBeNull();
  });
  test('a traversal segment that skipped validation still cannot leave the root',()=>{
    expect(transplantTargetFolderPath('/Users/new/p',['..','x'],'darwin')).toBeNull();
    expect(transplantTargetFolderPath('C:\\p',['..','..','x'],'win32')).toBeNull();
  });
});

describe('Windows names',()=>{
  const reserved=['CON','PRN','AUX','NUL',...[1,2,3,4,5,6,7,8,9].map(n=>`COM${n}`),...[1,2,3,4,5,6,7,8,9].map(n=>`LPT${n}`)];
  for(const name of reserved){
    test(`${name} is reserved in any case and with any extension`,()=>{
      for(const v of [name,name.toLowerCase(),name[0]+name.slice(1).toLowerCase(),`${name}.txt`,`${name.toLowerCase()}.tar.gz`,`${name} .log`,`${name}.`])
        expect(isWindowsReservedName(v)).toBe(true);
    });
  }
  test('COM¹ and CONIN$ are reserved too; near names are not',()=>{
    for(const v of ['COM¹','lpt³.x','CONIN$','conout$'])expect(isWindowsReservedName(v)).toBe(true);
    for(const v of ['COM0','LPT0','COM10','LPT10','CONSOLE','console.log','auxiliary','nullable.ts','prn2','xcon','.con','_nul','a.CON'])expect(isWindowsReservedName(v)).toBe(false);
  });
  test('every forbidden character',()=>{
    for(const ch of ['<','>',':','"','|','?','*','\u0001','\u001f'])expect(hasWindowsForbiddenChar(`a${ch}b`)).toBe(true);
    for(const v of ['a-b','a b','a.b','한글','a_b','a(1)'])expect(hasWindowsForbiddenChar(v)).toBe(false);
  });
  test('trailing dot or space',()=>{
    for(const v of ['a.','a ','a. ','a..'])expect(hasTrailingDotOrSpace(v)).toBe(true);
    for(const v of ['a','.a','a.b',' a'])expect(hasTrailingDotOrSpace(v)).toBe(false);
  });
});

describe('ls-tree parsing',()=>{
  test('full format keeps modes; name-only has null modes; quoted paths are unquoted',()=>{
    const sha='a'.repeat(40);
    const text=`100644 blob ${sha}\tsrc/a.ts\n100755 blob ${sha}\tbin/run\n120000 blob ${sha}\tlink\n160000 commit ${sha}\tvendor/sub\n100644 blob ${sha}\t"caf\\303\\251/\\"q\\".txt"\n`;
    expect(parseLsTreeOutput(text)).toEqual([
      {path:'src/a.ts',mode:'100644'},{path:'bin/run',mode:'100755'},{path:'link',mode:'120000'},{path:'vendor/sub',mode:'160000'},{path:'café/"q".txt',mode:'100644'},
    ]);
    expect(parseLsTreeOutput('a\r\nb/c\n')).toEqual([{path:'a',mode:null},{path:'b/c',mode:null}]);
  });
  test('-z output is not unquoted',()=>{
    const sha='b'.repeat(40);
    expect(parseLsTreeOutput(`100644 blob ${sha}\t"x"\u0000100755 blob ${sha}\ta\nb\u0000`)).toEqual([{path:'"x"',mode:'100644'},{path:'a\nb',mode:'100755'}]);
  });
  test('unquoteGitPath leaves plain text and handles escapes',()=>{
    expect(unquoteGitPath('plain')).toBe('plain');
    expect(unquoteGitPath('"a\\tb\\\\c"')).toBe('a\tb\\c');
  });
});

describe('tree checks for the target',()=>{
  test('case-only collisions, for files and folders, reported once per colliding prefix',()=>{
    expect(findCaseCollisions(['README.md','readme.md','src/a.ts'])).toEqual([['README.md','readme.md']]);
    expect(findCaseCollisions(['Docs/a.md','docs/b.md','docs/c.md'])).toEqual([['Docs','docs']]);
    expect(findCaseCollisions(['a/B.txt','a/b.txt','A/x'])).toEqual([['A','a']]);
    expect(findCaseCollisions(['caf\u00e9','cafe\u0301'])).toEqual([['cafe\u0301','caf\u00e9']]);
    expect(findCaseCollisions(['a','b','c/d'])).toEqual([]);
  });
  test('Windows target flags every problem with counts and bounded samples',()=>{
    const entries:DeviceTransplantTreeEntry[]=[
      {path:'ok/file.ts',mode:'100644'},{path:'docs/a:b.md',mode:'100644'},{path:'q?.txt',mode:'100644'},
      {path:'lib/aux.c',mode:'100644'},{path:'CON/x',mode:'100644'},{path:'name./x',mode:'100644'},{path:'trail ',mode:'100644'},
      {path:'bin/run.sh',mode:'100755'},{path:'link',mode:'120000'},{path:'Readme',mode:'100644'},{path:'README',mode:'100644'},
      {path:'deep/'+'x'.repeat(240),mode:'100644'},
    ];
    const ws=checkTreeForTarget(entries,'win32','C:\\Users\\new\\product_2026\\app');
    const by=Object.fromEntries(ws.map(w=>[w.code,w]));
    expect(by.WIN_FORBIDDEN_CHAR).toMatchObject({severity:'caution',count:2,samples:['docs/a:b.md','q?.txt']});
    expect(by.WIN_RESERVED_NAME).toMatchObject({count:2,samples:['CON/x','lib/aux.c']});
    expect(by.WIN_TRAILING_DOT_SPACE).toMatchObject({count:2});
    expect(by.WIN_EXECUTABLE_BIT).toMatchObject({count:1,samples:['bin/run.sh']});
    expect(by.WIN_SYMLINK).toMatchObject({count:1,samples:['link']});
    expect(by.CASE_COLLISION).toMatchObject({severity:'caution',count:1,samples:['README ↔ Readme']});
    expect(by.WIN_PATH_TOO_LONG).toMatchObject({count:1});
    expect(by.WIN_AUTOCRLF_NOTE).toMatchObject({severity:'info'});
  });
  test('path length counts the target folder and the separator; 259 is fine, 260 is too long',()=>{
    const folder='C:\\p';// 4 chars + 1 separator
    const at=(n:number)=>tree('x'.repeat(n-5));
    expect(codes(checkTreeForTarget(at(WINDOWS_MAX_PATH_CHARS),'win32',folder))).not.toContain('WIN_PATH_TOO_LONG');
    expect(codes(checkTreeForTarget(at(WINDOWS_MAX_PATH_CHARS+1),'win32',folder))).toContain('WIN_PATH_TOO_LONG');
  });
  test('samples are bounded to 8',()=>{
    const ws=checkTreeForTarget(tree(...Array.from({length:30},(_,i)=>`f${i}?`)),'win32','C:\\p');
    const w=ws.find(x=>x.code==='WIN_FORBIDDEN_CHAR')!;
    expect(w.count).toBe(30);expect(w.samples).toHaveLength(8);
  });
  test('a clean tree on Windows has only the autocrlf note; macOS checks case only; Linux nothing',()=>{
    expect(codes(checkTreeForTarget(tree('src/a.ts','b.txt'),'win32','C:\\p'))).toEqual(['WIN_AUTOCRLF_NOTE']);
    expect(codes(checkTreeForTarget(tree('a:b','CON','A','a'),'darwin','/p'))).toEqual(['CASE_COLLISION']);
    expect(checkTreeForTarget(tree('a:b','CON','A','a'),'linux','/p')).toEqual([]);
  });
  test('readTransplantTrees uses the injected reader, parses text and maps failures to null',async()=>{
    const sha='c'.repeat(40),seen:string[]=[];
    const trees=await readTransplantTrees([{itemKey:'a',sha},{itemKey:'b',sha},{itemKey:'c',sha:'not-a-sha'},{itemKey:'a',sha}],async({itemKey})=>{
      seen.push(itemKey);
      if(itemKey==='b')throw new Error('boom');
      return `100755 blob ${sha}\trun\n`;
    });
    expect(seen).toEqual(['a','b']);
    expect(trees.get('a')).toEqual([{path:'run',mode:'100755'}]);
    expect(trees.get('b')).toBeNull();expect(trees.get('c')).toBeNull();
  });
});

describe('commands and ports',()=>{
  test('same OS keeps commands; different or unknown OS clears both and names them',()=>{
    const cmds={commandPath:'/Users/old/app/run.command',terminalCommand:'bun run dev'};
    expect(transplantCommands(cmds,'darwin','darwin')).toEqual({commands:cmds,cleared:[]});
    expect(transplantCommands(cmds,'darwin','win32')).toEqual({commands:{commandPath:null,terminalCommand:null},cleared:['commandPath','terminalCommand']});
    expect(transplantCommands(cmds,'win32','darwin').cleared).toEqual(['commandPath','terminalCommand']);
    expect(transplantCommands({terminalCommand:'x'},'darwin','solaris').cleared).toEqual(['terminalCommand']);
    expect(transplantCommands({commandPath:'  ',terminalCommand:null},'darwin','win32')).toEqual({commands:{commandPath:null,terminalCommand:null},cleared:[]});
    expect(transplantCommands(null,'darwin','win32').cleared).toEqual([]);
    expect(isCrossOsTransplant('darwin','darwin')).toBe(false);
    expect(isCrossOsTransplant('linux','darwin')).toBe(true);
  });
  test('port collisions with existing projects and between transplanted items',()=>{
    const ws=detectTransplantPortCollisions(
      [{itemKey:'a',port:3000},{itemKey:'b',port:3000},{itemKey:'c',port:5173},{itemKey:'d',port:8080},{itemKey:'e',port:0},{itemKey:'f',port:null}],
      [{id:'x',name:'이미 있는 앱',port:5173},{id:'y',name:'',port:3000},{id:'z',name:'포트 없음'},{id:'w',name:'bad',port:70000}]);
    expect(codes(ws.get('a')!)).toEqual(['PORT_IN_USE','PORT_DUPLICATE_IN_TRANSPLANT']);
    expect(ws.get('a')![0]!.samples).toEqual(['y']);
    expect(codes(ws.get('b')!)).toEqual(['PORT_IN_USE','PORT_DUPLICATE_IN_TRANSPLANT']);
    expect(ws.get('c')).toEqual([{code:'PORT_IN_USE',severity:'caution',message:expect.stringContaining('5173'),count:1,samples:['이미 있는 앱']}]);
    expect(ws.has('d')).toBe(false);expect(ws.has('e')).toBe(false);expect(ws.has('f')).toBe(false);
  });
});

describe('mapTransplantItems',()=>{
  test('confirmed root on the same OS is ready, with the absolute folder and commands kept',()=>{
    const m=mapTransplantItems({sourcePlatform:'darwin',targetPlatform:'darwin',roots:confirmed(MAC_ROOTS),
      items:[item({relPath:'apps\\web',commands:{terminalCommand:'bun run dev'},port:4000})],existingPorts:[{port:3001}]});
    expect(m.crossOs).toBe(false);
    expect(m.items[0]).toMatchObject({itemKey:'k1',folderPath:'/Users/new/product_2026/apps/web',rootKey:'r1',targetRootId:'t1',relPath:'apps/web',
      status:'ready',commands:{commandPath:null,terminalCommand:'bun run dev'},clearedCommands:[],port:4000,warnings:[]});
    expect(m.counts).toEqual({ready:1,caution:0,blocked:0});
  });
  test('a suggested (unconfirmed) root blocks the item but still shows where it would go',()=>{
    const m=mapTransplantItems({sourcePlatform:'darwin',targetPlatform:'darwin',roots:pairTransplantRoots([{rootKey:'r1',name:'product_2026'}],MAC_ROOTS),items:[item()]});
    expect(m.items[0]!.status).toBe('blocked');
    expect(m.items[0]!.folderPath).toBe('/Users/new/product_2026/app');
    expect(codes(m.items[0]!.warnings)).toEqual(['TRANSPLANT_ROOT_UNCONFIRMED']);
  });
  test('unmapped, skipped, missing place and bad relPath are blocked with no folder',()=>{
    const roots=pairTransplantRoots([{rootKey:'r1',name:'product_2026'},{rootKey:'r2',name:'zzz'},{rootKey:'r3',name:'labs'}],MAC_ROOTS,{r1:'t1',r3:null});
    const m=mapTransplantItems({sourcePlatform:'darwin',targetPlatform:'darwin',roots,items:[
      item({itemKey:'a',rootKey:'r2'}),item({itemKey:'b',rootKey:'r3'}),item({itemKey:'c',rootKey:null,relPath:null}),
      item({itemKey:'d',relPath:'../escape'}),item({itemKey:'e',relPath:'/abs'}),item({itemKey:'f',rootKey:'r9'}),
    ]});
    expect(m.items.map(i=>[i.itemKey,i.status,i.folderPath,codes(i.warnings)])).toEqual([
      ['a','blocked',null,['TRANSPLANT_ROOT_NOT_MAPPED']],['b','blocked',null,['TRANSPLANT_ROOT_SKIPPED']],
      ['c','blocked',null,['TRANSPLANT_RELPATH_MISSING']],['d','blocked',null,['TRANSPLANT_RELPATH_TRAVERSAL']],
      ['e','blocked',null,['TRANSPLANT_RELPATH_ABSOLUTE']],['f','blocked',null,['TRANSPLANT_ROOT_NOT_MAPPED']],
    ]);
  });
  test('an override picks another folder and counts as confirmed',()=>{
    const m=mapTransplantItems({sourcePlatform:'darwin',targetPlatform:'darwin',roots:pairTransplantRoots([{rootKey:'r1',name:'product_2026'}],MAC_ROOTS),
      targetRoots:MAC_ROOTS,items:[item({override:{targetRootId:'t2',relPath:'app-2'}}),item({itemKey:'k2',override:{targetRootId:'gone',relPath:'x'}})]});
    expect(m.items[0]).toMatchObject({status:'ready',folderPath:'/Users/new/labs/app-2',targetRootId:'t2',rootKey:null,relPath:'app-2'});
    expect(codes(m.items[1]!.warnings)).toEqual(['TRANSPLANT_ROOT_NOT_MAPPED']);
  });
  test('Mac to Windows: commands cleared (info), tree unchecked is caution, backslashes become Windows separators',()=>{
    const m=mapTransplantItems({sourcePlatform:'darwin',targetPlatform:'win32',roots:confirmed(WIN_ROOTS,'r1','w1'),
      items:[item({relPath:'apps\\web',commands:{commandPath:'/Users/old/run.command',terminalCommand:'bun dev'}})]});
    const it=m.items[0]!;
    expect(m.crossOs).toBe(true);
    expect(it.folderPath).toBe('C:\\Users\\new\\product_2026\\apps\\web');
    expect(it.commands).toEqual({commandPath:null,terminalCommand:null});
    expect(it.clearedCommands).toEqual(['commandPath','terminalCommand']);
    expect(codes(it.warnings)).toEqual(['TRANSPLANT_TREE_UNCHECKED','COMMANDS_CLEARED']);
    expect(it.status).toBe('caution');
  });
  test('Windows target with a checked tree: problems make it caution, a clean tree stays ready',()=>{
    const roots=confirmed(WIN_ROOTS,'r1','w1');
    const trees=new Map<string,DeviceTransplantTreeEntry[]|null>([['a',tree('src/a.ts')],['b',tree('aux.h','x/Nul.txt')],['c',null]]);
    const m=mapTransplantItems({sourcePlatform:'win32',targetPlatform:'win32',roots,trees,items:[item({itemKey:'a',relPath:'a'}),item({itemKey:'b',relPath:'b'}),item({itemKey:'c',relPath:'c'})]});
    expect(m.items.map(i=>[i.itemKey,i.status])).toEqual([['a','ready'],['b','caution'],['c','caution']]);
    expect(codes(m.items[1]!.warnings)).toContain('WIN_RESERVED_NAME');
    expect(codes(m.items[2]!.warnings)).toEqual(['TRANSPLANT_TREE_UNCHECKED']);
  });
  test('a relPath folder Windows cannot create is blocked on a Windows target only',()=>{
    for(const rel of ['apps/CON','apps/a:b','apps/name.','lpt1.d/x']){
      const w=mapTransplantItems({sourcePlatform:'darwin',targetPlatform:'win32',roots:confirmed(WIN_ROOTS,'r1','w1'),items:[item({relPath:rel})],trees:new Map([['k1',[]]])});
      expect(w.items[0]!.status).toBe('blocked');
      expect(codes(w.items[0]!.warnings)).toContain('TRANSPLANT_RELPATH_INVALID_ON_TARGET');
      const mac=mapTransplantItems({sourcePlatform:'darwin',targetPlatform:'darwin',roots:confirmed(MAC_ROOTS),items:[item({relPath:rel})]});
      expect(mac.items[0]!.status).toBe('ready');
    }
  });
  test('a long Windows folder path is caution',()=>{
    const m=mapTransplantItems({sourcePlatform:'win32',targetPlatform:'win32',roots:confirmed(WIN_ROOTS,'r1','w1'),items:[item({relPath:'d'.repeat(240)})],trees:new Map([['k1',[]]])});
    expect(codes(m.items[0]!.warnings)).toContain('TRANSPLANT_FOLDER_PATH_LONG');
    expect(m.items[0]!.status).toBe('caution');
  });
  test('two items into one folder are blocked; case-only difference counts on Windows and macOS, not Linux',()=>{
    const linuxRoots=[{id:'l1',name:'product_2026',path:'/home/new/p'}];
    for(const [platform,roots,id,expected] of [['darwin',MAC_ROOTS,'t1','blocked'],['win32',WIN_ROOTS,'w1','blocked'],['linux',linuxRoots,'l1','ready']] as const){
      const m=mapTransplantItems({sourcePlatform:platform,targetPlatform:platform,roots:confirmed([...roots],'r1',id),trees:new Map([['a',[]],['b',[]]]),
        items:[item({itemKey:'a',relPath:'App'}),item({itemKey:'b',relPath:'app'})]});
      expect(m.items.map(i=>i.status)).toEqual([expected,expected]);
    }
    const same=mapTransplantItems({sourcePlatform:'darwin',targetPlatform:'darwin',roots:confirmed(MAC_ROOTS),items:[item({itemKey:'a'}),item({itemKey:'b'})]});
    expect(same.items.every(i=>codes(i.warnings).includes('TRANSPLANT_TARGET_DUPLICATE'))).toBe(true);
  });
  test('nested target folders are caution on both sides',()=>{
    const m=mapTransplantItems({sourcePlatform:'darwin',targetPlatform:'darwin',roots:confirmed(MAC_ROOTS),
      items:[item({itemKey:'outer',name:'outer',relPath:'mono'}),item({itemKey:'inner',name:'inner',relPath:'mono/pkg'}),item({itemKey:'other',relPath:'monolith'})]});
    expect(m.items.map(i=>[i.itemKey,i.status])).toEqual([['outer','caution'],['inner','caution'],['other','ready']]);
    expect(m.items[0]!.warnings[0]).toMatchObject({code:'TRANSPLANT_TARGET_NESTED',samples:['inner']});
  });
  test('port collision makes the item caution and keeps the port',()=>{
    const m=mapTransplantItems({sourcePlatform:'darwin',targetPlatform:'darwin',roots:confirmed(MAC_ROOTS),items:[item({port:3001})],existingPorts:[{id:'api',name:'api',port:3001}]});
    expect(m.items[0]).toMatchObject({status:'caution',port:3001});
    expect(codes(m.items[0]!.warnings)).toEqual(['PORT_IN_USE']);
  });
  test('duplicate itemKeys keep the first; output is deterministic',()=>{
    const input={sourcePlatform:'darwin',targetPlatform:'win32',roots:confirmed(WIN_ROOTS,'r1','w1'),
      items:[item({itemKey:'a',relPath:'x'}),item({itemKey:'a',relPath:'y'}),item({itemKey:'b',relPath:'z',port:3000})],existingPorts:[{port:3000}]};
    const a=mapTransplantItems(input),b=mapTransplantItems(input);
    expect(a.items.map(i=>i.relPath)).toEqual(['x','z']);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe('검토에서 찾은 것: Windows 짧은 이름·역슬래시',()=>{
  test('a GIT~1 segment is refused on a Windows target (it can be another repository\'s .git)',()=>{
    for(const rel of ['projA/GIT~1/refs/tags','projA/git~2','x/Git~1.'] as const){
      const m=mapTransplantItems({sourcePlatform:'darwin',targetPlatform:'win32',roots:confirmed(WIN_ROOTS,'r1','w1'),items:[item({relPath:rel})],trees:new Map([['k1',[]]])});
      expect([rel,m.items[0]!.status,codes(m.items[0]!.warnings)]).toEqual([rel,'blocked',['TRANSPLANT_RELPATH_GIT_DIR','WIN_AUTOCRLF_NOTE']]);
    }
    const mac=mapTransplantItems({sourcePlatform:'darwin',targetPlatform:'darwin',roots:confirmed(MAC_ROOTS),items:[item({relPath:'projA/GIT~1'})]});
    expect(mac.items[0]!.status).toBe('ready');
  });
  test('a backslash in a repository path is a name Windows cannot check out, never a separator',()=>{
    const ws=checkTreeForTarget(tree('dir\\file.txt','ok/file.txt'),'win32','C:\\p');
    expect(ws.find(w=>w.code==='WIN_FORBIDDEN_CHAR')).toMatchObject({count:1,samples:['dir\\file.txt']});
  });
});
