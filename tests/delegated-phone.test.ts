import {describe,expect,test} from 'bun:test';
import {DelegatedPhone,PHONE_DIAL_CANCELLED,PHONE_NO_ANSWER,PHONE_NO_CONNECTION_FAILED,PHONE_NO_CONNECTION_UNKNOWN,delegatedPhoneDraft,normalizePhoneNumber,validatePhoneDraft,type PhoneDriver,type PhoneLine} from '../src/delegatedPhone';
const draft={name:'예시 식당',number:'02-0000-0000',purpose:'토요일 저녁 두 자리 문의'};
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};}
function fixture(aiLimitMs?:number){
  const connected=deferred<boolean>(),ready=deferred<void>(),events:string[]=[];
  let remoteEnd:(()=>void)|undefined,relayEvents:Parameters<PhoneDriver['relay']>[3]|undefined;
  const line:PhoneLine={
    connected:()=>connected.promise,
    onEnded(fn){remoteEnd=fn;return()=>{remoteEnd=undefined;};},
    async giveToHuman(){events.push('human');return true;},
    async end(){events.push('end');return true;},
  };
  const driver:PhoneDriver={
    async dial(){events.push('dial');return line;},
    relay(_line,_purpose,_signal,callbacks){relayEvents=callbacks;events.push('relay');return {ready:ready.promise,stop:()=>events.push('stop'),steer:text=>events.push('steer:'+text)};},
  };
  return {call:new DelegatedPhone(driver,aiLimitMs),connected,ready,events,line,driver,
    peerEnd:()=>remoteEnd?.(),caption:()=>relayEvents?.caption({speaker:'peer',text:'확인된 답변',final:true}),
    late:()=>relayEvents?.caption({speaker:'ai',text:'늦은 자막',final:true})};
}
async function until(test:()=>boolean){
  for(let i=0;i<24;i++){if(test())return;await Promise.resolve();}
  expect(test()).toBe(true);
}
describe('delegated phone approval and ownership',()=>{
  test('routes clear requests to a draft without guessing a missing or ambiguous number',()=>{
    expect(delegatedPhoneDraft('아젠투지, 이 식당에 전화해서 토요일 7시 두 자리 가능한지 물어봐.')).toMatchObject({name:'이 식당',number:'',purpose:'토요일 7시 두 자리 가능한지 물어봐.'});
    expect(delegatedPhoneDraft('아젠투지, 예시 식당에 02-0000-0000 전화해서 영업시간 물어봐')).toMatchObject({number:'0200000000'});
    expect(delegatedPhoneDraft('대신 전화 02-0000-0000 또는 02-0000-0001')).toMatchObject({number:'',numberHint:expect.stringContaining('여러 개')});
    expect(delegatedPhoneDraft('아젠투지, 전화하지 말고 문자로 물어봐')).toBeNull();
    expect(delegatedPhoneDraft('전화해서 물어보라는 말은 무슨 뜻이야?')).toBeNull();
    for(const number of ['112','119','0200000000,123','0200000000#','02 0000 0000\n','tel:0200000000','02.0000.0000'])expect(normalizePhoneNumber(number)).toBeNull();
    expect(validatePhoneDraft({...draft,number:''})).toBeNull();
  });
  test('confirmation is one attempt and dial acceptance is never connection',async()=>{
    const f=fixture();await f.call.confirm({...draft,number:''});expect(f.events).toEqual([]);
    const pending=f.call.confirm(draft);await f.call.confirm(draft);
    await until(()=>f.call.snapshot().phase==='awaiting-connection');
    expect(f.events).toEqual(['dial']);
    f.connected.resolve(false);await pending;
    expect(f.call.snapshot().phase).toBe('failed');expect(f.events).toEqual(['dial']);
  });
  test('the Mac confirmation window can remain open past the ordinary operation timeout',async()=>{
    const f=fixture();
    const call=new DelegatedPhone(f.driver,undefined,40,{timeoutMs:2_000,notice:'Confirm the call on the Mac'});
    const pending=call.confirm(draft);
    try {
      await until(()=>call.snapshot().phase==='awaiting-connection');
      await Bun.sleep(60);
      expect(call.snapshot()).toMatchObject({phase:'awaiting-connection',notice:'Confirm the call on the Mac'});
      expect(f.events).toEqual(['dial']);
      f.connected.resolve(true);
      f.ready.resolve();
      await pending;
      expect(call.snapshot().phase).toBe('ai');
      expect(f.events).toEqual(['dial','relay']);
    } finally {call.detach();await pending;}
  });
  test('takes over after stopping AI, preserves line, suppresses late captions and steering',async()=>{
    const f=fixture();f.connected.resolve(true);f.ready.resolve();await f.call.confirm(draft);f.caption();
    expect(f.call.steer('창가 자리도 확인')).toBe(true);
    await f.call.takeover();f.late();expect(f.call.steer('재시작')).toBe(false);
    expect(f.events).toEqual(['dial','relay','steer:창가 자리도 확인','stop','human']);
    expect(f.call.snapshot()).toMatchObject({phase:'human',captions:[{speaker:'peer',text:'확인된 답변',final:true}]});
    await f.call.end();expect(f.events.at(-1)).toBe('end');
    expect(f.call.snapshot()).toMatchObject({phase:'ended',outcome:'상대방 마지막 확인 발언: 확인된 답변'});
  });
  test('takeover during setup stops the exact relay before switching and late readiness cannot revive it',async()=>{
    const f=fixture();f.connected.resolve(true);const pending=f.call.confirm(draft);
    await until(()=>f.events.includes('relay'));await f.call.takeover();
    f.ready.resolve();await pending;f.late();
    expect(f.events).toEqual(['dial','relay','stop','human']);expect(f.call.snapshot().phase).toBe('human');
    expect(f.call.snapshot().captions).toEqual([]);await f.call.end();
  });
  test('failed stop never claims the human route switched',async()=>{
    const f=fixture();f.connected.resolve(true);
    f.driver.relay=()=>({ready:Promise.resolve(),stop:()=>{throw Error('test');},steer:()=>{}});
    await f.call.confirm(draft);await f.call.takeover();
    expect(f.events).toEqual(['dial']);expect(f.call.snapshot().phase).toBe('handoff-unconfirmed');
    await f.call.end();expect(f.call.snapshot().phase).toBe('unknown');
  });
  test('failed route change is shown separately, peer hangup retires the call',async()=>{
    const f=fixture();f.connected.resolve(true);f.ready.resolve();f.line.giveToHuman=async()=>false;
    await f.call.confirm(draft);await f.call.takeover();expect(f.call.snapshot().phase).toBe('handoff-unconfirmed');
    f.peerEnd();f.late();expect(f.call.snapshot().phase).toBe('ended');expect(f.events).toEqual(['dial','relay','stop']);
  });
  test('end while dialing cannot revive the attempt or create a second dial',async()=>{
    const f=fixture(),pendingDial=deferred<PhoneLine>();f.driver.dial=()=>pendingDial.promise;
    const pending=f.call.confirm(draft);await f.call.end();pendingDial.resolve(f.line);await pending;await f.call.confirm(draft);
    expect(f.call.snapshot().phase).toBe('unknown');expect(f.events).toEqual([]);
  });
  test('AI limit hands the same line to the human; closing the card does not hang it up',async()=>{
    const f=fixture(5),handedOff=deferred<void>();
    f.connected.resolve(true);f.ready.resolve();
    const off=f.call.subscribe(()=>{if(f.call.snapshot().phase==='human')handedOff.resolve();});
    await f.call.confirm(draft);await handedOff.promise;off();
    f.call.dispose();f.late();
    expect(f.events).toEqual(['dial','relay','stop','human']);
    expect(f.call.snapshot().captions).toEqual([]);
  });
  test('ending during route handoff aborts that operation before asking the same line to end',async()=>{
    const f=fixture(),route=deferred<boolean>();let handoffSignal:AbortSignal|undefined;
    f.connected.resolve(true);f.ready.resolve();
    f.line.giveToHuman=signal=>{handoffSignal=signal;return route.promise;};
    f.line.end=async()=>{expect(handoffSignal?.aborted).toBe(true);return true;};
    await f.call.confirm(draft);const switching=f.call.takeover();await f.call.end();route.resolve(true);await switching;
    expect(f.call.snapshot().phase).toBe('ended');
  });
});

describe('delegated phone named outcomes',()=>{
  test('a connection timeout with no call on the line fails with the named reason; otherwise it stays unknown',async()=>{
    for(const [active,phase,notice] of [[false,'failed',PHONE_NO_CONNECTION_FAILED],[true,'unknown',PHONE_NO_CONNECTION_UNKNOWN],[undefined,'unknown',PHONE_NO_CONNECTION_UNKNOWN]] as const){
      const f=fixture();
      f.line.callActive=async()=>{if(active===undefined)throw Error('status unavailable');return active;};
      const call=new DelegatedPhone(f.driver,undefined,1_000,{timeoutMs:20,notice:'waiting'});
      await call.confirm(draft);
      expect(call.snapshot()).toMatchObject({phase,notice});
      expect(f.events).toEqual(['dial']);
    }
  });
  test('the operator can report no answer while waiting; it ends through the line and never redials',async()=>{
    const f=fixture();
    const pending=f.call.confirm(draft);
    await until(()=>f.call.snapshot().phase==='awaiting-connection');
    await f.call.end('no-answer');
    await pending;
    expect(f.call.snapshot()).toMatchObject({phase:'failed',notice:PHONE_NO_ANSWER});
    expect(f.events).toEqual(['dial','end']);
  });
  test('no-answer is ignored once the AI phase has started',async()=>{
    const f=fixture();
    const pending=f.call.confirm(draft);f.connected.resolve(true);f.ready.resolve();await pending;
    await f.call.end('no-answer');
    expect(f.call.snapshot().phase).toBe('ai');
    f.call.detach();
  });
  test('the AI time limit names the takeover cause',async()=>{
    const f=fixture(30);
    const pending=f.call.confirm(draft);f.connected.resolve(true);f.ready.resolve();await pending;
    await Bun.sleep(60);
    expect(f.call.snapshot().phase).not.toBe('ai');
    expect(f.call.snapshot().notice).toContain('통화 시간 제한에 도달해 AI를 멈췄습니다.');
  });
  test('a steer failure names the takeover cause',async()=>{
    const f=fixture();
    f.driver.relay=()=>({ready:Promise.resolve(),stop:()=>f.events.push('stop'),steer(){throw Error('provider gone');}});
    const pending=f.call.confirm(draft);f.connected.resolve(true);await pending;
    expect(f.call.snapshot().phase).toBe('ai');
    expect(f.call.steer('창가 자리도요')).toBe(false);
    await until(()=>f.call.snapshot().phase==='human');
    expect(f.call.snapshot().notice).toContain('추가 지시를 전달하지 못해 AI를 멈췄습니다.');
  });
  test('a relay notice changes only the notice in the AI phase, and clearing it restores the default',async()=>{
    const f=fixture();
    let notice:((text?:string)=>void)|undefined;
    f.driver.relay=(_l,_p,_s,events)=>{notice=events.notice;return {ready:Promise.resolve(),stop:()=>{},steer(){}};};
    const pending=f.call.confirm(draft);f.connected.resolve(true);await pending;
    notice?.('AI가 응답하지 않습니다');
    expect(f.call.snapshot()).toMatchObject({phase:'ai',notice:'AI가 응답하지 않습니다'});
    notice?.(undefined);
    expect(f.call.snapshot()).toMatchObject({phase:'ai',notice:'아젠투지가 대신 통화 중입니다.'});
    await f.call.takeover();
    notice?.('늦은 알림');
    expect(f.call.snapshot().notice).not.toBe('늦은 알림');
  });
  test('a relay start failure names the cause without echoing the internal error',async()=>{
    const f=fixture();
    f.driver.relay=()=>({ready:Promise.reject(Error('CALL_AI_DISCLOSURE_UNCONFIRMED')),stop:()=>f.events.push('stop'),steer(){}});
    const pending=f.call.confirm(draft);f.connected.resolve(true);await pending;
    await until(()=>f.call.snapshot().phase==='human');
    expect(f.call.snapshot().notice).toContain('AI 통화 연결을 시작하지 못했습니다.');
    expect(f.call.snapshot().notice).not.toContain('CALL_');
  });
});

test('ending while the dial request is still running names a cancelled request, not a failed end (call-smooth)',async()=>{
  let dialSignal:AbortSignal|undefined;
  const pending=deferred<PhoneLine>();
  const call=new DelegatedPhone({
    dial(_plan,signal){dialSignal=signal;return pending.promise;},
    relay(){throw Error('no relay before a line');},
  });
  const confirm=call.confirm(draft);
  await until(()=>call.snapshot().phase==='dial-requested');
  await call.end();
  // Still `unknown` (the Phone app may already have the request), but it says what happened. No call summary.
  expect(call.snapshot()).toMatchObject({phase:'unknown',notice:PHONE_DIAL_CANCELLED,outcome:undefined});
  expect(dialSignal?.aborted).toBe(true);
  await confirm;
  expect(call.snapshot().phase).toBe('unknown');
});
