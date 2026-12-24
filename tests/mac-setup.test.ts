import {afterEach,expect,spyOn,test} from 'bun:test';
import {mkdtempSync,rmSync,readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {MacSetupHost,type MacSetupEffects} from '../src/macSetupHost';
import {MAC_SETUP_TOOLS,MAC_SETUP_TURNS,macSetupPrerequisites,macSetupHandoff,macSetupPlanSummary,type MacSetupToolId,type MacSetupState} from '../src/macSetupCatalog';
import {handleMacSetup} from '../src/macSetupHttp';
import {macSetupCommand,createMacSetupEffects,commandLineToolsLabel,macSetupAdminScript,macSetupAdminArgv,publishVerifiedMacApp,findInstalledHandsApp,findInstalledHandsAppByName,bindRunningHandsApp,handsLaunchBlock,handsLaunchProof,foregroundHandsApp,verifyHandsLaunch,createHandsForegroundVerifier,handsBundleRevision} from '../src/macSetupEffects';
import type {HandsLaunchGuard} from '../src/liveHands';
import {parseHandsCall} from '../src/liveHandsCommand';
import {isMacDeveloperToolStub,macStubIsSafeToRun} from '../src/macDeveloperToolsStub';
const dirs:string[]=[];afterEach(()=>dirs.splice(0).forEach(d=>rmSync(d,{recursive:true,force:true})));
const id=()=>crypto.randomUUID();
function fixture(seed:Partial<Record<MacSetupToolId,MacSetupState>>={}){
  const dir=mkdtempSync(join(tmpdir(),'atz-mac-setup-'));dirs.push(dir);const states=new Map<MacSetupToolId,MacSetupState>(Object.entries(seed) as [MacSetupToolId,MacSetupState][]),calls:string[]=[];
  const effects:MacSetupEffects={probe:async tool=>({id:tool,state:states.get(tool)??'missing',message:'synthetic'}),install:async tool=>{calls.push('install:'+tool);states.set(tool,'installed');},launch:async tool=>{calls.push('launch:'+tool);states.set(tool,'running');}};
  const host=new MacSetupHost(dir,effects,true);return {dir,host,states,effects,calls};
}
async function settle(host:MacSetupHost,attempts=200){for(let n=0;n<attempts;n++){if(!host.status().view.active)return host.status().view;await Bun.sleep(2);}throw Error('Fixture did not settle');}
async function act(f:ReturnType<typeof fixture>,operation:string,selected?:MacSetupToolId[],requestId=id()){return f.host.act({operation,requestId,expectedRevision:f.host.status().view.revision,...(selected?{selected}:{})});}
test('a Mac with no CLI can start inside the app, installs each selected tool once and proves app execution separately',async()=>{
  const f=fixture();await act(f,'start',MAC_SETUP_TOOLS.map(t=>t.id));const view=await settle(f.host);
  expect(view.rows.filter(r=>r.id.endsWith('-app')).every(r=>r.state==='running')).toBe(true);
  expect(view.rows.filter(r=>!r.id.endsWith('-app')).every(r=>r.state==='installed')).toBe(true);
  expect(new Set(f.calls.filter(c=>c.startsWith('install'))).size).toBe(14);
  f.calls.length=0;await act(f,'start',MAC_SETUP_TOOLS.map(t=>t.id));await settle(f.host);expect(f.calls).toEqual([]);
  const raw=readFileSync(join(f.dir,'mac-setup/progress.json'),'utf8');expect(raw).not.toContain('token');expect(raw).not.toContain('command');
});
test('desktop install sends the expected bundle and developer team as a literal codesign requirement',()=>{
  const source=readFileSync(join(import.meta.dir,'../src/macSetupEffects.ts'),'utf8');
  expect(source).toContain("'-R',`=anchor apple generic and identifier");
  expect(source).toContain('certificate leaf[subject.OU] = "${team}"`,path]');
});
test('local Call resolves one exact app in its application directories and declines lookalikes',()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-installed-call-'));dirs.push(dir);
  const local=join(dir,'Applications'),system=join(dir,'System'),outside=join(dir,'Downloads');
  const safari=join(system,'Safari.app'),editor=join(local,'Visual Studio Code.app');
  for(const folder of [local,safari,editor,join(outside,'Fake.app')])mkdirSync(folder,{recursive:true});
  if(process.platform!=='win32'){
    symlinkSync(safari,join(local,'Safari.app'));
    symlinkSync(join(outside,'Fake.app'),join(local,'Fake.app'));
    symlinkSync(editor,join(local,'Other.app'));
  }
  expect(findInstalledHandsApp('사파리',[local,system])).toEqual({state:'found',path:realpathSync(safari)});
  expect(findInstalledHandsApp('visual studio code',[local,system])).toEqual({state:'found',path:realpathSync(editor)});
  for(const name of ['Visual Studio','Fake','Other','../Downloads/Fake.app'])
    expect(findInstalledHandsApp(name,[local,system])).toEqual({state:'missing'});
  mkdirSync(join(system,'Visual Studio Code.app'));
  expect(findInstalledHandsApp('Visual Studio Code',[local,system])).toEqual({state:'ambiguous'});
});
test('resolves localized and dictated whole app names, never a different Jump Desktop product',()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-hands-app-names-'));dirs.push(dir);
  const viewer=join(dir,'Jump Desktop.app'),connect=join(dir,'Jump Desktop Connect.app');
  for(const app of [viewer,connect,join(dir,'Visual Studio Code.app'),join(dir,'Example Reader.app')])
    mkdirSync(app,{recursive:true});
  for(const label of ['점프투데스크탑','점프 투 데스크톱','점프 데스크탑','Jump To Desktop','JumpDesktop'])
    expect(findInstalledHandsApp(label,[dir])).toEqual({state:'found',path:realpathSync(viewer)});
  expect(findInstalledHandsApp('점프 데스크톱 커넥트',[dir])).toEqual({state:'found',path:realpathSync(connect)});
  expect(findInstalledHandsApp('VisualStudioCode',[dir]).state).toBe('found');
  expect(findInstalledHandsApp('ExampleReader',[dir]).state).toBe('found');
  for(const label of ['Jump','Remote Desktop','../Jump Desktop','점프 커넥트','Example'])
    expect(findInstalledHandsApp(label,[dir]).state).toBe('missing');
  mkdirSync(join(dir,'JumpDesktop.app'));
  expect(findInstalledHandsApp('점프투데스크탑',[dir]).state).toBe('ambiguous');
});

test('Call opens the same installed Discord by colloquial Korean or canonical English name',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-hands-discord-'));dirs.push(dir);
  const discord=join(dir,'Discord.app');
  mkdirSync(discord);
  let metadataReads=0;
  const readNames=async()=>{metadataReads++;return [['디스코드']];};
  for(const text of ['디스코드열어','Discord 열어']){
    const command=parseHandsCall(text);
    if(command?.kind!=='open-app'||typeof command.app!=='object')throw Error('Expected installed app command');
    expect(await findInstalledHandsAppByName(command.app.installedName,[dir],readNames))
      .toEqual({state:'found',path:realpathSync(discord)});
  }
  rmSync(discord,{recursive:true});
  mkdirSync(join(dir,'Other App.app'));
  expect(await findInstalledHandsAppByName('디스코드',[dir],readNames)).toEqual({state:'missing'});
  expect(metadataReads).toBe(0);
});

test('Call finds a browser by its spoken Korean name with or without the word browser',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-hands-browser-names-'));dirs.push(dir);
  const create=(name:string)=>{const path=join(dir,name+'.app');mkdirSync(path);return realpathSync(path);};
  const aside=create('Aside'),chrome=create('Google Chrome'),edge=create('Microsoft Edge');
  let reads=0;
  const readNames=async(paths:readonly string[])=>{reads++;return paths.map(()=>[]);};
  const open=async(text:string)=>{
    const command=parseHandsCall(text);
    if(command?.kind!=='open-app'||typeof command.app!=='object')throw Error('Expected installed app command: '+text);
    return findInstalledHandsAppByName(command.app.installedName,[dir],readNames);
  };
  for(const [path,commands] of [
    [aside,['어사이드 브라우저 열어','어사이드브라우저열어','어사이드 열어줘','어사이드 브라우저 켜줘','Aside 브라우저 실행해줘','Open Aside browser']],
    [chrome,['크롬 브라우저 열어','구글 크롬 브라우저 띄워줘','Open Chrome']],
    [edge,['엣지 열어','마이크로소프트 엣지 브라우저 열어']],
  ] as const)for(const text of commands)expect([text,await open(text)]).toEqual([text,{state:'found',path}]);
  reads=0;
  expect(await open('없는 브라우저 열어')).toEqual({state:'missing'});
  expect(reads).toBe(1);
  // "브라우저" alone keeps its own command, and conversation controls stay in the conversation.
  expect(parseHandsCall('브라우저 열어')).toEqual({kind:'open-app',app:'ego-lite'});
  expect(parseHandsCall('마이크 켜줘')).toBeNull();
  expect(parseHandsCall('파인더 켜줘')).toEqual({kind:'open-app',app:{installedName:'파인더'}});
  expect(parseHandsCall('Open Finder')).toEqual({kind:'open-app',app:{installedName:'Finder'}});
});

test.each([
  // An installed app's own filename or declared name is never replaced by a usual name.
  ['Word',['Word','Microsoft Word'],{},'Word'],
  ['Word',['Word'],{},'Word'],
  ['Word',['Writer','Microsoft Word'],{Writer:['Word']},'Writer'],
  ['Word',['Microsoft Word'],{},'Microsoft Word'],
  ['Chrome',['Chrome','Google Chrome'],{},'Chrome'],
  ['Edge',['Edge','Microsoft Edge'],{},'Edge'],
  ['엣지',['엣지','Microsoft Edge'],{},'엣지'],
  ['웨일',['Naver Whale'],{'Naver Whale':['웨일']},'Naver Whale'],
  ['키노트',['Presenter','Keynote'],{Presenter:['키노트']},'Presenter'],
  // Two apps with the same own name stop, even when a usual name could pick a third.
  ['Word',['A','B','Microsoft Word'],{A:['Word'],B:['Word']},'ambiguous'],
  // The word browser is dropped only after the whole name fails.
  ['Chrome browser',['Chrome Browser','Google Chrome'],{},'Chrome Browser'],
  ['Chrome browser',['Chrome','Google Chrome'],{},'Chrome'],
  ['Chrome 브라우저',['Chrome Browser','Google Chrome Browser'],{},'Chrome Browser'],
  ['Chrome 브라우저',['Chrome','Google Chrome Browser'],{},'Chrome'],
  ['크롬 브라우저',['Google Chrome'],{},'Google Chrome'],
  ['어사이드 브라우저',['Aside','Aside Browser'],{},'Aside Browser'],
  ['Reader 브라우저',['Reader','Reader Two'],{'Reader Two':['Reader 브라우저']},'Reader Two'],
  ['Reader 브라우저',['Reader','A','B'],{A:['Reader 브라우저'],B:['Reader 브라우저']},'ambiguous'],
  ['Reader browser',['Reader','Read er'],{},'ambiguous'],
  ['Reader browser',['Reader Browser Beta'],{},'missing'],
  ['브라우저',['Aside'],{},'missing'],
] as const)('spoken app name %s among %j with declared names %j resolves to %s',async(name,apps,declared,expected)=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-hands-name-collision-'));dirs.push(dir);
  for(const app of apps)mkdirSync(join(dir,app+'.app'));
  let reads=0;
  const result=await findInstalledHandsAppByName(name,[dir],async paths=>{
    reads++;
    return paths.map(path=>(declared as Record<string,readonly string[]>)[basename(path,'.app')]??[]);
  });
  expect(result.state==='found'?basename(result.path,'.app'):result.state).toBe(expected);
  expect(reads).toBeLessThanOrEqual(1);
});

test('Call declines an app alias when the installed names could not be read',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-hands-no-declared-names-'));dirs.push(dir);
  mkdirSync(join(dir,'Microsoft Word.app'));
  expect(await findInstalledHandsAppByName('Word',[dir],async()=>{throw Error('Reader unavailable');}))
    .toEqual({state:'missing'});
  expect(await findInstalledHandsAppByName('Microsoft Word',[dir],async()=>{throw Error('Reader unavailable');}))
    .toEqual({state:'found',path:realpathSync(join(dir,'Microsoft Word.app'))});
});

test('Call matches exact declared app names and declines duplicate or unavailable metadata',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-hands-declared-names-'));dirs.push(dir);
  const contacts=join(dir,'Contacts.app'),second=join(dir,'Second.app');
  mkdirSync(contacts);
  mkdirSync(second);
  const contactPath=realpathSync(contacts);
  const readNames=async(paths:readonly string[])=>paths.map(path=>path===contactPath?['연락처','Contacts']:['다른 앱']);
  expect(await findInstalledHandsAppByName('연락처',[dir],readNames)).toEqual({state:'found',path:contactPath});
  expect(await findInstalledHandsAppByName('다른앱',[dir],readNames)).toEqual({state:'found',path:realpathSync(second)});
  expect(await findInstalledHandsAppByName('연락',[dir],readNames)).toEqual({state:'missing'});
  expect(await findInstalledHandsAppByName('연락처',[dir],async paths=>paths.map(()=>['연락처'])))
    .toEqual({state:'ambiguous',near:['Contacts','Second']});
  expect(await findInstalledHandsAppByName('연락처',[dir],async()=>[['연락처']])).toEqual({state:'missing'});
  expect(await findInstalledHandsAppByName('연락처',[dir],async()=>{throw new Error('Reader unavailable');}))
    .toEqual({state:'missing'});
});

test('Call resolves normalized exact alternate names for apps with English bundle names',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-hands-alternate-app-names-'));dirs.push(dir);
  const apps=new Map([
    ['App Store.app','앱스토어'],
    ['Photo Booth.app','포토부스'],
    ['FaceTime.app','페이스타임'],
    ['QuickTime Player.app','QuickTime Player'],
  ]);
  for(const filename of apps.keys())mkdirSync(join(dir,filename));
  const readNames=async(paths:readonly string[])=>paths.map(path=>{
    for(const [filename,alternate] of apps){
      if(path===realpathSync(join(dir,filename)))return [filename,alternate.normalize('NFD')];
    }
    return [];
  });
  for(const [text,filename] of [['앱스토어 열어','App Store.app'],['앱 스토어 열어','App Store.app'],
    ['맥 앱스토어 열어','App Store.app'],['포토 부스 열어','Photo Booth.app'],
    ['페이스타임 열어','FaceTime.app'],['퀵타임 플레이어 열어','QuickTime Player.app']] as const){
    const command=parseHandsCall(text);
    if(command?.kind!=='open-app'||typeof command.app!=='object')throw Error('Expected installed app command');
    expect(await findInstalledHandsAppByName(command.app.installedName,[dir],readNames))
      .toEqual({state:'found',path:realpathSync(join(dir,filename))});
  }
  expect(await findInstalledHandsAppByName('스토어',[dir],readNames)).toEqual({state:'missing'});
});

test('Hands distinguishes execution preflight blocks from a stopped request',async()=>{
  expect(await handsLaunchBlock(()=>true,async()=>false)).toBe('control-changed');
  let active=true;
  expect(await handsLaunchBlock(()=>active,async()=>{active=false;return true;})).toBe('cancelled');
  expect(await handsLaunchBlock(()=>true,async()=>true)).toBeUndefined();
});

test('a signed installation for Hands must match one live Launch Services path, main executable, PID and serial',async()=>{
  const path=join('/Applications','First App.app'),id='example.first.app',executable='First App';
  const found='ASN:0x0-0x333-"First App":',details=['"pid"=235','"LSBundlePath"="'+path+'"','"CFBundleIdentifier"="'+id+'"',
    '"CFBundleExecutablePath"="'+join(path,'Contents','MacOS',executable)+'"'].join('\n');
  let registrations=found,info=details;
  const lookup=()=>bindRunningHandsApp(path,id,executable,async args=>{
    if(args[0]==='find'){
      expect(args).toEqual(['find','bundleid='+id]);
      return registrations;
    }
    expect(args.slice(0,-1)).toEqual(['info','-only','pid','-only','bundlepath','-only','bundleid','-only','executablepath']);
    return info;
  });
  const instance=await lookup();
  expect(instance?.pid).toBe(235);
  expect(instance?.bundleId).toBe(id);
  expect(JSON.stringify(instance)).not.toContain(path);
  expect(await instance?.current()).toBe(true);
  for(const value of ['',found+'\n'+found,'malformed']){
    registrations=value;
    expect(await lookup()).toBeUndefined();
    expect(await instance?.current()).toBe(false);
  }
  registrations=found.replace('333','444');
  expect(await instance?.current()).toBe(false);
  registrations=found;
  info=details.replace('235','236');
  expect(await instance?.current()).toBe(false);
  for(const value of [details.replace(id,'other.bundle'),details.replace(path,'Other.app'),details.replace('First App"','Helper"'),
    details.replace('235','0'),details+'\n"pid"=236','']){
    info=value;
    expect(await lookup()).toBeUndefined();
  }
  expect(await bindRunningHandsApp(path,id,executable,async()=>{throw Error('timeout');})).toBeUndefined();
});

test('Hands checks a whole installation again only when a file of it changed, and the running process every time',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-hands-running-proof-'));dirs.push(dir);
  const path=realpathSync(dir),id='example.first.app',executable='First App',wanted='=anchor apple generic and identifier "example.first.app"';
  const main=join(path,'Contents','MacOS',executable),resource=join(path,'Contents','resource');
  mkdirSync(join(path,'Contents','MacOS'),{recursive:true});writeFileSync(main,'abc');writeFileSync(resource,'original');
  let serial='333',running=true,signs=0,assessments=0,during=()=>{};
  const prepare=createHandsForegroundVerifier(async(program,args,signal)=>{
    signal.throwIfAborted();
    if(program.endsWith('/plutil'))return executable;
    if(program.endsWith('/lsappinfo')){
      if(args[0]==='find')return running?`ASN:0x0-0x${serial}-"First App":`:'';
      return ['"pid"=235','"LSBundlePath"="'+path+'"','"CFBundleIdentifier"="'+id+'"','"CFBundleExecutablePath"="'+main+'"'].join('\n');
    }
    expect([program,...args]).toEqual(['/usr/bin/codesign','--verify','-R',wanted,'235']);
    signs++;return '';
  });
  const prepared=(requirement=wanted)=>prepare(path,id,requirement,AbortSignal.timeout(1000),async()=>{assessments++;during();});
  const first=await prepared();
  expect(await first?.current()).toBe(true);
  expect((await prepared())?.pid).toBe(235);
  expect({assessments,signs}).toEqual({assessments:1,signs:2});
  // Quitting and reopening the same files is not a new installation.
  running=false;
  expect(await prepared()).toBeUndefined();
  running=true;serial='334';
  expect(await first?.current()).toBe(false);
  expect(await (await prepared())?.current()).toBe(true);
  expect({assessments,signs}).toEqual({assessments:1,signs:3});
  // Same size, so only the file's times and content differ.
  writeFileSync(resource,'modified');
  await prepared();
  writeFileSync(join(path,'Contents','added'),'');
  await prepared();
  expect(assessments).toBe(3);
  during=()=>writeFileSync(resource,'changed while it was checked');
  writeFileSync(resource,'replaced');
  await expect(prepared()).rejects.toThrow('INSTALLATION_CHANGED');
  during=()=>{};
  await prepared();
  expect(assessments).toBe(5);
  const clock=spyOn(Date,'now').mockReturnValue(Date.now()+12*60*60_000);
  try{await prepared();}finally{clock.mockRestore();}
  expect(assessments).toBe(6);
  // A failed check leaves nothing to reuse.
  writeFileSync(resource,'tampered');
  during=()=>{throw Error('UNVERIFIED_APP');};
  await expect(prepared()).rejects.toThrow('UNVERIFIED_APP');
  await expect(prepared()).rejects.toThrow('UNVERIFIED_APP');
  expect(assessments).toBe(8);
});

test('Hands does not reuse strict evidence for a bundle linked outside its verified tree',async()=>{
  if(process.platform==='win32')return;
  const dir=mkdtempSync(join(tmpdir(),'atz-hands-bundle-links-'));dirs.push(dir);
  const path=realpathSync(dir),app=join(path,'Example.app');
  mkdirSync(app);writeFileSync(join(path,'outside'),'data');
  symlinkSync('../outside',join(app,'link'));
  expect(await handsBundleRevision(app,AbortSignal.timeout(1000))).toBeUndefined();
});

test('Ego Lite normalizes Finder information only in the staged copy and verifies that copy strictly',()=>{
  const source=readFileSync(join(import.meta.dir,'../src/macSetupEffects.ts'),'utf8');
  const staging=source.indexOf("run('/usr/bin/ditto',[source,staging]");
  const normalize=source.indexOf("['-r','-s','-d','com.apple.FinderInfo',staging]",staging);
  const verify=source.indexOf('signedApp(staging,bundle,apps[id].team,signal)',normalize);
  expect(staging).toBeGreaterThan(-1);
  expect(normalize).toBeGreaterThan(staging);
  expect(verify).toBeGreaterThan(normalize);
  expect(source).toContain("signedApp(source,bundle,apps[id].team,signal,id!=='ego-app')");
  expect(source).toContain("signedApp(dest,bundle,apps[id].team,signal)");
});
test.skipIf(process.platform!=='darwin')('publishing a verified bundle preserves an empty destination and moves a complete app when clear',()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-mac-publish-'));
  dirs.push(dir);
  const staging=join(dir,'.staging','실기 App.app'),destination=join(dir,'실기 App.app');
  mkdirSync(staging,{recursive:true});
  writeFileSync(join(staging,'verified-content'),'complete');
  mkdirSync(destination);
  expect(()=>publishVerifiedMacApp(staging,destination)).toThrow('MAC_SETUP_APP_PUBLISH');
  expect(existsSync(join(destination,'verified-content'))).toBe(false);
  expect(readFileSync(join(staging,'verified-content'),'utf8')).toBe('complete');
  rmSync(destination,{recursive:true});
  publishVerifiedMacApp(staging,destination);
  expect(readFileSync(join(destination,'verified-content'),'utf8')).toBe('complete');
  expect(existsSync(staging)).toBe(false);
});
test('partially installed tools and an unrecognized existing executable are preserved',async()=>{
  const f=fixture({codex:'installed',github:'installed',node:'installed'});await act(f,'start',['codex','github']);const view=await settle(f.host);
  expect(f.calls).toEqual([]);expect(view.rows.find(r=>r.id==='github')?.state).toBe('installed');
});
test('an OS installation screen or a failed app launch never counts as installation or execution success',async()=>{
  const f=fixture();f.effects.install=async()=>{};await act(f,'start',['node','vercel']);let view=await settle(f.host);
  expect(view.rows.find(r=>r.id==='node')?.state).toBe('needs-action');expect(view.rows.find(r=>r.id==='vercel')).toMatchObject({state:'missing',message:expect.stringContaining('Node.js · npm 준비가 끝나면')});
  f.states.set('codex-app','installed');f.effects.launch=async()=>{};await act(f,'start',['codex-app']);view=await settle(f.host);expect(view.rows.find(r=>r.id==='codex-app')?.state).toBe('needs-action');
});
test('lost admission replies and concurrent presses do not duplicate an installer; cancellation is followed by readback',async()=>{
  const f=fixture(),requestId=id();let release!:()=>void;
  f.effects.install=(_tool,signal)=>new Promise((resolve,reject)=>{release=resolve;signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true});});
  await act(f,'start',['github'],requestId);await Bun.sleep(5);await act(f,'start',['github'],requestId);
  await expect(act(f,'start',['github'])).rejects.toThrow();
  await f.host.act({operation:'cancel',expectedRevision:f.host.status().view.revision});release();const view=await settle(f.host);expect(view.rows.find(r=>r.id==='github')?.state).toBe('cancelled');
  f.effects.install=async tool=>{f.calls.push('install:'+tool);f.states.set(tool,'installed');};await act(f,'inspect');await settle(f.host);await act(f,'start',['github']);await settle(f.host);expect(f.calls).toEqual(['install:github']);
});
test('cancel follows the same installation through progress updates and never stops a newer request',async()=>{
  const f=fixture();
  let announce!: (showTurn: ()=>void)=>void;
  const installerEntered=()=>new Promise<()=>void>(resolve=>{announce=resolve;});
  f.effects.install=(_tool,signal,turn)=>new Promise((_resolve,reject)=>{
    signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true});
    announce(()=>turn?.(MAC_SETUP_TURNS.hermesSetup));
  });

  const firstRequest=id();
  let entered=installerEntered();
  await act(f,'start',['hermes-app'],firstRequest);
  const showTurn=await entered;
  const seen=f.host.status().view;
  showTurn();
  expect(f.host.status().view.revision).toBeGreaterThan(seen.revision);
  try {
    await f.host.act({operation:'cancel',requestId:firstRequest,expectedRevision:seen.revision});
    expect((await settle(f.host)).rows.find(row=>row.id==='hermes-app')?.state).toBe('cancelled');
  } finally {
    const latest=f.host.status().view;
    if(latest.active){
      await f.host.act({operation:'cancel',expectedRevision:latest.revision});
      await settle(f.host);
    }
  }

  const secondRequest=id();
  entered=installerEntered();
  await act(f,'start',['hermes-app'],secondRequest);
  await entered;
  const current=f.host.status().view;
  try {
    await expect(f.host.act({operation:'cancel',requestId:firstRequest,expectedRevision:current.revision}))
      .rejects.toThrow('MAC_SETUP_STALE');
    expect(f.host.status().view).toMatchObject({active:true,requestId:secondRequest});
  } finally {
    await f.host.act({operation:'cancel',expectedRevision:f.host.status().view.revision});
    await settle(f.host);
  }
});
test('restart discloses interruption and performs no mutation until an explicit action',async()=>{
  const f=fixture();await act(f,'inspect');await settle(f.host);const file=join(f.dir,'mac-setup/progress.json'),d=JSON.parse(readFileSync(file,'utf8'));d.active=true;d.ownerPid=2147483000;d.rows[0].state='installing';writeFileSync(file,JSON.stringify(d),{mode:0o600});
  const resumed=new MacSetupHost(f.dir,f.effects,true);expect(resumed.status().view.active).toBe(false);expect(resumed.status().view.rows[0]?.state).toBe('needs-action');expect(f.calls).toEqual([]);
  const capability='a'.repeat(64);
  const retry=new Request('http://127.0.0.1/api/onboarding/mac-setup',{
    method:'POST',headers:{'Content-Type':'application/json','X-AgentsToZ-Onboarding-Capability':capability},
    body:JSON.stringify({operation:'start',requestId:id(),expectedRevision:d.revision,selected:[d.rows[0].id]}),
  });
  const refused=await handleMacSetup(retry,capability,()=>resumed);
  expect(refused.status).toBe(409);
  expect((await refused.json()).error).toContain('설치·실행 다시 검사');
  expect(f.calls).toEqual([]);
  await resumed.act({operation:'inspect',requestId:id(),expectedRevision:d.revision});const view=await settle(resumed);expect(view.rows[0]?.state).toBe('missing');expect(f.calls).toEqual([]);
});
test('automatic inventory reads installed and running tools without creating or replacing a queue receipt',async()=>{
  const f=fixture({'codex-app':'running','claude-app':'installed',git:'installed'});
  const first=await f.host.inventory();
  expect(first.revision).toBe(0);
  expect(first.rows).toHaveLength(MAC_SETUP_TOOLS.length);
  expect(first.rows.filter(r=>r.state!=='missing').map(r=>[r.id,r.state])).toEqual([
    ['codex-app','running'],['claude-app','installed'],['git','installed'],
  ]);
  const file=join(f.dir,'mac-setup/progress.json');
  expect(existsSync(join(f.dir,'mac-setup'))).toBe(false);
  await act(f,'inspect',['git']);
  const view=await settle(f.host), receipt=readFileSync(file,'utf8');
  f.states.set('git','missing');
  expect(await f.host.inventory('git')).toMatchObject({revision:view.revision,rows:[{id:'git',state:'missing'}]});
  expect(f.host.status().view).toEqual(view);
  expect(readFileSync(file,'utf8')).toBe(receipt);
  expect(f.calls).toEqual([]);
});
test('inventory shares in-flight probes, ignores old results after a queue revision changes, and skips an active queue',async()=>{
  const f=fixture({git:'installed',github:'missing'});
  let releaseGit!:()=>void,releaseInstall!:()=>void,gitProbes=0;
  const probe=f.effects.probe;
  f.effects.probe=async tool=>{
    if(tool==='git'){
      gitProbes++;
      await new Promise<void>(resolve=>{releaseGit=resolve;});
    }
    return probe(tool);
  };
  f.effects.install=()=>new Promise<void>(resolve=>{releaseInstall=resolve;});
  const first=f.host.inventory('git'), overlapping=f.host.inventory('git');
  await act(f,'start',['github']);
  expect(f.host.status().view.active).toBe(true);
  expect((await f.host.inventory('git')).rows).toEqual([]);
  releaseGit();
  expect(await first).toEqual({revision:0,rows:[]});
  expect(await overlapping).toEqual({revision:0,rows:[]});
  expect(gitProbes).toBe(1);
  releaseInstall();
  await settle(f.host);
});
test('an orphaned metadata admission is recovered, while a live owner is never unlocked',async()=>{
  const f=fixture();mkdirSync(join(f.dir,'mac-setup'));const lock=join(f.dir,'mac-setup/progress.json.lock');
  writeFileSync(lock,'v3:2147483000:'+'a'.repeat(32)+':guarded',{mode:0o600});await act(f,'inspect');await settle(f.host);expect(f.calls).toEqual([]);
  writeFileSync(lock,`v3:${process.pid}:`+'b'.repeat(32)+':guarded',{mode:0o600});await expect(act(f,'start',['github'])).rejects.toThrow();expect(readFileSync(lock,'utf8')).toContain(String(process.pid));
});
test('network failure remains separate from a successful remaining tool and the handoff contains only bounded status',async()=>{
  const f=fixture();f.effects.install=async tool=>{if(tool==='github')throw Error('secret provider details');f.states.set(tool,'installed');};await act(f,'start',['github','supabase']);const view=await settle(f.host);
  expect(view.rows.find(r=>r.id==='github')?.state).toBe('failed');expect(view.rows.find(r=>r.id==='supabase')?.state).toBe('installed');const text=macSetupHandoff(view);expect(text).not.toContain('secret provider details');expect(text).toContain('revision');expect(text).toContain('프로젝트 권한');
});
test('the catalog has precisely four AI CLIs, four service CLIs and adds only required runtimes',()=>{
  expect(MAC_SETUP_TOOLS.filter(t=>t.group==='AI CLI').map(t=>t.id)).toEqual(['codex','claude','hermes','agy']);
  expect(MAC_SETUP_TOOLS.filter(t=>t.group==='서비스 CLI').map(t=>t.id)).toEqual(['github','vercel','supabase','google-workspace']);
  expect(macSetupPrerequisites(['vercel'])).toEqual(['node','vercel']);expect(macSetupPrerequisites(['hermes'])).toEqual(['git','hermes']);
});
test('a verified AI app can receive the handoff while the remaining installation stays in its original queue',async()=>{
  const f=fixture({'codex-app':'running'});let release!:()=>void;
  await act(f,'inspect');await settle(f.host);
  f.effects.install=tool=>new Promise(resolve=>{release=()=>{f.states.set(tool,'installed');resolve();};});
  await act(f,'start',['github']);await Bun.sleep(5);const requestId=f.host.status().view.requestId;
  await act(f,'focus',['codex-app']);expect(f.host.status().view.active).toBe(true);expect(f.host.status().view.requestId).toBe(requestId);expect(f.calls).toEqual(['launch:codex-app']);release();await settle(f.host);
});
test('subprocess argv stay literal, output is bounded and cancellation ends the owned process group',async()=>{
  const literal='$(touch /tmp/atz-must-not-exist)';expect(await macSetupCommand('/usr/bin/printf',['%s',literal],process.env)).toBe(literal);
  const signal=new AbortController();const pending=macSetupCommand(process.execPath,['-e','setInterval(()=>{},1000)'],process.env,signal.signal);signal.abort();await expect(pending).rejects.toThrow();
  await expect(macSetupCommand(process.execPath,['-e','process.stdout.write("x".repeat(600000))'],process.env)).rejects.toThrow();
});
test('only the authenticated native onboarding capability admits fixed operations and tool ids',async()=>{
  const f=fixture(),cap='a'.repeat(64),make=(body:unknown,headers:Record<string,string>={})=>new Request('http://127.0.0.1/api/onboarding/mac-setup',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  expect((await handleMacSetup(make({operation:'status'}),cap,()=>f.host)).status).toBe(403);
  expect((await handleMacSetup(make({operation:'status'},{'X-AgentsToZ-Onboarding-Capability':cap,origin:'tauri://localhost'}),cap,()=>f.host)).status).toBe(403);
  expect((await handleMacSetup(make({operation:'start',expectedRevision:0,requestId:id(),selected:['shell'],command:'rm'},{'X-AgentsToZ-Onboarding-Capability':cap}),cap,()=>f.host)).status).toBe(409);
  expect((await handleMacSetup(make({operation:'status'},{'X-AgentsToZ-Onboarding-Capability':cap}),cap,()=>f.host)).status).toBe(200);
  expect((await handleMacSetup(make({operation:'inventory'}),cap,()=>f.host)).status).toBe(403);
  const auth={'X-AgentsToZ-Onboarding-Capability':cap};
  expect((await handleMacSetup(make({operation:'inventory',tool:'shell'},auth),cap,()=>f.host)).status).toBe(409);
  expect((await handleMacSetup(make({operation:'inventory',tool:'git',command:'rm'},auth),cap,()=>f.host)).status).toBe(409);
  const inventory=await handleMacSetup(make({operation:'inventory',tool:'git'},auth),cap,()=>f.host);
  expect(await inventory.json()).toMatchObject({success:true,inventory:{revision:0,rows:[{id:'git',state:'missing'}]}});
  expect(existsSync(join(f.dir,'mac-setup'))).toBe(false);
});

test('native probes retain a v-prefixed version and isolate distinct empty npm configurations',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-mac-probe-'));dirs.push(dir);const bin=join(dir,'bin');mkdirSync(bin);
  writeFileSync(join(bin,'hermes'),"#!/bin/sh\nprintf 'Hermes v0.22.2+1239.g7b959c9\\n'\n",{mode:0o755});
  writeFileSync(join(bin,'node'),"#!/bin/sh\nprintf 'v24.1.0\\n'\n",{mode:0o755});
  writeFileSync(join(bin,'npm'),'#!/bin/sh\n[ "$NPM_CONFIG_USERCONFIG" != "$NPM_CONFIG_GLOBALCONFIG" ] && [ -f "$NPM_CONFIG_USERCONFIG" ] && [ -f "$NPM_CONFIG_GLOBALCONFIG" ] && [ ! -s "$NPM_CONFIG_USERCONFIG" ] && [ ! -s "$NPM_CONFIG_GLOBALCONFIG" ] || exit 1\nprintf "11.19.0\\n"\n',{mode:0o755});
  const effects=createMacSetupEffects(dir,dir,{searchPaths:[bin]});
  expect((await effects.probe('hermes')).message).toContain('0.22.2+1239.g7b959c9');
  expect((await effects.probe('node')).state).toBe('installed');
});

test('Hermes first launch can report its version after the normal CLI probe limit',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-mac-hermes-probe-'));dirs.push(dir);
  const bin=join(dir,'bin');mkdirSync(bin);
  const executable=join(bin,'hermes');
  writeFileSync(executable,"#!/bin/sh\n[ \"$1\" = --version ] || exit 1\n/bin/sleep 21\nprintf 'Hermes Agent v1.0.0\\n'\n",{mode:0o755});
  const effects=createMacSetupEffects(dir,dir,{searchPaths:[bin]});
  expect(await effects.probe('hermes')).toMatchObject({state:'installed',message:'실제 실행 확인 · 1.0.0'});
},35_000);

test('a full disk reports a retryable Codex install failure without retaining npm output',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-mac-space-'));dirs.push(dir);
  const bin=join(dir,'fixture-bin');mkdirSync(bin);
  writeFileSync(join(bin,'node'),"#!/bin/sh\nprintf 'v26.14.0\\n'\n",{mode:0o755});
  writeFileSync(join(bin,'npm'),`#!/bin/sh
if [ "$1" = --version ]; then printf '11.21.3\\n'; exit 0; fi
if [ ! -f "$HOME/space-restored" ]; then
  printf 'npm error code ENOSPC\\nnpm error path fixture-private-path\\n' >&2
  exit 28
fi
mkdir -p "$4/bin" || exit 1
printf '#!/bin/sh\\nprintf "codex 0.175.0\\\\n"\\n' > "$4/bin/codex"
chmod +x "$4/bin/codex"
`,{mode:0o755});
  const effects=createMacSetupEffects(dir,dir,{searchPaths:[bin,join(dir,'.local','bin')]});
  const host=new MacSetupHost(dir,effects,true);
  const start=()=>host.act({operation:'start',requestId:id(),expectedRevision:host.status().view.revision,selected:['codex']});
  await start();
  expect((await settle(host,1500)).rows.find(row=>row.id==='codex')).toMatchObject({state:'failed',message:expect.stringContaining('저장 공간이 부족')});
  expect(readFileSync(join(dir,'mac-setup/progress.json'),'utf8')).not.toContain('fixture-private-path');
  writeFileSync(join(dir,'space-restored'),'');
  await start();
  expect((await settle(host,1500)).rows.find(row=>row.id==='codex')).toMatchObject({state:'installed',message:expect.stringContaining('0.175.0')});
});

async function until(check:()=>boolean,label:string){for(let n=0;n<500;n++){if(check())return;await Bun.sleep(2);}throw Error('Timed out: '+label);}
test('while the person answers the password window, independent tools install at the same time and dependents wait for it',async()=>{
  const f=fixture();let release!:()=>void;const order:string[]=[];
  f.effects.installSystem=(ids,signal,turn)=>new Promise((resolve,reject)=>{
    order.push('system:'+ids.join('+'));turn?.(MAC_SETUP_TURNS.adminBoth);
    release=()=>{turn?.(null);for(const id of ids)f.states.set(id,'installed');resolve();};
    signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true});
  });
  const install=f.effects.install;f.effects.install=async(tool,signal,turn)=>{order.push(tool);await install(tool,signal,turn);};
  await act(f,'start',['git','codex','claude','github','supabase','hermes']);
  await until(()=>f.states.get('github')==='installed'&&f.states.get('supabase')==='installed','independent installs');
  const waiting=f.host.status().view;
  // One card, on the first system row; the shared window covers Node.js too.
  expect(waiting.rows.filter(r=>r.turn)).toEqual([expect.objectContaining({id:'git',state:'installing',turn:MAC_SETUP_TURNS.adminBoth})]);
  expect(waiting.rows.find(r=>r.id==='node')?.state).toBe('installing');
  expect(order.filter(x=>x.startsWith('system'))).toEqual(['system:git+node']);
  expect(order).not.toContain('codex');expect(order).not.toContain('hermes');
  release();const view=await settle(f.host);
  for(const id of ['git','node','codex','claude','github','supabase','hermes'] as const)expect(view.rows.find(r=>r.id===id)?.state).toBe('installed');
  expect(view.rows.some(r=>r.turn)).toBe(false);
  expect(order.indexOf('codex')).toBeGreaterThan(order.indexOf('system:git+node'));
});
test('나중에 하기 stops waiting for one window only; the rest finishes and the skipped step is offered again',async()=>{
  const f=fixture({node:'installed'});
  f.effects.installSystem=(_ids,signal,turn)=>new Promise((_resolve,reject)=>{turn?.(MAC_SETUP_TURNS.developerToolsWindow);signal.addEventListener('abort',()=>reject(Error('stopped')),{once:true});});
  await act(f,'start',['git','hermes','github']);
  await until(()=>f.host.status().view.rows.some(r=>r.turn),'person turn');
  await f.host.act({operation:'later',selected:['git'],expectedRevision:0});
  const view=await settle(f.host);
  expect(view.rows.find(r=>r.id==='git')).toMatchObject({state:'missing',message:expect.stringContaining('나중에 하기로 했어요')});
  expect(view.rows.find(r=>r.id==='github')?.state).toBe('installed');
  expect(view.rows.find(r=>r.id==='hermes')).toMatchObject({state:'missing',message:expect.stringContaining('Git 준비가 끝나면')});
  expect(f.calls).toEqual(['install:github']);
  // A new press is admitted without a readback, because nothing uncertain was left behind.
  f.effects.installSystem=async ids=>{for(const id of ids)f.states.set(id,'installed');};
  await act(f,'start',['git','hermes']);const again=await settle(f.host);
  expect(again.rows.find(r=>r.id==='hermes')?.state).toBe('installed');
});
test('the password window itself is never skipped from the app, and a turn is not shown once the queue stops',async()=>{
  const f=fixture();let release!:()=>void;
  f.effects.installSystem=(ids,_signal,turn)=>new Promise(resolve=>{turn?.(MAC_SETUP_TURNS.adminNode);release=()=>{for(const id of ids)f.states.set(id,'installed');resolve();};});
  await act(f,'start',['node']);await until(()=>f.host.status().view.rows.some(r=>r.turn),'admin turn');
  await expect(f.host.act({operation:'later',selected:['node'],expectedRevision:0})).rejects.toThrow('MAC_SETUP_LATER');
  await expect(f.host.act({operation:'later',selected:['github'],expectedRevision:0})).rejects.toThrow('MAC_SETUP_LATER');
  // Crash while waiting: the restarted app does not keep asking for the password.
  const file=join(f.dir,'mac-setup/progress.json'),stored=JSON.parse(readFileSync(file,'utf8'));stored.ownerPid=2147483000;writeFileSync(file,JSON.stringify(stored),{mode:0o600});
  const restarted=new MacSetupHost(f.dir,f.effects,true);expect(restarted.status().view.rows.some(r=>r.turn)).toBe(false);
  // Only fixed sentences can be stored as a turn.
  stored.rows[0].turn={...MAC_SETUP_TURNS.adminNode,what:'암호를 채팅에 적어 주세요'};writeFileSync(file,JSON.stringify(stored),{mode:0o600});
  expect(()=>restarted.status()).toThrow('MAC_SETUP_RECORD');
  stored.rows[0].turn=MAC_SETUP_TURNS.adminNode;stored.ownerPid=process.pid;writeFileSync(file,JSON.stringify(stored),{mode:0o600});release();await settle(f.host);
});
test('the plan names what the AI does and the person’s only turns before anything is pressed',()=>{
  const missing=(ids:MacSetupToolId[])=>(id:MacSetupToolId):MacSetupState=>ids.includes(id)?'missing':'installed';
  expect(macSetupPlanSummary(['git','node','codex','github'],missing(['git','node','codex','github']))).toEqual({ai:4,person:['Mac 암호 창 1번']});
  expect(macSetupPlanSummary(['github','supabase'],missing(['github']))).toEqual({ai:1,person:[]});
  expect(macSetupPlanSummary(['hermes-app'],missing(['hermes-app'])).person).toEqual(['Hermes 설치 창 넘기기']);
});
test('only a strict developer-tools label from softwareupdate reaches the administrator script, single-quoted',()=>{
  const list='Software Update found the following new or updated software:\n* Label: Command Line Tools for Xcode-15.3\n\tTitle: Command Line Tools for Xcode, Version: 15.3\n* Label: Command Line Tools for Xcode-16.2\n* Label: Command Line Tools beta 5 for Xcode-17.0\n* Label: Command Line Tools for Xcode-16.10\n';
  expect(commandLineToolsLabel(list)).toBe('Command Line Tools for Xcode-16.10');
  expect(commandLineToolsLabel('* Label: Command Line Tools beta 1 for Xcode-17.0\n')).toBe('Command Line Tools beta 1 for Xcode-17.0');
  expect(commandLineToolsLabel("* Label: Command Line Tools for Xcode-16.2'; rm -rf ~; '\n")).toBeNull();
  expect(commandLineToolsLabel('No new software available.\n')).toBeNull();
  const script=macSetupAdminScript({label:'Command Line Tools for Xcode-16.2',pkg:'/Users/a/Library/Application Support/x/mac-setup/node-installer-1/node-v24.1.0.pkg'});
  expect(script).toContain("/usr/sbin/softwareupdate --install 'Command Line Tools for Xcode-16.2'");
  expect(script).toContain("/usr/sbin/installer -pkg '/Users/a/Library/Application Support/x/mac-setup/node-installer-1/node-v24.1.0.pkg' -target /");
  const localizedPackage='/Users/테스트-Jose\u0301/Library/Application Support/x/mac-setup/node-installer-1/node-v24.1.0.pkg';
  expect(macSetupAdminScript({pkg:localizedPackage})).toContain(`-pkg '${localizedPackage}' -target /`);
  expect(()=>macSetupAdminScript({label:"Command Line Tools'; id #"})).toThrow();
  expect(()=>macSetupAdminScript({pkg:"/tmp/x'$(id).pkg"})).toThrow();
  expect(()=>macSetupAdminScript({pkg:'/tmp/../etc/x.pkg'})).toThrow();
  expect(()=>macSetupAdminScript({pkg:localizedPackage+'\n'})).toThrow('PKG_PATH');
  expect(()=>macSetupAdminScript({})).toThrow();
  const argv=macSetupAdminArgv(script,'prompt "quoted"');
  // The script and prompt are run-handler arguments, never part of the AppleScript source.
  expect(argv.slice(-2)).toEqual([script,'prompt "quoted"']);
  expect(argv.slice(0,-2).join('\n')).not.toContain('softwareupdate');
});
test('real effects download first, then ask once; a cancelled password window is not success and leaves no marker',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-mac-admin-'));dirs.push(dir);const bin=join(dir,'bin');mkdirSync(bin);
  const log=join(dir,'log'),marker=join(dir,'marker'),answer=join(dir,'answer');
  writeFileSync(join(bin,'softwareupdate'),`#!/bin/sh\n[ -f '${marker}' ] && echo marker >> '${log}'\necho list >> '${log}'\nprintf '* Label: Command Line Tools for Xcode-16.2\\n'\n`,{mode:0o755});
  // A fake password window: records that it was asked, then answers as the person did.
  writeFileSync(join(bin,'osascript'),`#!/bin/sh\n[ -f '${marker}' ] && echo marker-held >> '${log}'\necho ask >> '${log}'\nfor a; do last2="$last"; last="$a"; done\nprintf '%s' "$last2" > '${dir}/script'\nif [ "$(cat '${answer}')" = ok ]; then printf '#!/bin/sh\\necho "git version 2.50.1"\\n' > '${bin}/git'; chmod 755 '${bin}/git'; fi\ncat '${answer}'\n`,{mode:0o755});
  writeFileSync(join(bin,'xcode-select'),`#!/bin/sh\necho window >> '${log}'\n`,{mode:0o755});
  const effects=createMacSetupEffects(dir,dir,{searchPaths:[bin],system:{softwareupdate:join(bin,'softwareupdate'),osascript:join(bin,'osascript'),xcodeSelect:join(bin,'xcode-select'),marker}});
  const turns:unknown[]=[];
  writeFileSync(answer,'cancelled');
  await expect(effects.installSystem!(['git'],new AbortController().signal,t=>turns.push(t))).rejects.toThrow('MAC_SETUP_ADMIN_CANCELLED');
  expect(readFileSync(log,'utf8').trim().split('\n')).toEqual(['marker','list','marker-held','ask']);
  expect(existsSync(marker)).toBe(false);expect(turns).toEqual([MAC_SETUP_TURNS.adminDeveloperTools,null]);
  expect(readFileSync(join(dir,'script'),'utf8')).toContain("softwareupdate --install 'Command Line Tools for Xcode-16.2'");
  expect((await effects.probe('git')).state).toBe('missing');
  writeFileSync(answer,'ok');writeFileSync(log,'');turns.length=0;
  await effects.installSystem!(['git'],new AbortController().signal,t=>turns.push(t));
  expect(readFileSync(log,'utf8').trim().split('\n')).toEqual(['marker','list','marker-held','ask']);
  expect(existsSync(marker)).toBe(false);
  expect((await effects.probe('git')).state).toBe('installed');
  // A planted marker is used but never removed by us.
  rmSync(join(bin,'git'));writeFileSync(marker,'');writeFileSync(answer,'failed');writeFileSync(log,'');
  // softwareupdate's install did not leave Git working: Apple's window is offered as the fallback.
  const stop=new AbortController();const pending=effects.installSystem!(['git'],stop.signal,t=>turns.push(t));
  await until(()=>readFileSync(log,'utf8').includes('window'),'developer tools window');stop.abort();
  await expect(pending).rejects.toThrow();expect(existsSync(marker)).toBe(true);rmSync(marker);
  expect(turns.at(-2)).toEqual(MAC_SETUP_TURNS.developerToolsWindow);
  writeFileSync(answer,'ok');await effects.installSystem!(['git'],new AbortController().signal);
  // Already present: no listing, no password window.
  writeFileSync(log,'');await effects.installSystem!(['git'],new AbortController().signal);expect(readFileSync(log,'utf8')).toBe('');
});
test('a Mac system stub is not executed for a version check until the developer tools are present',async()=>{
  expect(isMacDeveloperToolStub('darwin','/usr/bin/git')).toBe(true);
  expect(isMacDeveloperToolStub('darwin','/opt/homebrew/bin/git')).toBe(false);
  expect(isMacDeveloperToolStub('linux','/usr/bin/git')).toBe(false);
  let asked=0;const present=(v:boolean)=>async()=>{asked++;return v;};
  expect(await macStubIsSafeToRun('darwin','/usr/bin/git',present(false))).toBe(false);
  expect(await macStubIsSafeToRun('darwin','/usr/bin/git',present(true))).toBe(true);
  expect(await macStubIsSafeToRun('darwin','/usr/local/bin/git',present(false))).toBe(true);
  expect(asked).toBe(2);
});

test('an app launch is confirmed by a stable front serial, exact bundle path and ID, never just a running process',async()=>{
  const path='/Applications/Reader.app',bundle='dev.example.reader';
  const info='"CFBundleIdentifier"="'+bundle+'"\n"LSBundlePath"="'+path+'"';
  let front='ASN:0x0-0x456:',switchDuringInfo=false,details=info,found='ASN:0x0-0x456-"Reader":';
  const proof=handsLaunchProof(async args=>{
    if(args[0]==='front')return front;
    if(args[0]==='find'){expect(args).toEqual(['find','bundleid='+bundle]);return found;}
    expect(args.slice(0,-1)).toEqual(['info','-only','bundleid','-only','bundlepath']);
    if(switchDuringInfo)front='ASN:0x0-0x111:';
    return details;
  },path,bundle);
  expect(await proof.inFront()).toBe(true);
  expect(await proof.running()).toBe(true);
  for(const data of ['',info.replace('Reader.app','Other.app'),info.replace(bundle,'dev.example.other'),info+'\n'+info]){
    details=data;
    expect(await proof.inFront()).toBe(false);
    expect(await proof.running()).toBe(false);
  }
  details=info;found='';
  expect(await proof.running()).toBe(false);
  switchDuringInfo=true;
  expect(await proof.inFront()).toBe(false);
  const unreadable=handsLaunchProof(async()=>{throw Error('unavailable');},path,bundle);
  expect(await unreadable.inFront()).toBe(false);
  expect(await unreadable.running()).toBe(false);
});

// What the person is doing never refuses the app. Only Control (a takeover or pause on the floating bar) and a cancel do.
// `answers` are what the input check says each time; the last one repeats. The app always starts behind.
test.each([
  ['idle',['free','raised'],'opened'],
  ['typing, then pausing',['busy','busy','free','raised'],'opened'],
  ['typing without a pause',['busy'],'opened-behind'],
  ['starting to type just before it comes to the front',['free','busy'],'opened-behind'],
  ['already being in that app',['front'],'opened'],
  ['moving on to another app while it starts',['moved'],'opened-behind'],
  ['moving on to another app just before it comes to the front',['free','moved'],'opened-behind'],
  ['input state that cannot be read',['error'],'opened-behind'],
  ['input state with an unknown answer',['maybe'],'opened-behind'],
  ['no record of where they were',['free','raised'],'opened-behind'],
  ['an app that never starts',['free','raised'],'unconfirmed'],
  ['taking over on the floating bar',['free','raised'],'control-changed'],
  ['taking over while it starts',['free','raised'],'opened-behind'],
  ['cancelling',['free','raised'],'cancelled'],
] as const)('Hands opens an app during %s without holding the request back',async(doing,answers,expected)=>{
  const path='/Applications/Reader.app',bundle='dev.example.reader',order:string[]=[],left:string[]=[...answers];
  let guard:HandsLaunchGuard|undefined,front=answers[0]==='front';
  // Time stands still in a test, so every look costs half a second.
  let looks=0;const start=performance.now(),clock=spyOn(performance,'now').mockImplementation(()=>start+looks*500);
  let result;
  try{result=await foregroundHandsApp(async(program,args)=>{
    if(program==='/usr/bin/osascript'){
      const [target,asked,act]=args.slice(4);
      expect([target,asked]).toEqual([path,'[1,2,3]']);
      // Gives the front back while the person types. It runs beside the launch and its answer does not matter.
      if(act===undefined){order.push('keep');return 'left';}
      const answer=left.length>1?left.shift()!:left[0]!;
      looks++;order.push(act!);
      if(answer==='error')throw Error('timeout');
      if(answer==='raised'){expect(act).toBe('raise');front=true;}
      return answer;
    }
    if(program==='/usr/bin/open'){order.push(['open',...args].join(' '));return '';}
    expect(program).toBe('/usr/bin/lsappinfo');
    if(args[0]==='front')return front?'ASN:0x0-0x7:':'ASN:0x0-0x1:';
    if(args[0]==='find')return doing==='an app that never starts'?'':'ASN:0x0-0x7-"Reader":';
    return args.at(-1)==='ASN:0x0-0x7'?`"CFBundleIdentifier"="${bundle}"\n"LSBundlePath"="${path}"`:'"CFBundleIdentifier"="dev.other"\n"LSBundlePath"="/Applications/Other.app"';
  },path,bundle,AbortSignal.timeout(doing==='an app that never starts'?250:4000),()=>doing!=='cancelling',
    doing==='no record of where they were'?'':'[1,2,3]',value=>{guard=value;},
    {background:async()=>{order.push('control');return doing!=='taking over on the floating bar';},
      foreground:async()=>{order.push('control to raise');return doing!=='taking over while it starts';}});
  }finally{clock.mockRestore();}
  expect(result).toBe(expected);
  if(expected==='cancelled'||expected==='control-changed')expect(order.join()).not.toContain('open');
  // Control answers right before macOS gets the app, and never sees `open` without `-g`.
  else expect(order.filter(step=>step!=='keep').slice(0,2)).toEqual(['control','open -g '+path]);
  expect(order.indexOf('keep')).toBe(expected==='cancelled'||expected==='control-changed'||doing==='no record of where they were'?-1:1);
  if(doing==='idle')expect(order).toEqual(['control','keep','open -g '+path,'look','control to raise','raise']);
  if(doing==='taking over while it starts'||doing==='an app that never starts')expect(order).not.toContain('raise');
  expect(await guard?.(path,bundle,'ASN:0x0-0x7')).toBe(expected.startsWith('opened')?true:undefined);
  if(guard)expect(await guard(path,bundle,'ASN:0x0-0x8')).toBe(false);
});

// Another AI controls this Mac: a running app is left as it is. Opening it again could change the windows that AI works in.
test.each([
  ['a running app',true,undefined,'opened-before',false],
  ['a running app already in front',true,undefined,'opened',false],
  ['an app that is not running',false,undefined,'opened-behind',true],
  ['a browser profile that was asked for',true,'Profile 2','opened-behind',true],
] as const)('while another AI controls the Mac, Hands opens %s without raising it',async(name,isRunning,profile,expected,asksToOpen)=>{
  const path='/Applications/Reader.app',bundle='dev.example.reader',calls:string[]=[];
  const serial=name.endsWith('in front')?'ASN:0x0-0x7:':'ASN:0x0-0x1:';
  const result=await foregroundHandsApp(async(program,args)=>{
    if(program==='/usr/bin/osascript'){if(args.length===7)calls.push(args[6]!);return 'free';}
    if(program==='/usr/bin/open'){calls.push('open '+args[0]);return '';}
    if(args[0]==='front')return serial;
    if(args[0]==='find')return 'ASN:0x0-0x7-"Reader":';
    return args.at(-1)==='ASN:0x0-0x7'?`"CFBundleIdentifier"="${bundle}"\n"LSBundlePath"="${path}"`:'';
  },path,bundle,AbortSignal.timeout(2000),()=>true,'[1,2,3]',undefined,{background:async()=>true,foreground:async()=>false},
    isRunning?{bundleId:bundle,pid:9,current:async()=>true}:undefined,profile);
  expect(result).toBe(expected);
  expect(calls).toEqual(asksToOpen?['open -g','look']:[]);
});

test('Hands does not raise a running app whose process was replaced',async()=>{
  const path='/Applications/Reader.app',bundle='dev.example.reader',calls:string[]=[];
  for(const lasts of [0,1]){
    let checks=0;calls.length=0;
    const result=await foregroundHandsApp(async(program,args)=>{
      if(program==='/usr/bin/osascript'){if(args.length===7)calls.push(args[6]!);return 'free';}
      if(program==='/usr/bin/open'){calls.push('open');return '';}
      if(args[0]==='front')return 'ASN:0x0-0x1:';
      if(args[0]==='find')return 'ASN:0x0-0x7-"Reader":';
      return args.at(-1)==='ASN:0x0-0x7'?`"CFBundleIdentifier"="${bundle}"\n"LSBundlePath"="${path}"`:'';
    },path,bundle,AbortSignal.timeout(1000),()=>true,'[1,2,3]',undefined,{background:async()=>true,foreground:async()=>true},{bundleId:bundle,pid:9,current:async()=>checks++<lasts});
    expect({result,calls}).toEqual(lasts?{result:'unconfirmed',calls:['open','look']}:{result:'launch-instance-changed',calls:[]});
  }
});

test.each([false,true])('Hands does not reopen another copy that is already running (new registration: %s)',async(replaced)=>{
  const path='/Applications/Reader.app',bundle='dev.example.reader',other='/Volumes/Test/Reader.app';
  const calls:string[]=[];
  const result=await foregroundHandsApp(async(program,args)=>{
    calls.push(program);
    if(args[0]==='find')return 'ASN:0x0-0x7-"Reader":';
    if(args[0]==='info')return ['"pid"=42','"CFBundleIdentifier"="'+bundle+'"','"LSBundlePath"="'+other+'"',
      '"CFBundleExecutablePath"="'+other+'/Contents/MacOS/Reader"'].join('\n');
    throw Error('unexpected launch');
  },path,bundle,AbortSignal.timeout(1000),()=>true,'[1,2,3]',undefined,
    {background:async()=>true,foreground:async()=>true},
    replaced?{bundleId:bundle,pid:41,current:async()=>false}:undefined);
  expect(result).toBe('running-elsewhere');
  expect(calls).toEqual(['/usr/bin/lsappinfo','/usr/bin/lsappinfo']);
});

test('Hands checks the exact path in parallel and preserves the launch deadline reason',async()=>{
  const path='/Applications/Example.app',requirement='=anchor apple generic and identifier "org.example"';
  for(const failure of ['none','codesign','spctl','aborted']){
    const calls:string[][]=[],signals:AbortSignal[]=[],controller=new AbortController();
    const deadline=new DOMException('launch deadline','TimeoutError');
    const pending=verifyHandsLaunch(async(exe,args,signal)=>{
      calls.push([exe,...args]);
      signals.push(signal);
      if(failure==='aborted')controller.abort(deadline);
      if(exe.endsWith('/'+failure))throw Error('check failed');
      return '';
    },path,requirement,controller.signal);
    expect(calls).toEqual([
      ['/usr/bin/codesign','--verify','--deep','--strict','-R',requirement,path],
      ['/usr/sbin/spctl','--assess','--type','execute',path],
    ]);
    expect(signals[0]).toBe(signals[1]);
    if(failure==='none')await pending;
    else if(failure==='aborted')await expect(pending).rejects.toBe(deadline);
    else await expect(pending).rejects.toThrow();
  }
});
