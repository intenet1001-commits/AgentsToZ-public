import {expect,test} from 'bun:test';
import {handsAgentApps} from '../src/handsAgentHost';
import {VoiceSessionHost} from '../src/voiceSessionHost';

const on=()=>true;
/** A Mac with these windows, front to back, and this sound level. */
function mac(stack:[string,string][],sound:{level:number|null;muted:boolean}={level:30,muted:false}){
  const ran:string[]=[],opened:unknown[]=[];
  const asn=(i:number)=>`ASN:0x0-0x${(i+16).toString(16)}`;
  const apps=handsAgentApps({
    run:async(program,args)=>{
      const line=[program.split('/').at(-1),...args].join(' ');
      if(args[0]==='visibleProcessList')return stack.map(([,name],i)=>`${asn(i)}-"${name}":`).join(' ');
      if(args[0]==='info'){const i=stack.findIndex((_,n)=>asn(n)===args.at(-1));return i<0?'':`"CFBundleIdentifier"="${stack[i]![0]}"\n"LSDisplayName"="${stack[i]![1]}"\n`;}
      if(args[0]==='find'){const i=stack.findIndex(([id])=>'bundleID='+id===args[1]);return i<0?'':asn(i)+`-"${stack[i]![1]}":`;}
      if(args[1]==='get volume settings')return sound.level===null?'output volume:missing value, output muted:missing value':`output volume:${sound.level}, input volume:50, alert volume:100, output muted:${sound.muted}`;
      ran.push(line);
      const level=args[1]?.match(/output volume (\d+)/),muted=args[1]?.match(/output muted (true|false)/);
      if(level)sound.level=Number(level[1]);if(muted)sound.muted=muted[1]==='true';
      return '';
    },
    installed:async name=>{const hit=stack.find(([,n])=>n===name);return hit?{bundleId:hit[0],current:async()=>true} as never:undefined;},
    open:async app=>{opened.push(app);return {opened:true,notice:'핸즈 · 열었습니다.'};},
  });
  return {apps,ran,opened,sound};
}

test('「이 앱」 is the window behind the call window, never AgentsToZ itself',async()=>{
  expect(await mac([['com.intenet.agentstoz-control','Control'],['com.portmanager.portmanager','AgentsToZ'],['com.apple.Notes','메모'],['com.apple.Safari','Safari']]).apps.front(on)).toEqual({bundleId:'com.apple.Notes',name:'메모'});
  expect(await mac([]).apps.front(on)).toBeUndefined();
  expect(await mac([['com.apple.Notes','메모']]).apps.front(()=>false)).toBeUndefined();
});
test('an address opens in the default browser or in the named app, after that app\'s own checks',async()=>{
  const m=mac([['com.google.Chrome','Google Chrome']]);
  expect((await m.apps.openUrl('https://www.naver.com/',undefined,on)).notice).toBe('핸즈 · 기본 브라우저에서 naver.com 주소를 열었습니다.');
  expect((await m.apps.openUrl('https://example.com/a','Google Chrome',on)).opened).toBe(true);
  expect(m.ran).toEqual(['open https://www.naver.com/','open -b com.google.Chrome https://example.com/a']);
  expect(m.opened).toHaveLength(1);
  expect((await m.apps.openUrl('https://example.com/','Firefox',on)).opened).toBe(false);
  expect((await m.apps.openUrl('https://example.com/',undefined,()=>false)).opened).toBe(false);
  expect(m.ran).toHaveLength(2);
});
test('sound goes up, down, to a level, off and on, and says what it was',async()=>{
  const m=mac([]);
  expect(await m.apps.volume({by:20})).toBe('소리 크기는 30에서 50로 바뀌었습니다.');
  expect(await m.apps.volume({by:-80})).toContain('50에서 0');
  expect(await m.apps.volume({muted:true})).toBe('소리를 껐습니다.');
  expect(await m.apps.volume({to:40})).toContain('40');expect(m.sound.muted).toBe(false);
  expect(await mac([],{level:null,muted:false}).apps.volume({by:10})).toContain('조절할 수 없습니다');
});
test('the idle window offers the one app it guessed, and only for a name that was not there',async()=>{
  const hosts:VoiceSessionHost[]=[];
  const ask=async(answer:Record<string,unknown>)=>{
    const host=new VoiceSessionHost({credentials:{status:()=>({configured:false}),key:async()=>'',configure:async()=>({})},bind:async()=>{throw Error('unused');},provider:async()=>{throw Error('unused');},
      hands:{press:async()=>({success:false,state:'app',notice:''}),stop:()=>({success:true,state:'idle',notice:''}),openApp:async()=>answer as never}} as never);hosts.push(host);
    return host.perform({action:'hands',requestId:'hands_'+Date.now()+'_'+crypto.randomUUID(),text:'코덱쓰 열어'},{owner:'local',active:on,nativeHandsSend:true});
  };
  expect(await ask({opened:false,unclear:true,offer:'Codex',notice:'핸즈 · 혹시 Codex 앱인가요?'})).toEqual({handsNotice:'핸즈 · 혹시 Codex 앱인가요?',handsOffer:'Codex'});
  expect(await ask({opened:true,notice:'핸즈 · Codex 앱을 열었습니다.'})).toEqual({handsNotice:'핸즈 · Codex 앱을 열었습니다.'});
  await Promise.all(hosts.map(h=>h.shutdown()));
});
