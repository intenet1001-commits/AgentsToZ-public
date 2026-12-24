import {expect,spyOn,test} from 'bun:test';
import {LiveHands} from '../src/liveHands';

// The person goes on using the Mac while Hands works. Control refuses, before sending anything, an action that would meet
// their input in the same app. Hands reads the screen again and continues; only 「직접 하기」 on the floating bar stops it.
const bundleId='com.apple.calculator',requestId='hands_person_busy_test',yes=()=>true;
const instance={bundleId,pid:72,current:async()=>true};
// Control gives a failed element reading as the reason itself, a failed guard beside it.
const element=/^(?:element-|dialog-|action-|background-)/;

function app(refusals:string[],change:(turn:number)=>{title?:string;empty?:boolean;foreground?:number}=()=>({})){
  const sent:string[]=[];let observations=0;
  const view=()=>{
    const {title='Calculator',empty=true,foreground=1}=change(++observations),at=observations*10;
    return {success:true,observationId:'obs_'+observations,observation:{
      application:{id:'app',bundleId},scope:{kind:'application',application:{bundleId,pid:72}},foreground:{pid:foreground,processStart:'1'},
      // Every view has its own refs.
      elements:[{role:'window',name:title,ref:'e'+at},{role:'button',name:'7',ref:'e'+(at+1)},{role:'searchfield',empty,ref:'e'+(at+2)}],
    }};
  };
  const act=(kind:string)=>async(observationId:string,ref:string,id:string)=>{
    expect(observationId).toBe('obs_'+observations);
    sent.push([kind,ref,id].join(' '));
    const reason=refusals.shift();
    return {success:true,receipt:reason?{requestId:id,state:'refused',...(element.test(reason)?{reason}:{reason:'guard-refused',guardReason:reason})}:{requestId:id,state:'confirmed'}};
  };
  return {sent,observations:()=>observations,control:{observe:async()=>view(),observeWindows:async()=>view(),
    press:act('press'),setValue:act('fill'),close:act('close')}};
}
type App=ReturnType<typeof app>;
const actions={
  press:(hands:LiveHands,a:App)=>hands.press('owner','voice',{bundleId,label:'7',mode:'auto'},requestId,async()=>a.control,yes),
  fill:(hands:LiveHands,a:App)=>hands.fill('owner',{app:{bundleId},field:'검색',text:'sample'},requestId,async()=>a.control,yes,async()=>undefined),
  close:(hands:LiveHands,a:App)=>hands.closeWindows('owner',{installedName:'계산기',all:false},requestId,async()=>a.control,yes,async()=>instance),
};
/** Runs the pauses between tries at once. */
async function withoutPauses(run:()=>Promise<void>){
  const timer=spyOn(globalThis,'setTimeout').mockImplementation(((done:()=>void)=>{queueMicrotask(done);return 0;}) as never);
  try{await run();}finally{timer.mockRestore();}
}
const kinds=Object.keys(actions) as (keyof typeof actions)[];

test.each(kinds)('%s continues after the person paused, on a fresh view and under a new request',async kind=>{
  const a=app(['human-active-idle','human-active-events'],turn=>({foreground:turn}));
  expect(await actions[kind](new LiveHands(),a)).toMatchObject({success:true,state:'confirmed',requestId});
  expect(a.sent).toHaveLength(3);
  for(const part of [1,2])expect(new Set(a.sent.map(line=>line.split(' ')[part])).size).toBe(3);
  expect(a.observations()).toBe(3);
});

test.each(kinds)('%s stops when the person took over, without another try',async kind=>{
  const a=app(['person-has-control','person-has-control']);
  const result=await actions[kind](new LiveHands(),a);
  expect(result.success).toBe(false);
  expect(result.notice).toContain('직접 조작 중');
  expect(a.sent).toHaveLength(1);
});

test.each(kinds)('%s is not repeated for another refusal',async kind=>{
  const a=app(['protected-target']);
  expect((await actions[kind](new LiveHands(),a)).success).toBe(false);
  expect(a.sent).toHaveLength(1);
});

// A busy app answers Control's reading late, or the call window came to the front after it. Nothing was sent, so the
// window is read again, twice at most.
test.each(kinds)('%s reads the window again when Control says that reading no longer holds',kind=>withoutPauses(async()=>{
  for(const reason of ['protected-foreground','element-changed','human-state-unavailable']){
    const a=app([reason,reason]);
    expect(await actions[kind](new LiveHands(),a)).toMatchObject({success:true,state:'confirmed'});
    expect(a.sent).toHaveLength(3);
    const changed=app([reason,reason,reason,reason]),result=await actions[kind](new LiveHands(),changed);
    expect(result.success).toBe(false);
    expect(result.notice).toContain(reason==='protected-foreground'?'보호된 앱이 앞에':`(${reason})`);
    expect(changed.sent).toHaveLength(3);
  }
}));

test.each(kinds)('%s is not repeated when the app itself returned an error',async kind=>{
  const a=app(['background-action-failed']);
  expect((await actions[kind](new LiveHands(),a)).success).toBe(false);
  expect(a.sent).toHaveLength(1);
});

test('a password or permission window is not tried again and is named',async()=>{
  const a=app(['protected-overlay']);
  expect((await actions.close(new LiveHands(),a)).notice).toContain('암호·권한 창');
  expect(a.sent).toHaveLength(1);
});

test.each(['press','fill'] as const)('%s does not go to another document that appeared while waiting',async kind=>{
  const a=app(['human-active-idle'],turn=>({title:turn===1?'First':'Second'}));
  expect(await actions[kind](new LiveHands(),a)).toMatchObject({success:false,state:'changed'});
  expect(a.sent).toHaveLength(1);
});

test('text the person wrote while Hands waited is not replaced',async()=>{
  const a=app(['human-active-events'],turn=>({empty:turn===1}));
  expect(await actions.fill(new LiveHands(),a)).toMatchObject({success:false,state:'changed'});
  expect(a.sent).toHaveLength(1);
});

test('"핸즈 멈춰" ends the wait',async()=>{
  const hands=new LiveHands(),a=app(['human-active-idle','human-active-idle']);
  const result=actions.press(hands,a);
  while(!a.sent.length)await Promise.resolve();
  await Promise.resolve();
  expect(hands.stop('owner').state).toBe('cancelled');
  expect((await result).state).toBe('cancelled');
  expect(a.sent).toHaveLength(1);
});

test('a person who keeps using that app gets a plain answer after a bounded wait',()=>withoutPauses(async()=>{
  const a=app(Array(50).fill('human-active-events'));
  const start=performance.now(),clock=spyOn(performance,'now').mockImplementation(()=>start+a.sent.length*3_000);
  try{
    const result=await actions.press(new LiveHands(),a);
    expect(result).toMatchObject({success:false,state:'refused'});
    expect(result.notice).toContain('계속 쓰고 있어');
    expect(a.sent).toHaveLength(5);
  }finally{clock.mockRestore();}
}));

test('an AI sees its own refusal at once and decides',async()=>{
  const a=app(['human-active-idle']);
  expect(await new LiveHands().press('owner','mcp',{bundleId,label:'7',mode:'auto'},requestId,async()=>a.control,yes)).toMatchObject({state:'refused'});
  expect(a.sent).toHaveLength(1);
});
