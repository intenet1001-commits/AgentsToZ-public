import {expect,test} from 'bun:test';
import {KAKAO_CONTROL_SEARCH,KAKAO_CONTROL_COMPOSER,KAKAO_CONTROL_CLEARED,KAKAO_CONTROL_SEND,LiveKakaoTalk,type LiveKakaoScope} from '../src/liveKakaoTalk';

const room='cs-assistant',message='테스트';
type Row = {role:string;name?:string;ref?:string;value?:string;dialog?:boolean;disabled?:boolean};
const allowed=()=>true;
function fixture(initial={open:true, search:false, draft:undefined as string|undefined, duplicate:false, delivery:true, confirmed:false}){
  const state={...initial};
  const operations:string[]=[];
  let version=0;
  let released=0;
  const editor=()=>({role:'textarea',name:state.confirmed?KAKAO_CONTROL_CLEARED:KAKAO_CONTROL_COMPOSER,ref:'e5',...(state.draft!==undefined?{value:state.draft}:{})});
  const rows=():Row[]=>[
    {role:'window',name:'KakaoTalk',ref:'e1'},
    {role:'button',name:'Search',ref:'e2'},
    ...(state.search?[{role:'searchfield',name:KAKAO_CONTROL_SEARCH,ref:'e3',value:room},
      {role:'row',name:room,ref:'e4'},
      ...(state.duplicate?[{role:'row',name:room,ref:'e9'}]:[])]:[]),
    {role:'window',name:'cs-assistant, 다른 사람',ref:'e7'},
    {role:'textarea',name:'Enter a message',ref:'e8'},
    ...(state.open?[{role:'window',name:room,ref:'e6'},...(state.confirmed?[{role:'textarea',value:message}]:[]),
      editor(),...(state.draft===message?[{role:'button',name:KAKAO_CONTROL_SEND,ref:'e10'}]:[])]:[]),
  ];
  const receipt=(requestId:string,outcome='confirmed')=>({success:true,receipt:{requestId,state:outcome}});
  const control:LiveKakaoScope={
    observe:async()=>({success:true,observationId:'scope_'+ ++version,
      observation:{application:{bundleId:'com.kakao.KakaoTalkMac'},elements:rows()}}),
    setValue:async(id,ref,requestId,value)=>{
      expect(id).toBe('scope_'+version);
      expect(ref).toBe('e5'); state.draft=value;operations.push('compose');return receipt(requestId);
    },
    press:async(id,ref,requestId)=>{
      expect(id).toBe('scope_'+version);
      if(ref==='e2'){state.search=true;operations.push('search');return receipt(requestId);}
      if(ref==='e4'){state.open=true;operations.push('open exact row');return receipt(requestId);}
      expect(ref).toBe('e10');expect(state.draft).toBe(message);operations.push('send');
      if(state.delivery){state.draft=undefined;state.confirmed=true;}
      return receipt(requestId,'dispatched-unverified');
    },
    release:()=>{released++;},
  };
  const hands=new LiveKakaoTalk(async()=>control,async()=>{});
  const revise=(update:(rows:Row[])=>void)=>{
    const observe=control.observe;
    control.observe=async()=>{
      const view=await observe() as {observation:{elements:Row[]}};
      update(view.observation.elements);
      return view;
    };
  };
  return {hands,operations,releases:()=>released,state,control,revise};
}

test('native chat search and composer confirm the exact room and require new chat evidence',async()=>{
  const f=fixture({open:false, search:false, draft:undefined, duplicate:false, delivery:true, confirmed:false});
  expect((await f.hands.run('local',room,message,true,allowed)).state).toBe('sent');
  expect(f.operations).toEqual(['search','open exact row','compose','send']);
  expect(f.releases()).toBe(1);
});

test('uses an existing exact room directly and never types in a partial-match room',async()=>{
  const f=fixture();
  const delivery=await f.hands.run('local',room,message,true,allowed);
  expect(delivery.state).toBe('sent');
  expect(delivery.needsRecipient).toBeUndefined();
  expect(f.operations).toEqual(['compose','send']);
});

test('an earlier search blocking the edited request preserves the local text editor without changing the query',async()=>{
  for(const send of [true,false]){
    const f=fixture({open:false,search:true,draft:undefined,duplicate:false,delivery:true,confirmed:false});
    let query:string|undefined;
    f.revise(rows=>{
      rows.find(row=>row.ref==='e3')!.value=query;
      rows.find(row=>row.ref==='e4')!.name='인에 팀';
    });
    f.control.setValue=async(_id,ref,requestId,value)=>{
      f.operations.push(ref+'='+value);
      query=value;
      return {success:true,receipt:{requestId,state:'confirmed'}};
    };
    const delivery=await f.hands.run('local','인에',message,send,allowed);
    expect(delivery.state).toBe('held');
    expect(delivery.needsRecipient).toBe(true);
    expect(delivery.notice).toContain('정확한 이름');
    expect(delivery.notice).toContain('검색어를 직접 지우거나');
    expect(query).toBe('인에');
    const next=await f.hands.run('local','가람','수정한 본문',send,allowed);
    expect(next.state).toBe('held');
    expect(next.needsRecipient).toBe(send?true:undefined);
    expect(next.notice).toContain('검색어를 직접 지우거나');
    expect(next.notice).not.toContain('인에');
    expect(next.notice).not.toContain('수정한 본문');
    if(send){
      expect(next.notice).toContain('「가람」 채팅방을 열고');
      expect(next.notice).toContain('카카오톡 전송');
    }
    expect(f.operations).toEqual(['e3=인에']);
    expect(query).toBe('인에');
    expect(f.releases()).toBe(2);
  }
});

test('another search never reopens an editor after cancellation, a search press or an uncertain send',async()=>{
  for(const reason of ['cancel','press','unknown']){
    const f=fixture({open:reason==='unknown',search:reason!=='press',draft:undefined,duplicate:false,delivery:false,confirmed:false});
    if(reason==='unknown')expect((await f.hands.run('local',room,message,true,allowed)).state).toBe('unknown');
    let active=true;
    f.revise(rows=>{
      const search=rows.find(row=>row.ref==='e3');
      if(search)search.value='user search';
      if(reason==='cancel')active=false;
    });
    const next=await f.hands.run('local','가람',message,true,()=>active);
    expect(next.state).toBe('held');
    expect(next.needsRecipient).toBeUndefined();
    expect(next.notice).not.toContain('user search');
    expect(f.operations).toEqual(reason==='press'?['search']:reason==='unknown'?['compose','send']:[]);
  }
});

test('a changed, ambiguous, unreadable or stopped search never invites a recipient correction',async()=>{
  for(const conflict of ['query','cleared','disabled','unnamed','dialog','opened','cancel']){
    const f=fixture({open:false,search:true,draft:undefined,duplicate:false,delivery:true,confirmed:false});
    let reads=0,active=true;
    f.revise(rows=>{
      const row=rows.find(row=>row.ref==='e4')!;
      row.name=room+' team';
      if(++reads!==3)return;
      if(conflict==='query'||conflict==='cleared')rows.find(r=>r.ref==='e3')!.value=conflict==='query'?'user query':undefined;
      if(conflict==='disabled'){row.name=room;row.disabled=true;}
      if(conflict==='unnamed')row.name=undefined;
      if(conflict==='dialog')row.dialog=true;
      if(conflict==='opened')rows.push({role:'window',name:room});
      if(conflict==='cancel')active=false;
    });
    const delivery=await f.hands.run('local',room,message,true,()=>active);
    expect(delivery.state).toBe('held');
    expect(delivery.needsRecipient).toBeUndefined();
    expect(f.operations).toEqual([]);
  }
});

test('a refused press on an exact room is not a missing recipient',async()=>{
  const f=fixture({open:false,search:true,draft:undefined,duplicate:false,delivery:true,confirmed:false});
  f.control.press=async(_id,ref,requestId)=>{
    f.operations.push(ref);
    return {success:true,receipt:{requestId,state:'refused'}};
  };
  const delivery=await f.hands.run('local',room,message,true,allowed);
  expect(delivery.state).toBe('held');
  expect(delivery.needsRecipient).toBeUndefined();
  expect(f.operations).toEqual(['e4']);
});

test('a search write without a matching readback is not a missing recipient',async()=>{
  const f=fixture({open:false,search:true,draft:undefined,duplicate:false,delivery:true,confirmed:false});
  f.revise(rows=>{rows.find(row=>row.ref==='e3')!.value=undefined;});
  f.control.setValue=async(_id,ref,requestId,value)=>{
    f.operations.push(ref+'='+value);
    return {success:true,receipt:{requestId,state:'dispatched-unverified'}};
  };
  const delivery=await f.hands.run('local',room,message,true,allowed);
  expect(delivery.state).toBe('held');
  expect(delivery.needsRecipient).toBeUndefined();
  expect(f.operations).toEqual(['e3='+room]);
});

test('a spoken preview, an existing draft, and duplicate results produce no send',async()=>{
  const preview=fixture();
  const ready=await preview.hands.run('local',room,message,false,allowed);
  expect(ready.state).toBe('ready');
  expect(ready.needsRecipient).toBeUndefined();
  expect(preview.operations).toEqual([]);
  const draft=fixture({open:true,search:false,draft:'사용자 작성 중',duplicate:false,delivery:true,confirmed:false});
  const busy=await draft.hands.run('local',room,message,true,allowed);
  expect(busy.notice).toContain('작성 중');
  expect(busy.needsRecipient).toBeUndefined();
  expect(draft.operations).toEqual([]);
  const multiple=fixture({open:false,search:true,draft:undefined,duplicate:true,delivery:true,confirmed:false});
  const ambiguous=await multiple.hands.run('local',room,message,true,allowed);
  expect(ambiguous.state).toBe('held');
  expect(ambiguous.needsRecipient).toBeUndefined();
  expect(multiple.operations).toEqual([]);
});

test('after a possible dispatch, uncertainty fences the same recipient and text',async()=>{
  const f=fixture({open:true,search:false,draft:undefined,duplicate:false,delivery:false,confirmed:false});
  for(let i=0;i<2;i++){
    const delivery=await f.hands.run('local',room,message,true,allowed);
    expect(delivery.state).toBe('unknown');
    expect(delivery.needsRecipient).toBeUndefined();
  }
  expect(f.operations).toEqual(['compose','send']);
  expect(f.releases()).toBe(1);
});

test('an unreadable editor, ambiguous room or duplicate disabled composer cannot trigger typing or a new search',async()=>{
  for(const conflict of ['legacy','missing','room','composer']){
    const f=fixture();
    f.revise(rows=>{
      const editor=rows.find(row=>row.ref==='e5')!;
      if(conflict==='legacy')editor.name='Enter a message';
      if(conflict==='missing')editor.name=undefined;
      if(conflict==='room')rows.push({role:'window',name:room});
      if(conflict==='composer')rows.push({...editor,ref:'e11',disabled:true});
    });
    expect((await f.hands.run('local',room,message,true,allowed)).state).toBe('held');
    expect(f.operations).toEqual([]);
  }
});

test('a changed search or a disabled duplicate row prevents navigation',async()=>{
  for(const conflict of ['query','ambiguous']){
    const f=fixture({open:false,search:true,draft:undefined,duplicate:false,delivery:true,confirmed:false});
    f.revise(rows=>{
      if(conflict==='query')rows.find(row=>row.ref==='e3')!.value='someone else';
      else rows.splice(4,0,{role:'row',name:room,ref:'e9',disabled:true});
    });
    expect((await f.hands.run('local',room,message,true,allowed)).state).toBe('held');
    expect(f.operations).toEqual([]);
  }
});

test('no Send on unlabeled or duplicate actions, changed drafts, cancellation, or a mismatched fill receipt',async()=>{
  for(const conflict of ['anonymous','duplicate','draft','cancel','unverified','receipt','room']){
    const f=fixture();
    let active=true;
    if(conflict==='unverified'||conflict==='receipt'){
      const write=f.control.setValue;
      f.control.setValue=async(...args)=>{
        await write(...args);
        return {success:true,receipt:{requestId:conflict==='receipt'?'wrong':args[2],state:conflict==='unverified'?'dispatched-unverified':'confirmed'}};
      };
    }
    f.revise(rows=>{
      const button=rows.find(row=>row.ref==='e10');
      if(!button)return;
      if(conflict==='anonymous')button.name=undefined;
      if(conflict==='duplicate')rows.push({...button,ref:'e11',disabled:true});
      if(conflict==='room')rows.find(row=>row.ref==='e6')!.name='other';
      if(conflict==='draft')rows.find(row=>row.ref==='e5')!.value='user draft';
      if(conflict==='cancel')active=false;
    });
    const delivery=await f.hands.run('local',room,message,true,()=>active);
    expect(delivery.state).toBe('held');
    expect(delivery.needsRecipient).toBeUndefined();
    expect(f.operations).toEqual(['compose']);
    expect(f.releases()).toBe(1);
  }
});

test('a temporarily changed draft aborts even when the next view would look right again',async()=>{
  const f=fixture();
  let changed=false;
  f.revise(rows=>{
    if(f.state.draft&&!changed){
      changed=true;
      rows.find(row=>row.ref==='e5')!.value='other';
    }
  });
  expect((await f.hands.run('local',room,message,true,allowed)).state).toBe('held');
  expect(f.operations).toEqual(['compose']);
});

test('a prior same-text bubble, an empty replacement editor or multiple new copies cannot confirm Send',async()=>{
  for(const conflict of ['prior','room','multiple']){
    const f=fixture();
    f.revise(rows=>{
      if(conflict==='prior'&&f.state.draft)rows.push({role:'text',value:message});
      if(conflict==='room'&&f.state.confirmed)rows.find(row=>row.ref==='e5')!.name=KAKAO_CONTROL_COMPOSER;
      if(conflict==='multiple'&&f.state.confirmed)rows.push({role:'text',value:message});
    });
    expect((await f.hands.run('local',room,message,true,allowed)).state).toBe('unknown');
    expect((await f.hands.run('local',room,message.normalize('NFD'),true,allowed)).state).toBe('unknown');
    expect(f.operations).toEqual(['compose','send']);
  }
});

test('lost Send and failed cleanup never prompt a second dispatch',async()=>{
  const f=fixture();
  const press=f.control.press;
  f.control.press=async(...args)=>{await press(...args);throw new Error('reply lost');};
  f.control.release=()=>{throw new Error('already closed');};
  for(let i=0;i<2;i++)expect((await f.hands.run('local',room,message,true,allowed)).state).toBe('unknown');
  expect(f.operations).toEqual(['compose','send']);
});
