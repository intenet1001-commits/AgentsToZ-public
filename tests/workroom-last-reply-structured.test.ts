import {describe,expect,test} from 'bun:test';
import {chooseWorkroomLastAnswer,workroomStructuredReplyFailure,workroomStructuredReplyRearmed,workroomStructuredReplyReflow,type WorkroomLastReply,type WorkroomStructuredReplyState} from '../src/workroomLastReply';
import {WORKROOM_REPLY_ACTION,WORKROOM_REPLY_TEXT_BYTES,normalizeWorkroomStructuredReply,workroomReplyWireBytes,workroomStructuredReplyWire} from '../src/workroomLastReplyProtocol';
import {normalizeMobileWorkspaceRequest,normalizeMobileWorkspaceResult,workspaceScope} from '../src/mobileWorkspaceProtocol';
import {isBackgroundTerminalRequest,readOnlyTerminalProbe} from '../src/remoteControlRelayController';
import {reflowWorkroomReadable} from '../src/workroomReadableReflow';
import {parseWorkroomAnswerChoices} from '../src/workroomAnswerChoices';
import {AI_TERMINAL_REQUEST_INVALID_CODE,AI_TERMINAL_UNKNOWN_REQUEST_ERROR} from '../src/aiTerminalProtocol';

const at=Date.parse('2026-12-01T09:00:00.000Z');
const reply=(text:string,current=true,truncated=false):WorkroomStructuredReplyState=>({status:'found',reply:{text,truncated,completedAt:new Date(at).toISOString(),current}});
const cut=(text:string):WorkroomLastReply=>({status:'found',reflow:reflowWorkroomReadable(text.split('\n').map(t=>({text:t,wrapped:false}))),rowCount:text.split('\n').length});
const holds=(text:string)=>!!parseWorkroomAnswerChoices(text);
const choose=(structured:WorkroomStructuredReplyState,screen:WorkroomLastReply,question=false)=>chooseWorkroomLastAnswer({agent:'codex',structured,screen,screenQuestion:question,holdsQuestion:holds});

describe('「마지막 답만」 prefers the CLI\'s recorded answer (r9)',()=>{
 test('a current recorded answer wins over the screen cut, unchanged and with no note',()=>{
  const text='배포 스크립트를 고쳤습니다.\n\n```sh\nbun run verify\n```\n테스트는 모두 통과했습니다.';
  const view=choose(reply(text),cut('• 화면에서 잘린 다른 답'));
  if(view.source!=='structured')throw new Error(view.source);
  expect(view.reflow.text).toBe(text);
  expect(view.note).toBe('');
  expect(view.reflow.blocks.map(b=>b.kind)).toEqual(['prose','code','prose']);
  expect(view.reflow.blocks[1]!.text).toBe('```sh\nbun run verify\n```');
 });
 test('a long answer the Mac cut says so',()=>{
  const view=choose(reply('앞부분',true,true),cut('• x'));
  expect(view.source).toBe('structured');
  expect(view.note).toContain('앞부분만');
 });
 test('an answer to an earlier request is never shown as the latest: the screen cut, with the reason',()=>{
  const view=choose(reply('이전 답',false),cut('• 지금 화면의 답'));
  if(view.source!=='screen')throw new Error(view.source);
  expect(view.reflow.text).toContain('지금 화면의 답');
  expect(view.reflow.text).not.toContain('이전 답');
  expect(view.note).toBe('이번 요청의 답은 아직 AI 기록에 없습니다. 화면에서 잘라 보여줍니다.');
 });
 test('every fallback to the screen cut states why; while the Mac is still asked the box does not flash a reason',()=>{
  expect(choose({status:'none'},cut('• a')).note).toBe('AI 기록에서 답을 찾지 못했습니다. 화면에서 잘라 보여줍니다.');
  expect(choose({status:'unavailable',reason:'old-mac'},cut('• a')).note).toContain('이 Mac은 AI 기록의 답을 보내지 않습니다');
  expect(choose({status:'unavailable',reason:'error'},cut('• a')).note).toBe('AI 기록의 답을 받지 못했습니다. 화면에서 잘라 보여줍니다.');
  const asking=choose({status:'asking'},cut('• a'));
  expect(asking.source).toBe('screen');expect(asking.note).toBe('');
 });
 test('the whole screen only with a stated reason, the record and the screen side both named',()=>{
  const cases:[WorkroomStructuredReplyState,WorkroomLastReply,string][]=[
   [{status:'none'},{status:'none',reason:'not-found'},'AI 기록에서 답을 찾지 못했습니다. 화면에서 마지막 답의 시작을 찾지 못해 전체를 보여줍니다.'],
   [reply('이전 답',false),{status:'none',reason:'waiting'},'이번 요청의 답은 아직 AI 기록에 없습니다. 마지막 요청의 답이 아직 화면에 없어 전체를 보여줍니다.'],
   [{status:'asking'},{status:'none',reason:'not-found'},'화면에서 마지막 답의 시작을 찾지 못해 전체를 보여줍니다.'],
  ];
  for(const [structured,screen,note] of cases){const view=choose(structured,screen);expect(view.source).toBe('whole');expect(view.note).toBe(note);}
  expect(chooseWorkroomLastAnswer({agent:'hermes',structured:reply('x'),screen:{status:'unsupported'},screenQuestion:false,holdsQuestion:holds}))
   .toEqual({source:'whole',note:'이 AI 화면에서는 마지막 답을 가려낼 수 없어 전체를 보여줍니다.'});
 });
 test('a question open on the screen is never hidden behind a recorded answer that leaves it out',()=>{
  const question='• 이 명령을 실행할까요?\n› 1. 예\n  2. 아니요';
  expect(holds(question)).toBe(true);
  const view=choose(reply('이전 턴의 답'),cut(question),true);
  if(view.source!=='screen')throw new Error(view.source);
  expect(view.reflow.text).toContain('1. 예');
  expect(view.note).toBe('AI가 화면에서 묻고 있습니다. 화면에서 잘라 보여줍니다.');
  const whole=choose(reply('이전 턴의 답'),cut('• 답만 있는 블록'),true);
  expect(whole.source).toBe('whole');expect(whole.note).toContain('질문이 마지막 답 밖에 있어 전체를 보여줍니다.');
 });
 test('a held recorded answer is not shown as the latest once the screen cut changes, until the next answer arrives',()=>{
  const held=reply('턴 N의 답');
  expect(choose(held,cut('• 턴 N의 답')).source).toBe('structured');
  // A new request went in: the cut moves, the effect re-arms before asking again.
  const rearmed=workroomStructuredReplyRearmed(held);
  expect(rearmed).toEqual({status:'asking'});
  const streaming=choose(rearmed,cut('• 턴 N+1의 답이 오는 중'));
  if(streaming.source!=='screen')throw new Error(streaming.source);
  expect(streaming.reflow.text).not.toContain('턴 N의 답');
  // Every other state is kept: an older Mac stays refused, an error or `none` keeps its reason until the next answer.
  for(const s of [{status:'asking'},{status:'none'},{status:'unavailable',reason:'old-mac'},{status:'unavailable',reason:'error'}] as WorkroomStructuredReplyState[])
   expect(workroomStructuredReplyRearmed(s)).toBe(s);
 });
 test('every older-host refusal form is recognised as an older Mac; a network failure is not',()=>{
  for(const message of ['모바일 작업 요청 형식이 올바르지 않습니다.','지원하지 않는 모바일 작업입니다.','원격 터미널 요청이 올바르지 않습니다.','터미널 요청 형식이 올바르지 않습니다.',AI_TERMINAL_UNKNOWN_REQUEST_ERROR])
   expect(workroomStructuredReplyFailure(new Error(message))).toBe('old-mac');
  expect(workroomStructuredReplyFailure(Object.assign(new Error('x'),{code:AI_TERMINAL_REQUEST_INVALID_CODE}))).toBe('old-mac');
  expect(workroomStructuredReplyFailure(new Error('Failed to fetch'))).toBe('error');
  expect(workroomStructuredReplyFailure(new Error('마지막 답 응답 형식 오류'))).toBe('error');
  expect(workroomStructuredReplyFailure(null)).toBe('error');
 });
 test('the reflow keeps an unclosed fence as code and drops nothing',()=>{
  const r=workroomStructuredReplyReflow('설명\n```\ncode');
  expect(r.text).toBe('설명\n```\ncode');
  expect(r.blocks).toEqual([{kind:'prose',text:'설명'},{kind:'code',text:'```\ncode'}]);
 });
});

describe('workroom.reply on the wire (r9)',()=>{
 test('the Mac cuts a long answer to the budget on a character boundary and marks it',()=>{
  const wire=workroomStructuredReplyWire({text:'가'.repeat(5000),completedAt:at,current:true})!;
  expect(wire.truncated).toBe(true);
  expect(new TextEncoder().encode(wire.text).length).toBeLessThanOrEqual(WORKROOM_REPLY_TEXT_BYTES);
  expect(wire.text).toBe('가'.repeat(2000));
  expect(wire.completedAt).toBe('2026-12-01T09:00:00.000Z');
  expect(workroomStructuredReplyWire(null)).toBeNull();
  expect(workroomStructuredReplyWire({text:'  ',completedAt:at,current:true})).toBeNull();
  expect(normalizeWorkroomStructuredReply(wire)).toEqual(wire);
 });
 test('an escape-heavy answer is cut by its JSON size, so the whole result still fits the 8,500-byte envelope',()=>{
  const json='```json\n'+'{"a":"b","c":"d"}\n'.repeat(400)+'```';
  const wire=workroomStructuredReplyWire({text:json,completedAt:at,current:true})!;
  expect(wire.truncated).toBe(true);
  expect(workroomReplyWireBytes(wire.text)).toBeLessThanOrEqual(WORKROOM_REPLY_TEXT_BYTES);
  const result={kind:'workspace',action:WORKROOM_REPLY_ACTION,reply:wire};
  expect(new TextEncoder().encode(JSON.stringify(result)).length).toBeLessThanOrEqual(8500);
  expect(normalizeMobileWorkspaceResult(result).reply).toEqual(wire);
  // Control characters (6 bytes each as \u00XX) and backslashes too.
  const control=workroomStructuredReplyWire({text:'x\u0001\\'.repeat(3000),completedAt:at,current:false})!;
  expect(normalizeMobileWorkspaceResult({kind:'workspace',action:WORKROOM_REPLY_ACTION,reply:control}).reply).toEqual(control);
  // The phone applies the same measure: raw bytes under the budget but escapes over it are refused.
  const over='"'.repeat(WORKROOM_REPLY_TEXT_BYTES/2+1);
  expect(new TextEncoder().encode(over).length).toBeLessThan(WORKROOM_REPLY_TEXT_BYTES);
  expect(()=>normalizeWorkroomStructuredReply({text:over,truncated:false,completedAt:'2026-12-01T09:00:00.000Z',current:true})).toThrow('마지막 답 응답 형식 오류');
 });
 test('the phone accepts exactly the four keys or null',()=>{
  const ok={text:'답',truncated:false,completedAt:'2026-12-01T09:00:00.000Z',current:true};
  expect(normalizeWorkroomStructuredReply(null)).toBeNull();
  for(const bad of [{...ok,extra:1},{...ok,text:''},{...ok,current:'yes'},{...ok,completedAt:'later'},{...ok,text:'x'.repeat(WORKROOM_REPLY_TEXT_BYTES+1)},[],'답'])
   expect(()=>normalizeWorkroomStructuredReply(bad)).toThrow('마지막 답 응답 형식 오류');
 });
 test('request: a session id and nothing else; the project grant is the whole check; a background, read-only probe',()=>{
  const request={operation:'workspace',requestId:'req_12345678',targetId:'project_1234',workspace:{action:WORKROOM_REPLY_ACTION,sessionId:'session_1234'}};
  const typed=normalizeMobileWorkspaceRequest(structuredClone(request));
  expect(typed.workspace).toEqual({action:WORKROOM_REPLY_ACTION,sessionId:'session_1234'});
  expect(()=>normalizeMobileWorkspaceRequest({...request,workspace:{action:WORKROOM_REPLY_ACTION}})).toThrow();
  expect(()=>normalizeMobileWorkspaceRequest({...request,workspace:{action:WORKROOM_REPLY_ACTION,sessionId:'session_1234',set:true}})).toThrow();
  expect(workspaceScope(WORKROOM_REPLY_ACTION)).toBeNull();
  expect(isBackgroundTerminalRequest(typed)).toBe(true);
  expect(readOnlyTerminalProbe(typed)).toBe(true);
 });
 test('result: `reply` only with this action, and this action only with `reply`',()=>{
  const reply={text:'답',truncated:false,completedAt:'2026-12-01T09:00:00.000Z',current:true};
  expect(normalizeMobileWorkspaceResult({kind:'workspace',action:WORKROOM_REPLY_ACTION,reply}).reply).toEqual(reply);
  expect(normalizeMobileWorkspaceResult({kind:'workspace',action:WORKROOM_REPLY_ACTION,reply:null}).reply).toBeNull();
  expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:WORKROOM_REPLY_ACTION})).toThrow('마지막 답 응답 형식 오류');
  expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:WORKROOM_REPLY_ACTION,reply,workroom:{}})).toThrow();
  expect(()=>normalizeMobileWorkspaceResult({kind:'workspace',action:'memory.status',reply})).toThrow('마지막 답 응답 형식 오류');
 });
});
