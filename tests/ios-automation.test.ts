import {afterEach,describe,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,existsSync,appendFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  IosAutomationHost,buildIdFor,buildUsability,isOurXcodebuild,parseDevicectlDevices,parseProvisioningProfile,
  parseXcodebuildLog,parseXctestrun,wdaUrl,xcodebuildArgs,
  type IosAutomationEffects,type IosAutomationRecord,type IosDevice,type IosProcessInfo,
  xctestrunArgument,
} from '../src/iosAutomationHost';
import {createIosAutomationEffects,parsePsRows,findWdaXctestruns,isDevicectlUnlockRequired} from '../src/iosAutomationEffects';
import {handleIosAutomation,parseIosAutomationRequest} from '../src/iosAutomationHttp';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {agentsToZUseMcpActionForTool} from '../agentstoz-use-mcp-server';

const UDID='00008150-00100DA814E3C01C';
const NOW=Date.parse('2026-11-23T08:00:00Z');
const profile=(devices:string[],expires='2027-10-28T01:51:32Z',all=false)=>`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
	<key>ExpirationDate</key>
	<date>${expires}</date>
	<key>Name</key>
	<string>iOS Team Provisioning Profile: *</string>
	${all?'<key>ProvisionsAllDevices</key>\n\t<true/>':''}
	<key>ProvisionedDevices</key>
	<array>
${devices.map(d=>`		<string>${d}</string>`).join('\n')}
	</array>
	<key>TeamName</key>
	<string>chun sung choi &amp; co</string>
</dict></plist>`;
const xctestrun=(port='8107')=>({
  WebDriverAgentRunner:{TestHostPath:'__TESTROOT__/Debug-iphoneos/WebDriverAgentRunner-Runner.app',TestHostBundleIdentifier:'com.cschoi.WebDriverAgentRunner.xctrunner',
    EnvironmentVariables:{USE_PORT:port,MJPEG_SERVER_PORT:''}},
  __xctestrun_metadata__:{FormatVersion:1},
});
const devicectl={result:{devices:[
  {hardwareProperties:{platform:'iOS',reality:'physical',udid:UDID,deviceType:'iPhone',marketingName:'iPhone 17 Pro'},deviceProperties:{name:'최천성의 iPhone',osVersionNumber:'26.6'},
    connectionProperties:{tunnelIPAddress:'fdc2:21a:f448::1',tunnelState:'connected',transportType:'wired'}},
  {hardwareProperties:{platform:'iOS',reality:'physical',udid:'00008110-001215D03632801E',deviceType:'iPhone',marketingName:'iPhone 13 Pro Max'},deviceProperties:{name:'iPhone 13 Pro Max',osVersionNumber:'18.6.2'},
    connectionProperties:{tunnelState:'unavailable'}},
  {hardwareProperties:{platform:'macOS',reality:'physical',udid:'X'},deviceProperties:{name:'Mac'},connectionProperties:{}},
]}};

describe('parsing', () => {
  test('only the exact CoreDevice and pairing error codes identify a required unlock', () => {
    const pairing={domain:'com.apple.dt.RemotePairingError',code:1016};
    const raw={info:{outcome:'failed'},error:{domain:'com.apple.dt.CoreDeviceError',code:10003,userInfo:{NSUnderlyingError:{error:pairing}}}};
    expect(isDevicectlUnlockRequired(raw)).toBe(true);
    expect(isDevicectlUnlockRequired({...raw,info:{outcome:'success'}})).toBe(false);
    expect(isDevicectlUnlockRequired({...raw,error:{...raw.error,code:10004}})).toBe(false);
    expect(isDevicectlUnlockRequired({...raw,error:{...raw.error,userInfo:{}}})).toBe(false);
    expect(isDevicectlUnlockRequired(null)).toBe(false);
  });

  test('xcodebuild log: launched, server port from ServerURLHere, automation-mode timeout', () => {
    expect(parseXcodebuildLog('Writing result bundle\n')).toEqual({launched:false,serverPort:null,automationTimeout:false,failure:null});
    expect(parseXcodebuildLog('2026-11-23 Test Suite\nRunning tests...\n').launched).toBe(true);
    expect(parseXcodebuildLog('2026-11-28 20:22:05.869102+0900 WebDriverAgentRunner-Runner[48152:13829197] [Default] Running tests...\r\n').launched).toBe(true);
    expect(parseXcodebuildLog('2026-11-28 SomeOtherRunner[48152:13829197] [Default] Running tests...\n').launched).toBe(false);
    const running=parseXcodebuildLog('Running tests...\n    t =     0.00s Start Test\n2026-11-23 ServerURLHere->http://127.0.0.1:8107<-ServerURLHere\n');
    expect(running.serverPort).toBe(8107);expect(running.launched).toBe(true);
    const timeout=parseXcodebuildLog('Running tests...\nTesting failed:\n\tThe test runner failed to initialize for UI testing. (Underlying Error: Timed out while enabling automation mode.)\n** TEST EXECUTE FAILED **\n');
    expect(timeout.automationTimeout).toBe(true);
    expect(timeout.failure).toContain('failed to initialize for UI testing');
    expect(parseXcodebuildLog('xcodebuild: error: Unable to find a destination matching the provided destination specifier\n').failure).toContain('Unable to find a destination');
  });

  test('provisioning profile: devices, expiry, team, all-devices', () => {
    const p=parseProvisioningProfile(profile([UDID,'00008103-001D25442EB8A01E']));
    expect(p).toEqual({name:'iOS Team Provisioning Profile: *',team:'chun sung choi & co',expiresAt:'2027-10-28T01:51:32Z',allDevices:false,devices:[UDID,'00008103-001D25442EB8A01E']});
    expect(parseProvisioningProfile(profile([],undefined,true)).allDevices).toBe(true);
  });

  test('xctestrun: runner app under the test root and USE_PORT, never an assumed 8100', () => {
    expect(parseXctestrun(xctestrun(),'/w/Build/Products/WebDriverAgentRunner_iphoneos26.5-arm64.xctestrun')).toEqual({
      runnerApp:'/w/Build/Products/Debug-iphoneos/WebDriverAgentRunner-Runner.app',bundleId:'com.cschoi.WebDriverAgentRunner.xctrunner',port:8107});
    expect(parseXctestrun(xctestrun(''),'/w/x.xctestrun')!.port).toBe(8100);
    const v2={TestConfigurations:[{TestTargets:[{TestHostPath:'__TESTROOT__/Debug-iphoneos/WebDriverAgentRunner-Runner.app',EnvironmentVariables:{USE_PORT:'8200'}}]}],__xctestrun_metadata__:{FormatVersion:2}};
    expect(parseXctestrun(v2,'/w/x.xctestrun')!.port).toBe(8200);
    expect(parseXctestrun(null,'/w/x.xctestrun')).toBeNull();
  });

  test('devicectl list: physical iOS only, tunnel address and connection', () => {
    const rows=parseDevicectlDevices(devicectl);
    expect(rows.map(r=>[r.udid,r.connected,r.tunnelAddress])).toEqual([[UDID,true,'fdc2:21a:f448::1'],['00008110-001215D03632801E',false,null]]);
    expect(parseDevicectlDevices({})).toEqual([]);
  });

  test('WDA URL puts an IPv6 tunnel address in brackets', () => {
    expect(wdaUrl('fdc2:21a:f448::1',8107)).toBe('http://[fdc2:21a:f448::1]:8107');
    expect(wdaUrl('192.168.0.5',8100)).toBe('http://192.168.0.5:8100');
    expect(wdaUrl('[fdc2::1]',8100)).toBe('http://[fdc2::1]:8100');
  });

  test('build usability: profile lists the UDID and is not expired', () => {
    const build={id:'a',xctestrun:'/x',runnerApp:'/x.app',bundleId:null,port:8107,modifiedAt:0,profile:parseProvisioningProfile(profile([UDID]))};
    expect(buildUsability(build,UDID,NOW)).toEqual({usable:true,reason:null});
    expect(buildUsability(build,'00008110-001215D03632801E',NOW).reason).toBe('이 iPhone이 서명 프로필에 없습니다');
    expect(buildUsability({...build,profile:parseProvisioningProfile(profile([UDID],'2026-01-01T00:00:00Z'))},UDID,NOW).reason).toBe('서명 프로필이 만료되었습니다');
    expect(buildUsability({...build,profile:null},UDID,NOW).usable).toBe(false);
  });

  test('ps rows preserve seconds and refuse a localized or partial timestamp', () => {
    expect(parsePsRows('71666 71666 Mon Nov  3 16:38:38 2026     /usr/bin/xcodebuild test-without-building -xctestrun /a b.xctestrun\n')).toEqual([
      {pid:71666,pgid:71666,startedAt:'Mon Nov 3 16:38:38 2026',command:'/usr/bin/xcodebuild test-without-building -xctestrun /a b.xctestrun'}]);
    expect(parsePsRows('71666 71666 2026년 11월 28일 토요일 22시 58분 04초 /usr/bin/xcodebuild test-without-building')).toEqual([]);
  });
});

describe('identity', () => {
  const record:IosAutomationRecord={version:1,pid:500,startedAt:'Mon Nov 23 16:00:00 2026',udid:UDID,buildId:'0123456789abcdef',xctestrun:'/w/x.xctestrun',
    derivedDataPath:'/app/ios-automation/derived-x',logPath:'/app/l.log',port:8107,launchedAt:''};
  const command=`/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild ${xcodebuildArgs('/w/x.xctestrun',UDID,'/app/ios-automation/derived-x').join(' ')}`;
  test('adopts only our xcodebuild: same pid, own group, start time, udid and derived data', () => {
    expect(isOurXcodebuild({pid:500,pgid:500,startedAt:record.startedAt,command},record)).toBe(true);
    expect(isOurXcodebuild(null,record)).toBe(false);
    expect(isOurXcodebuild({pid:500,pgid:500,startedAt:record.startedAt,command},{...record,startedAt:''})).toBe(false);
    expect(isOurXcodebuild({pid:500,pgid:500,startedAt:'Mon Nov 23 16:00:01 2026',command},record)).toBe(false);
    expect(isOurXcodebuild({pid:500,pgid:500,startedAt:'Tue Nov 24 09:00:00 2026',command},record)).toBe(false); // pid reused
    expect(isOurXcodebuild({pid:500,pgid:500,startedAt:record.startedAt,command:'/usr/bin/vim notes.txt'},record)).toBe(false);
    expect(isOurXcodebuild({pid:500,pgid:400,startedAt:record.startedAt,command},record)).toBe(false);
    expect(isOurXcodebuild({pid:500,pgid:500,startedAt:record.startedAt,command:command.replace('/app/ios-automation/derived-x','/tmp/other-dd')},record)).toBe(false);
  });
});

// ---------- host with fake effects ----------

const dirs:string[]=[];
afterEach(()=>{for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});

function fixture(options:{devices?:IosDevice[];profileDevices?:string[];probe?:(url:string)=>boolean;others?:IosProcessInfo[];cwd?:string;readXctestrun?:(path:string)=>unknown}={}){
  const app=mkdtempSync(join(tmpdir(),'ios-automation-'));dirs.push(app);
  const products=join(app,'wda/Build/Products');mkdirSync(products,{recursive:true});
  const xctest=join(products,'WebDriverAgentRunner_iphoneos26.5-arm64.xctestrun');writeFileSync(xctest,'plist');
  const procs=new Map<number,IosProcessInfo>();
  const signals:[number,string][]=[];
  const spawned:{args:string[];logPath:string}[]=[];
  let nextPid=7000;
  const state={probe:options.probe??(()=>false),killOnTerm:true};
  const effects:IosAutomationEffects={
    async listDevices(){return options.devices??parseDevicectlDevices(devicectl);},
    async findXctestruns(){return [xctest];},
    async readXctestrun(path){return options.readXctestrun?options.readXctestrun(path):xctestrun();},
    async readProvisioningProfile(){return profile(options.profileDevices??[UDID]);},
    async spawnXcodebuild(args,logPath){const pid=++nextPid;spawned.push({args,logPath});procs.set(pid,{pid,pgid:pid,startedAt:`Mon Nov 23 16:00:0${pid%10} 2026`,command:`/usr/bin/xcodebuild ${args.join(' ')}`});return pid;},
    async processInfo(pid){return procs.get(pid)??null;},
    async listXcodebuildTests(){return [...procs.values(),...(options.others??[])];},
    async processCwd(){return options.cwd??null;},
    signalGroup(pgid,signal){signals.push([pgid,signal]);if(signal==='SIGKILL'||state.killOnTerm)procs.delete(pgid);},
    async probe(url){return state.probe(url);},
    now:()=>NOW,
    sleep:async()=>{},
  };
  return {app,xctest,procs,signals,spawned,state,effects,host:()=>new IosAutomationHost(app,effects)};
}

describe('host', () => {
  test('idle with a usable build: one next step and start is offered', async () => {
    const f=fixture();
    const s=await f.host().status();
    expect(s.phase).toBe('idle');expect(s.phaseLabel).toBe('대기');
    expect(s.selectedUdid).toBe(UDID);expect(s.selectedBuildId).toBe(buildIdFor(f.xctest));
    expect(s.canStart).toBe(true);expect(s.nextStep).toBe('시작을 누른 뒤 iPhone에서 UI 자동화를 승인하세요.');
    expect(s.wdaUrl).toBeNull();
  });

  test('a confirmed device lock asks for a local unlock without spawning WDA; a later retry can start', async () => {
    const f=fixture();const host=f.host();const checked:string[]=[];
    let locked=true;
    f.effects.requiresDeviceUnlock=async udid=>{checked.push(udid);return locked;};
    await expect(host.start()).rejects.toMatchObject({code:'IOS_AUTOMATION_DEVICE_LOCKED'});
    expect(checked).toEqual([UDID]);
    expect(f.spawned).toHaveLength(0);
    expect(host.record()).toBeNull();
    locked=false;
    expect((await host.start()).phase).toBe('starting');
    expect(checked).toEqual([UDID,UDID]);
    expect(f.spawned).toHaveLength(1);
  });

  test('an unavailable lock probe preserves the existing launch path', async () => {
    const f=fixture();
    f.effects.requiresDeviceUnlock=async()=>{throw Error('fixture: older Xcode');};
    expect((await f.host().start()).phase).toBe('starting');
    expect(f.spawned).toHaveLength(1);
  });

  test('start → starting → awaiting passcode → running, with the WDA URL from the tunnel and the logged port', async () => {
    const f=fixture();const host=f.host();
    let s=await host.start();
    expect(f.spawned[0]!.args).toEqual(['test-without-building','-xctestrun',f.xctest,'-destination',`id=${UDID}`,'-derivedDataPath',join(f.app,'ios-automation',`derived-${UDID}`)]);
    expect(s.phase).toBe('starting');expect(s.canStop).toBe(true);expect(s.canStart).toBe(false);
    const record=JSON.parse(readFileSync(join(f.app,'ios-automation/state.json'),'utf8'));
    expect(record).toMatchObject({version:1,udid:UDID,xctestrun:f.xctest,port:8107});
    expect(record.startedAt).toMatch(/2026$/);
    appendFileSync(record.logPath,'2026-11-28 20:22:05.869102+0900 WebDriverAgentRunner-Runner[48152:13829197] [Default] Running tests...\r\n');
    s=await host.status();expect(s.phase).toBe('awaiting-passcode');expect(s.phaseLabel).toBe('iPhone에서 UI 자동화 승인 대기');
    expect(s.nextStep).toBe('iPhone에서 「Enable UI Automation」을 누르세요. 암호를 요청하면 iPhone에서 입력하세요.');
    f.state.probe=url=>url==='http://[fdc2:21a:f448::1]:8107';
    appendFileSync(record.logPath,'ServerURLHere->http://127.0.0.1:8107<-ServerURLHere\n');
    s=await host.status();
    expect(s.phase).toBe('running');expect(s.wdaUrl).toBe('http://[fdc2:21a:f448::1]:8107');expect(s.reachable).toBe(true);expect(s.external).toBe(false);
    expect(s.appium).toEqual({platformName:'iOS','appium:automationName':'XCUITest','appium:udid':UDID,'appium:webDriverAgentUrl':'http://[fdc2:21a:f448::1]:8107'});
    // The logged server port is kept, so a later long log need not still contain the line.
    expect(JSON.parse(readFileSync(join(f.app,'ios-automation/state.json'),'utf8')).serverPort).toBe(8107);
  });

  test('one missing process read immediately after a verified launch does not report the runner exited', async () => {
    const f=fixture();
    const inspect=f.effects.processInfo;
    let verifiedProcessReads=0;
    f.effects.processInfo=async pid=>{
      const process=await inspect(pid);
      if(process&&++verifiedProcessReads===2)return null;
      return process;
    };
    const host=f.host();
    const started=await host.start();
    expect(started).toMatchObject({phase:'starting',failure:null,canStart:false,canStop:true,appium:null});
    expect(f.spawned).toHaveLength(1);
    expect(f.signals).toEqual([]);
  });

  test('a logged WDA address is advertised only while its status endpoint is reachable', async () => {
    const f=fixture();const host=f.host();await host.start();
    appendFileSync(host.record()!.logPath,'ServerURLHere->http://127.0.0.1:8107<-ServerURLHere\n');
    expect(await host.status()).toMatchObject({phase:'running',phaseLabel:'WDA 연결 확인 필요',reachable:false,wdaUrl:null,appium:null,canStop:true,canStart:false});
    f.state.probe=()=>true;
    expect(await host.status()).toMatchObject({phaseLabel:'실행 중',reachable:true,wdaUrl:'http://[fdc2:21a:f448::1]:8107'});
    f.state.probe=()=>false;
    expect(await host.status()).toMatchObject({phaseLabel:'WDA 연결 확인 필요',reachable:false,wdaUrl:null,appium:null});
    expect(f.spawned).toHaveLength(1);
  });

  test('startup waits for the detached xcodebuild identity before recording the process', async () => {
    const f=fixture();let reads=0;
    const processInfo=f.effects.processInfo;
    f.effects.processInfo=async pid=>{
      const info=await processInfo(pid);
      return info&&++reads===1?{...info,pgid:9000,command:'/bin/sh'}:info;
    };
    const host=f.host();
    expect(await host.start()).toMatchObject({phase:'starting',canStart:false,canStop:true});
    expect(host.record()!.startedAt).toBe(f.procs.get(host.record()!.pid)!.startedAt);
  });

  test('the status probe requires a ready WebDriver response', async () => {
    let body:unknown={value:{ready:false}};
    const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>Response.json(body)});
    try{
      const probe=createIosAutomationEffects().probe;
      expect(await probe(server.url.origin)).toBe(false);
      body={value:{message:'WebDriver error'}};
      expect(await probe(server.url.origin)).toBe(false);
      body={value:{ready:true}};
      expect(await probe(server.url.origin)).toBe(true);
    }finally{server.stop(true);}
  });

  test('passcode not entered: the runner exits with the automation-mode timeout', async () => {
    const f=fixture();const host=f.host();await host.start();
    const record=host.record()!;
    appendFileSync(record.logPath,'Running tests...\nTesting failed:\n\tThe test runner failed to initialize for UI testing. (Underlying Error: Timed out while enabling automation mode.)\n');
    f.procs.delete(record.pid);
    const s=await host.status();
    expect(s).toMatchObject({phase:'passcode-timeout',phaseLabel:'UI 자동화 승인 시간 초과',canStart:true,canStop:false});
    expect(s.failure).toContain('Timed out while enabling automation mode');
    expect(s.nextStep).toContain('기기에 UI 자동화 승인 화면이 뜨면 승인하세요');
    // Restart replaces the record.
    await host.start();expect(host.record()!.pid).not.toBe(record.pid);
  });

  test('a destination failure keeps its Xcode detail and permits selecting a different signed iPhone', async () => {
    const [firstDevice, secondDevice]=parseDevicectlDevices(devicectl);
    const f=fixture({devices:[firstDevice!,{...secondDevice!,connected:true}],profileDevices:[UDID,secondDevice!.udid]});
    const host=f.host();await host.start();
    const record=host.record()!;
    expect(await host.status({udid:secondDevice!.udid})).toMatchObject({
      selectedUdid:secondDevice!.udid,canStart:false,canStop:false,
    });
    appendFileSync(record.logPath,'xcodebuild: error: Timed out waiting for all destinations matching the provided destination specifier to be ready\n');
    f.procs.delete(record.pid);
    const failed=await host.status();
    expect(failed).toMatchObject({phase:'failed',phaseLabel:'실패',selectedUdid:UDID,canStart:true,canStop:false});
    expect(failed.failure).toContain('Timed out waiting for all destinations');
    expect(failed.nextStep).toContain('USB 연결과 iPhone의 컴퓨터 신뢰');

    host.select({udid:secondDevice!.udid});
    expect(await f.host().status()).toMatchObject({
      phase:'idle',selectedUdid:secondDevice!.udid,canStart:true,canStop:false,failure:null,
    });
    await f.host().start();
    expect(f.host().record()!.udid).toBe(secondDevice!.udid);
    expect(f.signals).toEqual([]);
  });

  test('a generic Xcode failure is kept separate from its status label', async () => {
    const f=fixture();const host=f.host();await host.start();
    const record=host.record()!;
    appendFileSync(record.logPath,'xcodebuild: error: The signing identity is no longer valid\n');
    f.procs.delete(record.pid);
    const s=await host.status();
    expect(s.phase).toBe('failed');expect(s.phaseLabel).toBe('실패');
    expect(s.failure).toContain('The signing identity is no longer valid');
  });

  test('a new sidecar re-adopts the running WDA (the passcode is not asked again)', async () => {
    const f=fixture();
    const first=f.host();await first.start();
    f.state.probe=()=>true;
    appendFileSync(first.record()!.logPath,'Running tests...\nServerURLHere->http://127.0.0.1:8107<-ServerURLHere\n');
    const second=f.host(); // sidecar restart: a fresh host over the same app-data dir
    const s=await second.status();
    expect(s.phase).toBe('running');expect(s.external).toBe(false);expect(s.canStop).toBe(true);
    expect(f.spawned).toHaveLength(1);
  });

  test('a reused pid is not adopted and never signalled', async () => {
    const f=fixture();const host=f.host();await host.start();
    const record=host.record()!;
    f.procs.set(record.pid,{pid:record.pid,pgid:record.pid,startedAt:'Tue Nov 24 09:00:00 2026',command:'/usr/bin/vim'});
    const s=await f.host().status();
    expect(s.phase).toBe('failed');
    await f.host().stop();
    expect(f.signals).toEqual([]);
    expect(existsSync(join(f.app,'ios-automation/state.json'))).toBe(false);
    expect(f.procs.has(record.pid)).toBe(true);
  });

  test('stop signals our process group, then clears the record', async () => {
    const f=fixture();const host=f.host();await host.start();
    const pid=host.record()!.pid;
    f.state.killOnTerm=false;
    const s=await host.stop();
    expect(f.signals).toEqual([[pid,'SIGTERM'],[pid,'SIGKILL']]);
    expect(s.phase).toBe('idle');expect(host.record()).toBeNull();
  });

  // 3호 2026-11-23: a WDA started from a terminal (relative -xctestrun, USE_PORT 8107) answered, but the status said 「시작 중」
  // with no address because no scanned build had that port. The runner's own xctestrun gives it.
  test('a runner started elsewhere is found on the port of its own xctestrun, resolved against its working folder', async () => {
    const other={pid:56823,pgid:56823,startedAt:'Mon Nov 23 15:00:00 2026',command:`/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild test-without-building -xctestrun WebDriverAgentRunner_iphoneos26.5-arm64.xctestrun -destination id=${UDID} -derivedDataPath /tmp/dd`};
    const externalCwd=join('/Users/x/wda','Build','Products');
    const externalRun=join(externalCwd,'WebDriverAgentRunner_iphoneos26.5-arm64.xctestrun');
    const read:string[]=[];
    const f=fixture({others:[other],cwd:externalCwd,
      readXctestrun:path=>{read.push(path);return path===externalRun?xctestrun('9123'):xctestrun();},
      probe:url=>url==='http://[fdc2:21a:f448::1]:9123'});
    const s=await f.host().status();
    expect(read).toContain(externalRun);
    expect(s.phase).toBe('running');expect(s.external).toBe(true);expect(s.wdaUrl).toBe('http://[fdc2:21a:f448::1]:9123');
    expect(s.canStop).toBe(false);expect(f.spawned.length).toBe(0);expect(f.signals).toEqual([]);
  });

  test('xctestrun argument: absolute, relative, with spaces, absent', () => {
    expect(xctestrunArgument('/usr/bin/xcodebuild test-without-building -xctestrun /a/b c/W.xctestrun -destination id=1')).toBe('/a/b c/W.xctestrun');
    expect(xctestrunArgument('xcodebuild test-without-building -xctestrun W.xctestrun -destination id=1')).toBe('W.xctestrun');
    expect(xctestrunArgument('xcodebuild test-without-building -destination id=1')).toBeNull();
  });

  test('never starts a second runner: another xcodebuild or an answering WDA is reused, not replaced', async () => {
    const other={pid:56823,pgid:56823,startedAt:'Mon Nov 23 15:00:00 2026',command:`/usr/bin/xcodebuild test-without-building -xctestrun W.xctestrun -destination id=${UDID} -derivedDataPath /tmp/dd`};
    const f=fixture({others:[other]});
    const before=await f.host().status();
    expect(before.external).toBe(true);expect(before.phase).toBe('starting');expect(before.canStart).toBe(false);expect(before.canStop).toBe(false);
    expect(before.nextStep).toContain('다른 곳에서 시작한 xcodebuild');
    await expect(f.host().start()).rejects.toMatchObject({code:'IOS_AUTOMATION_EXTERNAL_RUNNER'});
    const g=fixture({probe:()=>true});
    let lockChecks=0;
    g.effects.requiresDeviceUnlock=async()=>{lockChecks++;return true;};
    const s=await g.host().status();
    expect(s.phase).toBe('running');expect(s.external).toBe(true);expect(s.canStart).toBe(false);expect(s.canStop).toBe(false);
    expect(s.wdaUrl).toBe('http://[fdc2:21a:f448::1]:8107');
    await expect(g.host().start()).rejects.toMatchObject({code:'IOS_AUTOMATION_EXTERNAL_RUNNER'});
    expect(lockChecks).toBe(0);
    expect(f.spawned.length+g.spawned.length).toBe(0);
  });

  test('a build whose profile lacks the phone, or no phone, blocks start with the next step', async () => {
    const f=fixture({profileDevices:['00008103-001D25442EB8A01E']});
    const s=await f.host().status();
    expect(s.canStart).toBe(false);expect(s.nextStep).toContain('이 iPhone이 서명 프로필에 없습니다');
    await expect(f.host().start()).rejects.toMatchObject({code:'IOS_AUTOMATION_BUILD_UNUSABLE'});
    const g=fixture({devices:[]});
    expect((await g.host().status()).nextStep).toBe('USB로 iPhone을 연결하세요.');
  });

  test('a chosen folder is kept and scanned', async () => {
    const f=fixture();const host=f.host();
    await host.addFolder(f.app);
    expect(JSON.parse(readFileSync(join(f.app,'ios-automation/settings.json'),'utf8')).folders).toEqual([f.app]);
    await expect(host.addFolder(join(f.app,'missing'))).rejects.toMatchObject({code:'IOS_AUTOMATION_FOLDER_MISSING'});
  });
});

describe('discovery and requests', () => {
  test('bounded search finds WDA xctestrun files and skips bundles and node_modules', async () => {
    const root=mkdtempSync(join(tmpdir(),'ios-wda-find-'));dirs.push(root);
    mkdirSync(join(root,'.private/device-control/wda-device/Build/Products/Debug-iphoneos/WebDriverAgentRunner-Runner.app'),{recursive:true});
    writeFileSync(join(root,'.private/device-control/wda-device/Build/Products/WebDriverAgentRunner_iphoneos26.5-arm64.xctestrun'),'');
    mkdirSync(join(root,'node_modules/x/Build/Products'),{recursive:true});
    writeFileSync(join(root,'node_modules/x/Build/Products/WebDriverAgentRunner_iphoneos26.5-arm64.xctestrun'),'');
    writeFileSync(join(root,'Other.xctestrun'),'');
    expect(await findWdaXctestruns([root])).toEqual([join(root,'.private/device-control/wda-device/Build/Products/WebDriverAgentRunner_iphoneos26.5-arm64.xctestrun')]);
  });

  test('request parser: documented operations and fields only; MCP gets status/start/stop', () => {
    expect(parseIosAutomationRequest({operation:'start',udid:UDID,buildId:'0123456789abcdef'})).toEqual({operation:'start',udid:UDID,buildId:'0123456789abcdef'});
    expect(()=>parseIosAutomationRequest({operation:'start',udid:'x; rm -rf /'})).toThrow();
    expect(()=>parseIosAutomationRequest({operation:'add-folder',folder:'relative'})).toThrow();
    expect(()=>parseIosAutomationRequest({operation:'status',extra:1})).toThrow();
    expect(()=>parseIosAutomationRequest({operation:'add-folder',folder:'/x'},true)).toThrow();
    expect(agentsToZUseMcpActionForTool('agentstoz_use_ios_automation',{operation:'status'},'controller-id')).toEqual({action:'ios-automation',controllerPortId:'controller-id',iosAutomation:{operation:'status'}});
    expect(()=>agentsToZUseMcpActionForTool('agentstoz_use_ios_automation',{operation:'status',folder:'/x'},'controller-id')).toThrow();
    const parsed=parseAgentsToZUseActionRequest({action:'ios-automation',controllerPortId:'controller-id',iosAutomation:{operation:'start',udid:UDID}});
    expect(parsed.iosAutomation).toEqual({operation:'start',udid:UDID});
    expect(()=>parseAgentsToZUseActionRequest({action:'ios-automation',controllerPortId:'controller-id',iosAutomation:{operation:'rescan'}})).toThrow();
  });

  test('route: macOS only, POST only, refusals carry a code', async () => {
    const f=fixture();
    const post=(body:unknown)=>new Request('http://127.0.0.1:3001/api/ios-automation',{method:'POST',body:JSON.stringify(body)});
    expect(await (await handleIosAutomation(post({operation:'status'}),f.host,{},'win32')).json()).toEqual({success:true,supported:false});
    expect((await handleIosAutomation(new Request('http://127.0.0.1:3001/api/ios-automation'),f.host,{},'darwin')).status).toBe(405);
    const ok=await (await handleIosAutomation(post({operation:'status'}),f.host,{},'darwin')).json() as any;
    expect(ok.success).toBe(true);expect(ok.phase).toBe('idle');
    const bad=await handleIosAutomation(post({operation:'nope'}),f.host,{},'darwin');
    expect(bad.status).toBe(409);expect((await bad.json() as any).code).toBe('IOS_AUTOMATION_REQUEST_INVALID');
  });
});
