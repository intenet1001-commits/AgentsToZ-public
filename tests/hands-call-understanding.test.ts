import {expect,test} from 'bun:test';
import {handsAgentApps,runningAppNamed} from '../src/handsAgentHost';
import {HandsAgent,HANDS_AGENT_TOOLS} from '../src/handsAgent';

/**
 * Why the call understood less than a Workroom agent with the same Hands (docs/plans/call-hands-understanding-2026-12-20.md):
 * a copy running from elsewhere could not be read, and the call's AI had no way to see which apps are there
 * (the lost installed names are tests/hands-app-names-read.test.ts).
 */
const on=()=>true;
/** This Mac's windows, front to back: [bundleId, shown name]. `installed` is what the installed-copy lookup binds. */
function mac(stack:[string,string][],installed:Record<string,string>={}){
  const asn=(i:number)=>`ASN:0x0-0x${(i+16).toString(16)}`;
  return handsAgentApps({
    run:async(_program,args)=>{
      if(args[0]==='visibleProcessList')return stack.map(([,name],i)=>`${asn(i)}-"${name}":`).join(' ');
      if(args[0]==='info'){const i=stack.findIndex((_,n)=>asn(n)===args.at(-1));return i<0?'':`"CFBundleIdentifier"="${stack[i]![0]}"\n"LSDisplayName"="${stack[i]![1]}"\n`;}
      if(args[0]==='find'){const i=stack.findIndex(([id])=>'bundleID='+id===args[1]);return i<0?'':asn(i)+`-"${stack[i]![1]}":`;}
      return '';
    },
    installed:async name=>installed[name]?{bundleId:installed[name]!,pid:1,current:async()=>true}:undefined,
    open:async()=>({opened:true,notice:'핸즈 · 열었습니다.'}),
    installedApps:async find=>find?[{name:'Obsidian'}]:[{name:'Obsidian'},{name:'Calculator',also:['계산기']}],
  });
}
const STACK:[string,string][]=[['com.portmanager.portmanager','AgentsToZ'],['com.apple.Notes','Notes'],['md.obsidian','Obsidian'],['com.google.Chrome','Google Chrome']];

test('a copy running from elsewhere is still the app the person means: it can be read and worked',async()=>{
  // The installed-copy lookup binds nothing for Obsidian (its running copy is on a disk image); before, look said 「not running」.
  const m=mac(STACK);
  expect(await m.running('옵시디언',on)).toMatchObject({name:'Obsidian',bundleId:'md.obsidian'});
  expect(await m.running('오브시디언',on)).toMatchObject({bundleId:'md.obsidian'});
  expect(await m.running('크롬',on)).toMatchObject({bundleId:'com.google.Chrome'});
  expect(await m.running('메모',on)).toMatchObject({bundleId:'com.apple.Notes'});
  expect(await (await m.running('Obsidian',on))!.current!()).toBe(true);
  // Never AgentsToZ itself, nothing that is not running, nothing when the request was stopped.
  expect(await m.running('AgentsToZ',on)).toBeUndefined();
  expect(await m.running('슬랙',on)).toBeUndefined();
  expect(await m.running('옵시디언',()=>false)).toBeUndefined();
});
test('two running apps that fit one name are none',()=>{
  expect(runningAppNamed('Code',[{name:'Code',bundleId:'a.one'},{name:'Code',bundleId:'b.two'}])).toBeUndefined();
  expect(runningAppNamed('Code',[{name:'Code',bundleId:'a.one'},{name:'Code',bundleId:'a.one'}])).toMatchObject({bundleId:'a.one'});
});
test('hands_apps tells the call\'s AI what an MCP agent reads from observe: the front app, the running ones, the installed names',async()=>{
  expect(HANDS_AGENT_TOOLS.map(t=>t.name)).toContain('hands_apps');
  const agent=new HandsAgent({...mac(STACK),control:async()=>{throw Error('no window is read for a list');}});
  const all=await agent.run('voice_1','hands_apps',{},'r1',on);
  expect(all).toMatchObject({state:'read',front:'Notes',running:'Notes, Obsidian, Google Chrome',installed:'Obsidian, Calculator [계산기]'});
  const one=await agent.run('voice_1','hands_apps',{find:'오브시디언'},'r2',on);
  expect(one.message).toContain('Obsidian');
  expect((await agent.run('voice_1','hands_apps',{find:'x',app:'y'},'r3',on)).state).toBe('invalid');
  // An agent without the list is told how to go on instead of failing.
  const bare=new HandsAgent({...mac(STACK),apps:undefined,control:async()=>{throw Error('unused');}});
  expect((await bare.run('voice_1','hands_apps',{},'r4',on)).state).toBe('unavailable');
});
test('a name that fits no running app says how to find the real one',async()=>{
  const agent=new HandsAgent({...mac(STACK),control:async()=>{throw Error('unused');}});
  expect((await agent.run('voice_1','hands_look',{app:'슬랙'},'r5',on)).message).toContain('hands_apps');
});
test('an app that would not open but is on screen already is named with the way to reach it',async()=>{
  const apps=mac(STACK);
  const agent=new HandsAgent({...apps,open:async()=>({opened:false,notice:'핸즈 · Obsidian의 다른 사본이 응용 프로그램 폴더가 아닌 곳에서 실행 중이라 열지 않았습니다.'}),control:async()=>{throw Error('unused');}});
  const result=await agent.run('voice_1','hands_open_app',{app:'옵시디언'},'r6',on);
  expect(result.state).toBe('not-opened');
  expect(result.message).toContain('실행 중이라 열지 않았습니다');expect(result.message).toContain('hands_look {app:"Obsidian"}');
  const gone=new HandsAgent({...apps,open:async()=>({opened:false,notice:'핸즈 · 슬랙 앱을 찾지 못했습니다.'}),control:async()=>{throw Error('unused');}});
  expect((await gone.run('voice_1','hands_open_app',{app:'슬랙'},'r7',on)).message).toBe('슬랙 앱을 찾지 못했습니다.');
});
