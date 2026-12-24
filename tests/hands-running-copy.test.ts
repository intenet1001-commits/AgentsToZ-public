import {afterEach,expect,test} from 'bun:test';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHandsRunningCopyCheck,foregroundHandsApp,type HandsRunningCopyCheck} from '../src/macSetupEffects';
import {handsAppLocation,handsRunningCopyNotices} from '../src/handsRunningCopy';

// The person's case: Obsidian is installed in /Applications, and another, newer Obsidian runs from a mounted image in a
// temporary folder, signed by the same developer. Every program here is a fake: nothing reaches a real app.
const installed='/Applications/Obsidian.app',bundle='md.obsidian';
const copyPath='/private/tmp/cs-coex-transcribe.rFr6c3/obsidian-mount/Obsidian.app';
const dirs:string[]=[];afterEach(()=>dirs.splice(0).forEach(d=>rmSync(d,{recursive:true,force:true})));

/** Launch Services and the input script as fakes. `copies`: the paths registered for the bundle ID, serials 0x10, 0x11… */
function mac(copies:string[],{raises=true,front0=false}:{raises?:boolean;front0?:boolean}={}){
  const calls:string[][]=[];
  let front=front0?'ASN:0x0-0x10:':'ASN:0x0-0x1:';
  const serial=(i:number)=>'ASN:0x0-0x'+(0x10+i).toString(16);
  const run=async(program:string,args:string[])=>{
    calls.push([program,...args]);
    if(program==='/usr/bin/osascript'){
      const [path,,act,pid]=args.slice(4);
      if(act==='look')return 'free';
      if(act==='raise'){expect([path,pid]).toEqual([copies[0],'4242']);if(raises)front='ASN:0x0-0x10:';return 'raised';}
      return 'left';
    }
    if(program!=='/usr/bin/lsappinfo')throw Error('unexpected program '+program);
    if(args[0]==='front')return front;
    if(args[0]==='find')return copies.map((_,i)=>serial(i)+'-"Obsidian":').join('\n');
    const i=copies.findIndex((_,i)=>args.at(-1)===serial(i));
    if(i<0)return '';
    if(args.length===6)return `"CFBundleIdentifier"="${bundle}"\n"LSBundlePath"="${copies[i]}"`;
    return ['"pid"='+(4242+i),'"CFBundleIdentifier"="'+bundle+'"','"LSBundlePath"="'+copies[i]+'"','"CFBundleExecutablePath"="'+copies[i]+'/Contents/MacOS/Obsidian"'].join('\n');
  };
  return {run,calls,opened:()=>calls.filter(c=>c[0]==='/usr/bin/open'),raised:()=>calls.filter(c=>c[0]==='/usr/bin/osascript'&&c[7]==='raise')};
}
const control={background:async()=>true,foreground:async()=>true};
const checker=(verdict:'same'|'different'|'timeout',asked:unknown[]=[]):HandsRunningCopyCheck=>async copy=>{asked.push(copy);return verdict;};

test('a copy with the installed copy\'s signature that already runs elsewhere is brought forward, never opened again',async()=>{
  const m=mac([copyPath]),asked:unknown[]=[],seen:string[]=[];
  const result=await foregroundHandsApp(m.run,installed,bundle,AbortSignal.timeout(4000),()=>true,'[1,2,3]',undefined,control,undefined,undefined,
    {check:checker('same',asked),seen:path=>seen.push(path)});
  expect(result).toBe('opened-running-copy');
  expect(asked).toEqual([{pid:4242,path:copyPath}]);
  expect(seen).toEqual([copyPath]);
  expect(m.opened()).toEqual([]);
  // Raised by its process ID, which the script checks against the copy's path: no launch can start a second copy.
  expect(m.raised().length).toBe(1);
});

test('a running copy already in front is left as it is and reported as used',async()=>{
  const m=mac([copyPath],{front0:true});
  expect(await foregroundHandsApp(m.run,installed,bundle,AbortSignal.timeout(4000),()=>true,'[1,2,3]',undefined,control,undefined,undefined,
    {check:checker('same')})).toBe('opened-running-copy');
  expect(m.raised()).toEqual([]);expect(m.opened()).toEqual([]);
});

test('a running copy that does not come to the front, or that another AI\'s control keeps behind, is reported as behind',async()=>{
  const stays=mac([copyPath],{raises:false});
  expect(await foregroundHandsApp(stays.run,installed,bundle,AbortSignal.timeout(6000),()=>true,'[1,2,3]',undefined,control,undefined,undefined,
    {check:checker('same')})).toBe('opened-running-copy-behind');
  const held=mac([copyPath]);
  expect(await foregroundHandsApp(held.run,installed,bundle,AbortSignal.timeout(4000),()=>true,'[1,2,3]',undefined,
    {background:async()=>true,foreground:async()=>false},undefined,undefined,{check:checker('same')})).toBe('opened-running-copy-behind');
  expect(held.raised()).toEqual([]);expect([...stays.opened(),...held.opened()]).toEqual([]);
});

test.each([
  ['a different or invalid signature','different','running-elsewhere'],
  ['a signature check that runs out of time','timeout','running-elsewhere-timeout'],
] as const)('a running copy with %s is not touched',async(_,verdict,expected)=>{
  const m=mac([copyPath]);
  expect(await foregroundHandsApp(m.run,installed,bundle,AbortSignal.timeout(4000),()=>true,'[1,2,3]',undefined,control,undefined,undefined,
    {check:checker(verdict)})).toBe(expected);
  expect(m.calls.filter(c=>c[0]!=='/usr/bin/lsappinfo')).toEqual([]);
});

test('several running copies, or a browser profile that would need a second copy, are not touched and not checked',async()=>{
  const asked:unknown[]=[];
  const several=mac([copyPath,'/Volumes/Obsidian/Obsidian.app']);
  expect(await foregroundHandsApp(several.run,installed,bundle,AbortSignal.timeout(4000),()=>true,'[1,2,3]',undefined,control,undefined,undefined,
    {check:checker('same',asked)})).toBe('running-elsewhere-several');
  const both=mac([copyPath,installed]);
  expect(await foregroundHandsApp(both.run,installed,bundle,AbortSignal.timeout(4000),()=>true,'[1,2,3]',undefined,control,undefined,undefined,
    {check:checker('same',asked)})).toBe('running-elsewhere-several');
  const profile=mac([copyPath]);
  expect(await foregroundHandsApp(profile.run,installed,bundle,AbortSignal.timeout(4000),()=>true,'[1,2,3]',undefined,control,undefined,'Profile 1',
    {check:checker('same',asked)})).toBe('running-elsewhere-profile');
  expect(asked).toEqual([]);
  expect([...several.calls,...both.calls,...profile.calls].filter(c=>c[0]!=='/usr/bin/lsappinfo')).toEqual([]);
});

test('a cancelled request does not raise a verified copy',async()=>{
  const m=mac([copyPath]);let live=true;
  expect(await foregroundHandsApp(m.run,installed,bundle,AbortSignal.timeout(4000),()=>live,'[1,2,3]',undefined,control,undefined,undefined,
    {check:async()=>{live=false;return 'same';}})).toBe('cancelled');
  expect(m.raised()).toEqual([]);
});

function bundleDir(root:string,name:string){
  const path=join(root,name);
  mkdirSync(join(path,'Contents/_CodeSignature'),{recursive:true});
  writeFileSync(join(path,'Contents/Info.plist'),'<plist/>');writeFileSync(join(path,'Contents/_CodeSignature/CodeResources'),'x');
  return path;
}
const DESIGNATED='identifier "md.obsidian" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = "6JSW4SJWN9"';

test('the copy must meet the installed copy\'s designated requirement on disk and in its process, and pass Gatekeeper; the bundle check is cached by path and time',async()=>{
  const root=mkdtempSync(join(tmpdir(),'atz-hands-copy-'));dirs.push(root);
  const own=bundleDir(root,'Installed.app'),copy=bundleDir(root,'Copy.app'),calls:string[][]=[];
  let team='6JSW4SJWN9';
  const check=createHandsRunningCopyCheck(async(program,args)=>{
    calls.push([program,...args]);
    if(program==='/usr/bin/codesign'&&args[0]==='-d')return 'designated => '+DESIGNATED+'\n';
    // The copy's own team is what codesign would compare.
    if(program==='/usr/bin/codesign'&&!args.at(-2)!.includes(team))throw Error('MAC_SETUP_PROCESS');
    return '';
  })(own,bundle);
  const requirement=`=(${DESIGNATED}) and identifier "${bundle}"`;
  expect(await check({pid:4242,path:copy},AbortSignal.timeout(2000))).toBe('same');
  expect(calls).toEqual([
    ['/usr/bin/codesign','-d','-r-',own],
    ['/usr/bin/codesign','--verify','-R',requirement,'4242'],
    ['/usr/bin/codesign','--verify','--deep','--strict','-R',requirement,copy],
    ['/usr/sbin/spctl','--assess','--type','execute',copy],
  ]);
  calls.length=0;
  expect(await check({pid:4243,path:copy},AbortSignal.timeout(2000))).toBe('same');
  // Same bundles, unchanged: only the running process is checked again.
  expect(calls).toEqual([['/usr/bin/codesign','--verify','-R',requirement,'4243']]);
  // A re-signed or replaced copy is checked in full again.
  calls.length=0;const later=new Date(Date.now()+5000);utimesSync(join(copy,'Contents/Info.plist'),later,later);
  team='OTHERTEAM1';
  expect(await check({pid:4243,path:copy},AbortSignal.timeout(2000))).toBe('different');
  expect(calls.length).toBe(4);
});

test('an ad-hoc installed copy ties nothing to a developer, a slow check is a timeout, and a cancelled request is not a verdict',async()=>{
  const root=mkdtempSync(join(tmpdir(),'atz-hands-copy-'));dirs.push(root);
  const own=bundleDir(root,'Installed.app'),copy=bundleDir(root,'Copy.app'),calls:string[][]=[];
  const adhoc=createHandsRunningCopyCheck(async(program,args)=>{calls.push([program,...args]);return 'designated => cdhash H"0123456789abcdef0123456789abcdef01234567"\n';})(own,bundle);
  expect(await adhoc({pid:4242,path:copy},AbortSignal.timeout(2000))).toBe('different');
  expect(calls.length).toBe(1);
  const slow=createHandsRunningCopyCheck(async(program,args,signal)=>{
    if(args[0]==='-d')return 'designated => '+DESIGNATED;
    // Like macSetupCommand: an aborted child rejects with its own error, not the timer's.
    return new Promise<string>((_,reject)=>{
      if(signal.aborted)reject(Error('MAC_SETUP_PROCESS'));
      else signal.addEventListener('abort',()=>reject(Error('MAC_SETUP_PROCESS')),{once:true});
    });
  },40)(own,bundle);
  const started=Date.now();
  expect(await slow({pid:4242,path:copy},AbortSignal.timeout(5000))).toBe('timeout');
  expect(Date.now()-started).toBeLessThan(2000);
  const stop=new AbortController();
  const pending=slow({pid:4242,path:copy},stop.signal);stop.abort(Error('cancelled'));
  await expect(pending).rejects.toThrow('cancelled');
});

test('the answer says where the copy runs and never claims the installed app is missing or asks to quit first',()=>{
  const where=handsAppLocation(copyPath,'/Users/person');
  expect(where).toBe('임시 폴더(obsidian-mount)');
  const notices=handsRunningCopyNotices('Obsidian',where,'지금 쓰는 앱은 그대로 앞에 두었습니다.','Work');
  for(const text of Object.values(notices)){
    expect(text).not.toMatch(/폴더에 없|찾지 못|폴더가 아닌 곳/);
    // Closing the person's copy is only an option for using the installed one, never the first thing asked.
    expect(text.split('. ')[0]).not.toMatch(/닫|종료/);
  }
  expect(notices['opened-running-copy']).toBe('핸즈 · 이미 임시 폴더(obsidian-mount)에서 켜져 있던 Obsidian 앱을 앞으로 가져왔습니다. 새로 열지 않았습니다.');
  expect(notices['running-elsewhere']).toContain('Obsidian 앱이 이미 임시 폴더(obsidian-mount)에서 켜져 있는데, 그 사본의 서명이 설치된 Obsidian 앱과 같은 개발자의 유효한 서명으로 확인되지 않아 손대지 않았습니다.');
  expect(notices['running-elsewhere']).toContain('설치된 Obsidian 앱을 쓰려면 그 사본을 닫은 뒤');
  expect(notices['running-elsewhere-timeout']).toContain('제시간에 확인하지 못해 손대지 않았습니다');
  expect(handsAppLocation('/Volumes/Obsidian 1.15/Obsidian.app','/Users/person')).toBe('디스크 「Obsidian 1.15」');
  expect(handsAppLocation('/Users/person/Downloads/Obsidian.app','/Users/person')).toBe('다운로드 폴더');
  expect(handsAppLocation('/Users/person/work/builds/x/Obsidian.app','/Users/person')).toBe('~/…/builds/x');
  expect(handsAppLocation('/opt/apps/Obsidian.app','/Users/person')).toBe('/opt/apps');
  expect(handsAppLocation(undefined,'/Users/person')).toBe('다른 위치');
});

test('the call window, the call\'s AI and an agent on the MCP all answer through the same open path and these sentences',()=>{
  const server=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
  // openHandsApp serves the spoken 「열어」, hands_open_app and agentstoz_use_hands operation=open alike.
  expect(server).toContain('openApp:openHandsApp,');
  expect(server).toContain('open:(app,active)=>openHandsApp(app,active),');
  expect(server.match(/\.\.\.handsRunningCopyNotices\(/g)?.length).toBe(2);
  expect(server).not.toContain('응용 프로그램 폴더가 아닌 곳');
});
