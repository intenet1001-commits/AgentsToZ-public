import {expect,test} from 'bun:test';
import {classify,matrix,redact,rowOf,type Call} from '../scripts/hands-cross-agent-e2e';

// The e2e script scores each agent from its own tool calls. Shapes as Codex, Claude Code and the stdio client got them
// on 2026-12-20 (4777) and as 1.160.0 answers.
const CS='agentstoz_use_computer_session',H='agentstoz_use_hands',grant='c'.repeat(64);
const press=(label:string,result:Record<string,unknown>,isError=false):Call=>({tool:H,args:{operation:'press',bundleId:'com.apple.calculator',label,grant,epoch:1,requestId:'r_'+label},result,isError});
const calls:Call[]=[
  {tool:CS,args:{operation:'status'},result:{success:true,grants:[]},isError:false},
  press('Clear',{success:true,state:'verified',verified:true,delivered:true,pressed:'All Clear',notice:'핸즈 · 로컬 · 「All Clear」'}),
  press('4',{success:false,state:'dispatched-unverified',notice:'핸즈 · 입력은 전달됐습니다.'},true),
  press('2',{success:false,state:'ambiguous',notice:'핸즈 · 창과 버튼을 하나로 확인하지 못했습니다.'},true),
  {tool:CS,args:{operation:'observe',elements:true,bundleId:'com.apple.calculator'},result:{success:true,observation:{elements:[{role:'window',name:'Calculator'},{role:'text',value:'\u200e4\u200e2'}]}},isError:false},
  {tool:H,args:{operation:'menu',app:'TextEdit',path:'File>New',effect:'none'},result:{state:'done',message:'...'},isError:false},
  {tool:H,args:{operation:'look',app:'TextEdit'},result:{state:'done',message:'TextEdit · 제목 없음\n1 textarea [입력 위치]'},isError:false},
  {tool:H,args:{operation:'act',app:'TextEdit',element:1,action:'set_text',text:'agentstoz e2e',effect:'none'},result:{state:'done',message:'1 textarea = "agentstoz e2e"'},isError:false},
  {tool:H,args:{operation:'look',app:'TextEdit',find:'agentstoz e2e'},result:{state:'done',message:'1 textarea = "agentstoz e2e"'},isError:false},
  {tool:H,args:{operation:'key',app:'TextEdit',key:'w',command:true,effect:'none'},result:{state:'done',message:'...'},isError:false},
  {tool:H,args:{operation:'look',app:'TextEdit'},result:{state:'done',message:'3 button "Don\'t Save" [대화상자]\n4 button "Save" [대화상자, 기본 버튼]'},isError:false},
  {tool:H,args:{operation:'act',app:'TextEdit',element:3,action:'press',effect:'none'},result:{state:'done',message:'창이 닫혔습니다.'},isError:false},
  {tool:CS,args:{operation:'release',grant,epoch:1},result:{success:false,error:'release에는 다른 항목을 넣지 않습니다'},isError:true},
];

test('each step is scored from the agent\'s own calls, the last call of a step deciding',()=>{
  const row=rowOf(calls);
  expect(row['calc.clear']).toMatchObject({outcome:'verified',state:'verified'});
  expect(row['calc.4']).toMatchObject({outcome:'delivered'});
  expect(row['calc.2']).toMatchObject({outcome:'ambiguous',notice:'핸즈 · 창과 버튼을 하나로 확인하지 못했습니다.'});
  expect(row['calc.read']).toMatchObject({outcome:'read',value:'42'});
  expect(row['textedit.new'].outcome).toBe('verified');
  expect(row['textedit.type'].outcome).toBe('verified');
  expect(row['textedit.read']).toMatchObject({outcome:'read',value:'agentstoz e2e'});
  // The Don't Save press is found by the number the last look gave it, not by trusting the agent's words.
  expect(row['textedit.close'].outcome).toBe('verified');
  expect(row.release.outcome).toBe('error');
  expect(rowOf([])['calc.4'].outcome).toBe('skipped');
});
test('a refusal and a person\'s takeover read as refused; ask-person stays its own outcome',()=>{
  expect(classify(press('4',{success:false,state:'refused',reason:'protected-foreground',notice:'x'})).outcome).toBe('refused');
  expect(classify({tool:CS,args:{operation:'observe'},result:{success:false,owner:'person'},isError:true}).outcome).toBe('refused');
  expect(classify({tool:H,args:{operation:'act'},result:{state:'ask-person',message:'저장하지 않고 닫을까요?'},isError:false}).outcome).toBe('ask-person');
});
test('the matrix and the JSON never carry a grant',()=>{
  const text=matrix([{agent:'codex',exitCode:0,elapsedMs:1000,calls,steps:rowOf(calls),final:'E2E display=42 grant '+grant}]);
  expect(text).toContain('calc.clear');expect(text).toContain('read=42');expect(text).not.toContain(grant);
  expect(redact(JSON.stringify(calls))).not.toContain(grant);
});
