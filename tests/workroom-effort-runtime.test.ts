import {expect,test} from 'bun:test';
import {CLAUDE_EFFORT_DECLINE_HOLD_MS,changeWorkroomEffort,claudeEffortPickerOpen,claudeSessionOnlyHint,effortComposerEmpty,WorkroomEffortPickerOpenError,type EffortFrame,type EffortRuntimeControl} from '../src/workroomEffortRuntime';
const levels=['low','medium','high'];
function fixture(agent:'codex'|'claude'|'hermes',initial='medium',supported=levels){
 let level=initial,picker=false,selected=supported.indexOf(initial),active=true,idle=true,draft='';
 const writes:string[]=[];
 const frame=():EffortFrame=>picker?{rows:['   Effort','','         Faster                             Smarter','         ──────────────────────────────▲───────────','         '+supported.join('     '),'','   ←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel'],cursorRow:6,cursorCol:0,alternate:false}:{rows:[agent==='codex'?`model: gpt-6.1-sol ${level}`:agent==='claude'?`◐ ${level} · /effort`:`✓ Reasoning effort set to '${level}' (session only — add --global to persist)`,'› '+draft],cursorRow:1,cursorCol:2+draft.length,alternate:false};
 const control:EffortRuntimeControl={agent,level:'high',current:initial,read:async()=>frame(),write:data=>{writes.push(data);if(agent==='codex')level=supported[supported.indexOf(level)+(data==='\x1b.'?1:-1)]!;else if(agent==='claude'){if(data==='/effort\r')picker=true;else if(data==='s'){level=supported[selected]!;picker=false;}else selected+=data==='\x1b[C'?1:-1;}else if(data==='\r'){level=/reasoning (\w+)/.exec(draft)![1]!;draft='';}else draft=data;},active:()=>active,idle:()=>idle,claudeSessionPicker:true,codexDefaultKeys:true,sleep:async()=>{}};
 return {control,writes,frame,revoke:()=>{active=false;},busy:()=>{idle=false;},ready:()=>{idle=true;}};
}
test('Codex changes only this session through one verified shortcut per level in both directions',async()=>{
 const f=fixture('codex','low');expect(await changeWorkroomEffort(f.control)).toBe('applied');expect(f.writes).toEqual(['\x1b.','\x1b.']);
 f.control.level='low';f.control.current='high';expect(await changeWorkroomEffort(f.control)).toBe('applied');expect(f.writes.slice(2)).toEqual(['\x1b,','\x1b,']);
 expect(f.writes.some(x=>x.includes('/model')||x.includes('\r'))).toBe(false);
});
test('Codex native shortcut can prepare the next request without interrupting a running response',async()=>{const f=fixture('codex');f.busy();expect(await changeWorkroomEffort(f.control)).toBe('applied');expect(f.writes).toEqual(['\x1b.']);});
test('Claude changes through the session-only slider, never the persistent argument or Enter form (no live Claude)',async()=>{
 const f=fixture('claude','low');expect(await changeWorkroomEffort(f.control)).toBe('applied');expect(f.writes).toEqual(['/effort\r','\x1b[C','\x1b[C','s']);
 expect(f.writes).not.toContain('/effort high\r');expect(f.writes.at(-1)).not.toBe('\r');
});
test('Hermes observes its command draft before a separate Enter, without --global (no model is called)',async()=>{const f=fixture('hermes');expect(await changeWorkroomEffort(f.control)).toBe('applied');expect(f.writes).toEqual(['/reasoning high','\r']);});
test('classic Hermes waits for the drawn command to settle before Enter',async()=>{
 const f=fixture('hermes');
 const write=f.control.write;
 let settled=false;
 f.control.sleep=async ms=>{if(ms>=50&&f.writes.length===1)settled=true;};
 f.control.write=async data=>{
  if(data==='\r')expect(settled).toBe(true);
  await write(data);
 };
 expect(await changeWorkroomEffort(f.control)).toBe('applied');
 expect(f.writes).toEqual(['/reasoning high','\r']);
});
test('an already applied level does not write anything',async()=>{const f=fixture('codex','high');expect(await changeWorkroomEffort(f.control)).toBe('applied');expect(f.writes).toEqual([]);});
test('unsupported session-only Claude or remapped Codex keys never receives a speculative command',async()=>{
 for(const agent of ['claude','codex'] as const){const f=fixture(agent);f.control.claudeSessionPicker=false;f.control.codexDefaultKeys=false;expect(await changeWorkroomEffort(f.control)).toBe('unsupported');expect(f.writes).toEqual([]);}
});
test('a permission dialog is never answered by effort adjustment',async()=>{const f=fixture('claude');f.control.read=async()=>({rows:['Do you trust this folder?','› 1. Yes','  2. No'],cursorRow:1,cursorCol:0,alternate:false});await expect(changeWorkroomEffort(f.control)).rejects.toThrow('승인');expect(f.writes).toEqual([]);});
test('a partially typed native draft is preserved without clearing or submitting it',async()=>{const f=fixture('codex');f.control.timeoutMs=0;f.control.read=async()=>({rows:['model: gpt-6.1-sol medium','› my draft'],cursorRow:1,cursorCol:10,alternate:false});await expect(changeWorkroomEffort(f.control)).rejects.toThrow('입력칸');expect(f.writes).toEqual([]);});
test('Claude and Hermes wait for the existing response instead of interrupting it',async()=>{
 for(const agent of ['claude','hermes'] as const){const f=fixture(agent);f.busy();let firstWait=true;f.control.sleep=async()=>{if(firstWait){expect(f.writes).toEqual([]);f.ready();firstWait=false;}};expect(await changeWorkroomEffort(f.control)).toBe('applied');}
});
test('a busy session times out with the original user request untouched',async()=>{const f=fixture('hermes');f.busy();f.control.timeoutMs=0;await expect(changeWorkroomEffort(f.control)).rejects.toThrow('진행 중');expect(f.writes).toEqual([]);});
test('revocation before the native command writes nothing',async()=>{const f=fixture('codex');f.revoke();await expect(changeWorkroomEffort(f.control)).rejects.toThrow('변경');expect(f.writes).toEqual([]);});
test('an unconfirmed native change is not retried or reported as applied',async()=>{const f=fixture('codex');f.control.write=data=>{f.writes.push(data);};await expect(changeWorkroomEffort(f.control)).rejects.toThrow('확인하지 못');expect(f.writes).toEqual(['\x1b.']);});
test('the native composer proof requires the cursor at the empty prompt',()=>{const f=fixture('codex');expect(effortComposerEmpty(f.frame())).toBe(true);expect(effortComposerEmpty({...f.frame(),cursorCol:7})).toBe(false);expect(effortComposerEmpty(null)).toBe(false);});

test('Home on a partially typed draft is not mistaken for an empty composer',()=>{const f=fixture('codex');expect(effortComposerEmpty({...f.frame(),rows:['model: gpt-6.1-sol medium','› preserve my draft'],cursorCol:2})).toBe(false);});

test('a noninteractive Hermes wrapper is unsupported without waiting or writing a command', async () => {
 const f=fixture('hermes');f.control.read=async()=>({rows:['READY:hermes'],cursorRow:1,cursorCol:0,alternate:false});
 expect(await changeWorkroomEffort(f.control)).toBe('unsupported');expect(f.writes).toEqual([]);
});

/** Native Hermes 0.22 TUI: synthetic placeholder cursor, separate Enter, short mutation acknowledgement. */
function nativeHermes() {
 let level='medium',draft='',placeholder=true,ack=false;
 const writes:string[]=[];
 const frame=():EffortFrame=>({rows:[ack?` ·  reasoning: ${level}`:' Hermes Agent',
  ' ─ ready │ gpt 6 sol high │ 30.7k tok', ' ────────────────────────────────────────',
  ' ❯ '+(placeholder?'Try "fix the lint errors"':draft), ' ────────────────────────────────────────',
  ' ⚚ [OMH] v2.0.4 │ ready'],cursorRow:placeholder?5:3,cursorCol:placeholder?0:3+draft.length,alternate:true});
 const control:EffortRuntimeControl={agent:'hermes',level:'low',current:'medium',read:async()=>frame(),
  write:data=>{writes.push(data);if(data==='\r'){level=draft.replace('/reasoning ','');draft='';ack=true;}
   else {draft=data.replace(/\r/g,'');placeholder=false;}},
  active:()=>true,idle:()=>true,claudeSessionPicker:false,codexDefaultKeys:false,sleep:async()=>{}};
 return {control,writes,frame,setDraft:(text:string)=>{draft=text;placeholder=false;}};
}
test('native Hermes placeholder starts automatic control and low/high changes each receive a real acknowledgement',async()=>{
 const f=nativeHermes();expect(effortComposerEmpty(f.frame(),'hermes')).toBe(true);
 expect(await changeWorkroomEffort(f.control)).toBe('applied');
 f.control.level='high';expect(await changeWorkroomEffort(f.control)).toBe('applied');
 expect(f.writes).toEqual(['/reasoning low','\r','/reasoning high','\r']);
});
test('native Hermes ready chrome proves idle even when its clock prevents raw-output quiet',async()=>{
 const f=nativeHermes();f.control.idle=()=>false;
 expect(await changeWorkroomEffort(f.control)).toBe('applied');expect(f.writes).toEqual(['/reasoning low','\r']);
});
test('busy Hermes chrome cannot use the ready exception to submit a command',async()=>{
 const f=nativeHermes();f.control.idle=()=>false;f.control.timeoutMs=0;f.setDraft('');
 const read=f.control.read;f.control.read=async()=>{const s=(await read())!;s.rows[1]=' ─ thinking… │ gpt 6 sol';return s;};
 await expect(changeWorkroomEffort(f.control)).rejects.toThrow('진행 중');expect(f.writes).toEqual([]);
});
test('native Hermes busy status overrides a stale generic idle observation',async()=>{
 const f=nativeHermes();f.control.timeoutMs=0;f.setDraft('');
 const read=f.control.read;f.control.read=async()=>{const s=(await read())!;s.rows[1]=' ─ thinking… │ gpt 6 sol';return s;};
 await expect(changeWorkroomEffort(f.control)).rejects.toThrow('진행 중');expect(f.writes).toEqual([]);
});
test('Hermes becoming busy after its draft was observed never receives Enter',async()=>{
 const f=nativeHermes();f.control.idle=()=>false;const read=f.control.read;let reads=0;
 f.control.read=async()=>{const s=(await read())!;if(f.writes.length&&++reads===2)s.rows[1]=' ─ thinking… │ gpt 6 sol';return s;};
 await expect(changeWorkroomEffort(f.control)).rejects.toThrow('입력칸이 변경');expect(f.writes).toEqual(['/reasoning low']);
});
test('a user-typed Hermes hint with the hardware cursor in it is still a draft',async()=>{
 const f=nativeHermes();f.setDraft('Try "fix the lint errors"');f.control.timeoutMs=0;
 expect(effortComposerEmpty(f.frame(),'hermes')).toBe(false);
 await expect(changeWorkroomEffort(f.control)).rejects.toThrow('입력칸');expect(f.writes).toEqual([]);
});
test('native Hermes drafts remain protected after its welcome banner has scrolled away',async()=>{
 const f=nativeHermes();f.setDraft('preserve my draft');f.control.timeoutMs=0;
 const read=f.control.read;f.control.read=async()=>{const s=(await read())!;s.rows[0]='a previous response';return s;};
 await expect(changeWorkroomEffort(f.control)).rejects.toThrow('입력칸');expect(f.writes).toEqual([]);
});
test('a changed Hermes draft between observation and Enter is never submitted',async()=>{
 const f=nativeHermes();let reads=0;const read=f.control.read;
 f.control.read=async()=>{if(f.writes.length&&++reads===2)f.setDraft('/reasoning low plus my draft');return read();};
 await expect(changeWorkroomEffort(f.control)).rejects.toThrow('입력칸이 변경');
 expect(f.writes).toEqual(['/reasoning low']);
});
test('Hermes approval replacing the command draft never receives Enter',async()=>{
 const f=nativeHermes(),read=f.control.read;
 f.control.read=async()=>f.writes.length?{rows:['Do you trust this folder?','› 1. Yes','  2. No'],cursorRow:1,cursorCol:0,alternate:true}:read();
 await expect(changeWorkroomEffort(f.control)).rejects.toThrow('확인하지 못');expect(f.writes).toEqual(['/reasoning low']);
});
test('revoking Hermes after typing its own command never sends Enter',async()=>{
 const f=nativeHermes();f.control.active=()=>!f.writes.length;
 await expect(changeWorkroomEffort(f.control)).rejects.toThrow('변경');expect(f.writes).toEqual(['/reasoning low']);
});
test('an unrecognized Hermes mutation response is not treated as an applied effort',async()=>{
 const f=nativeHermes(),write=f.control.write;
 f.control.write=async data=>{await write(data);if(data==='\r')f.control.read=async()=>({rows:['unsupported effort','❯ '],cursorRow:1,cursorCol:2,alternate:true});};
 await expect(changeWorkroomEffort(f.control)).rejects.toThrow('확인하지 못');expect(f.writes).toEqual(['/reasoning low','\r']);
});

test('Auto can lower Codex ultra and Claude max using only session controls',async()=>{
 const codex=fixture('codex','ultra',['low','medium','high','xhigh','max','ultra']);codex.control.level='low';
 expect(await changeWorkroomEffort(codex.control)).toBe('applied');expect(codex.writes).toEqual(Array(5).fill('\x1b,'));
 const claude=fixture('claude','max',['low','medium','high','max']);claude.control.level='high';
 expect(await changeWorkroomEffort(claude.control)).toBe('applied');expect(claude.writes).toEqual(['/effort\r','\x1b[D','s']);
});

/**
 * Journey ⑥ (2026-12-06, installed 3921, session 91933b87): Claude 2.1.337 in a 79×10 Workroom on the normal buffer. Its
 * /effort dialog is taller than the screen, so the rule, the 「Effort」 title and the gap above 「Faster … Smarter」 went into
 * scrollback; the track, the levels and the session-only footer stayed. These rows are the MCP screen reads (23:48:28,
 * 23:48:38, 23:48:43). The app found no 「Effort」 row, typed only `/effort⏎`, gave up and left the slider open.
 */
const J6_RULE='─'.repeat(79);
const j6Idle:EffortFrame={rows:['  Claude to trim agent descriptions in .claude/agents/','⚠ Your login expires in 3 days · run /login to renew','',J6_RULE,
 '❯ Try "how do I log an error?"',J6_RULE,'  m2-fixture/m2-base → git merge m2-base (into main)','  ⏸ manual mode on','',''],cursorRow:4,cursorCol:2,alternate:false,dimmedCursorTail:true};
const j6Picker:EffortFrame={rows:['','         Faster                             Smarter',
 '         ────────────────────▲─────────────────────      Ultracode  off',
 '         low     medium     high     xhigh      max      Tab to toggle','',
 '                ~1.5x the estimated cost of medium (the default)','','',
 '  ←/→ to adjust · s to use this session only · Enter to save · Esc to cancel',''],cursorRow:9,cursorCol:0,alternate:false};
const j6Cancelled:EffortFrame={rows:['','❯ /effort'+' '.repeat(70),'  ⎿  Cancelled','',J6_RULE,'❯ ',J6_RULE,
 '  m2-fixture/m2-base → git merge m2-base (into main)','  ⏸ manual mode on',''],cursorRow:5,cursorCol:2,alternate:false};
const j6Applied=(level:string):EffortFrame=>({rows:['','❯ /effort','  ⎿  Set effort level to '+level+' (this session only)','',J6_RULE,'❯ ',J6_RULE,
 '  m2-fixture/m2-base → git merge m2-base (into main)','  ⏸ manual mode on',''],cursorRow:5,cursorCol:2,alternate:false});
/** The same dialog on a model at its default (2.1.333's 「The default effort for this model」 row): even 「Faster … Smarter」 is above the screen. */
const unreadablePicker:EffortFrame={rows:['         ────────────────────▲─────────────────────      Ultracode  off',
 '         low     medium     high     xhigh      max      Tab to toggle','','                                  The default effort for this model','',
 '                ~1.5x the estimated cost of medium (the default)','','',
 '  ←/→ to adjust · s to use this session only · Enter to save · Esc to cancel',''],cursorRow:9,cursorCol:0,alternate:false};
/** 2.1.337 after `s` while the prompt cache may be warm (binary: aPe kind "effort"); its Esc is 「No, go back」 to the slider. */
const effortConfirm:EffortFrame={rows:['  Change effort level?','  Your next response will be slower and use more tokens','',
 '  This conversation is cached for the current effort level. Switching to','  medium means the full history gets re-read.','',
 '  ❯ 1. Yes, switch to medium','    2. No, go back','','  Enter to confirm · Esc to cancel'],cursorRow:6,cursorCol:2,alternate:false};
function j6(options:{picker?:EffortFrame;afterS?:'applied'|'stays'|'confirm';escCloses?:EffortFrame|null;idle?:EffortFrame}={}){
 let view:'idle'|'picker'|'confirm'|'closed'|'applied'='idle';
 const closes=options.escCloses===undefined?j6Cancelled:options.escCloses;
 const log:string[]=[],writes:string[]=[],refusals:unknown[]=[];
 const frame=():EffortFrame=>view==='idle'?options.idle??j6Idle:view==='picker'?options.picker??j6Picker:view==='confirm'?effortConfirm:view==='applied'?j6Applied('medium'):closes!;
 const control:EffortRuntimeControl={agent:'claude',level:'medium',current:'high',cols:79,claudeSessionPicker:true,codexDefaultKeys:false,
  read:async()=>{log.push('read');return frame();},
  write:data=>{writes.push(data);log.push(data);
   if(data==='/effort\r')view='picker';
   else if(data==='s'&&view==='picker'){const next=options.afterS??'applied';if(next!=='stays')view=next;}
   else if(data==='\x1b'){if(view==='confirm')view='picker';else if(view==='picker'&&closes)view='closed';}},
  active:()=>true,idle:()=>true,refused:r=>{refusals.push(r);},sleep:async()=>{}};
 return {control,writes,log,refusals,frame};
}
test('Claude 2.1.337 at 79×10: the slider whose Effort title scrolled off is driven ← then s, never Enter',async()=>{
 const f=j6();
 expect(claudeSessionOnlyHint(j6Picker.rows)).toBe(true);
 expect(await changeWorkroomEffort(f.control)).toBe('applied');
 expect(f.writes).toEqual(['/effort\r','\x1b[D','s']);
});
test('a picker the runtime cannot read is closed with Esc, proven by ⎿ Cancelled without a level row',async()=>{
 const f=j6({picker:unreadablePicker});
 expect(await changeWorkroomEffort(f.control)).toBe('unchanged');
 expect(f.writes).toEqual(['/effort\r','\x1b']);
 // At this size the slider cannot be driven: the next request types no effort key here.
 expect(f.refusals).toEqual([{rows:10,cols:79}]);
});
test('a picker that never closes: at most 3 Esc, each after a fresh read, then the picker-open error',async()=>{
 const f=j6({afterS:'stays',escCloses:null});
 await expect(changeWorkroomEffort(f.control)).rejects.toBeInstanceOf(WorkroomEffortPickerOpenError);
 expect(f.writes).toEqual(['/effort\r','\x1b[D','s','\x1b','\x1b','\x1b']);
 // Every Esc follows a read of the screen; nothing but Esc is typed once the back-out begins.
 const backOut=f.log.slice(f.log.indexOf('s')+1);
 for(const [i,entry] of backOut.entries())if(entry==='\x1b')expect(backOut[i-1]).toBe('read');
 expect(backOut.filter(entry=>entry!=='read')).toEqual(['\x1b','\x1b','\x1b']);
});
test('no Esc on a proven empty composer: one Esc closes the picker, no Cancelled receipt shows, the original error stays',async()=>{
 const plain:EffortFrame={...j6Cancelled,rows:j6Cancelled.rows.map(row=>/effort|Cancelled/.test(row)?'':row)};
 const f=j6({picker:unreadablePicker,escCloses:plain});
 await expect(changeWorkroomEffort(f.control)).rejects.toThrow('안내가 화면에 보이지 않습니다');
 expect(f.writes).toEqual(['/effort\r','\x1b']);
 expect(f.refusals).toEqual([]);
});
test('2.1.337 「Change effort level?」 after s is declined: Esc back to the slider, Esc to cancel, never Enter',async()=>{
 const f=j6({afterS:'confirm'});
 expect(claudeEffortPickerOpen(effortConfirm)).toBe(true);
 expect(await changeWorkroomEffort(f.control)).toBe('unchanged');
 expect(f.writes).toEqual(['/effort\r','\x1b[D','s','\x1b','\x1b']);
 expect(f.writes).not.toContain('\r');
});
/**
 * Declining 「Change effort level?」 repeated on every request of a warm conversation: `/effort⏎`, the arrows, `s`, two Esc
 * and another 「❯ /effort ⎿ Cancelled」 in the transcript each time, while the level never moved (desk-fix review,
 * 2026-12-07). A proven decline is now remembered for the model on screen (host only, `effortRefusal`): the same model
 * types nothing, another model tries again. A size the slider was clipped at is kept beside it.
 */
const j6Model=(model:string):EffortFrame=>({...j6Idle,rows:['▝▜██████▀  '+model+' with high effort · Claude Ultra',...j6Idle.rows.slice(1)]});
test('a declined 「Change effort level?」 is remembered for that model: the next change types nothing, another model tries again',async()=>{
 const first=j6({afterS:'confirm',idle:j6Model('Opus 5.5')});
 first.control.refusal={rows:8,cols:60};
 expect(await changeWorkroomEffort(first.control)).toBe('unchanged');
 expect(first.writes).toEqual(['/effort\r','\x1b[D','s','\x1b','\x1b']);
 expect(first.refusals).toEqual([{rows:8,cols:60,declined:{model:'Opus 5.5',at:expect.any(Number)}}]);
 const refusal=first.refusals[0] as EffortRuntimeControl['refusal'];
 // The same model: Claude would ask again, and it would be declined again. Nothing is typed.
 const again=j6({afterS:'confirm',idle:j6Model('Opus 5.5')});
 again.control.refusal=refusal;
 expect(await changeWorkroomEffort(again.control)).toBe('unsupported');
 expect(again.writes).toEqual([]);
 // Another model has no cache to re-read yet: the change is tried there.
 const other=j6({idle:j6Model('Sonnet 5.5')});
 other.control.refusal=refusal;
 expect(await changeWorkroomEffort(other.control)).toBe('applied');
 expect(other.writes).toEqual(['/effort\r','\x1b[D','s']);
 // With no model on screen the decline is kept as such, and only a screen without one matches it.
 const unnamed=j6({afterS:'confirm'});
 expect(await changeWorkroomEffort(unnamed.control)).toBe('unchanged');
 expect(unnamed.refusals).toEqual([{declined:{model:null,at:expect.any(Number)}}]);
 const unnamedAgain=j6({afterS:'confirm'});
 unnamedAgain.control.refusal=unnamed.refusals[0] as EffortRuntimeControl['refusal'];
 expect(await changeWorkroomEffort(unnamedAgain.control)).toBe('unsupported');
 expect(unnamedAgain.writes).toEqual([]);
});
/**
 * A decline turned automatic effort off for that model for the rest of the session (desk-fix review 2, 2026-12-07). 2.1.337 asks
 * only while its prompt cache may be warm (`promptCacheMayBeWarm`: the last response within the cache's life, 5 min or 1 h), so a
 * decline holds while requests keep the conversation warm and lapses after the shortest cache life with no request.
 */
test('a declined 「Change effort level?」 holds while requests keep the conversation warm and lapses once it has been quiet',async()=>{
 const real=Date.now;let skew=0;
 Date.now=()=>real()+skew;
 try{
  const start=Date.now();
  const first=j6({afterS:'confirm',idle:j6Model('Opus 5.5')});
  expect(await changeWorkroomEffort(first.control)).toBe('unchanged');
  const declined=(first.refusals[0] as {declined:{model:string|null;at:number}}).declined;
  expect(declined.model).toBe('Opus 5.5');
  expect(declined.at).toBeGreaterThanOrEqual(start);
  expect(declined.at).toBeLessThanOrEqual(Date.now());
  // A request a moment short of the hold later: nothing is typed, and the hold starts again from it (it warms the cache again).
  skew+=CLAUDE_EFFORT_DECLINE_HOLD_MS-1_000;
  const warm=j6({afterS:'confirm',idle:j6Model('Opus 5.5')});
  warm.control.refusal=first.refusals[0] as EffortRuntimeControl['refusal'];
  const asked=Date.now();
  expect(await changeWorkroomEffort(warm.control)).toBe('unsupported');
  expect(warm.writes).toEqual([]);
  const held=(warm.refusals[0] as {declined:{model:string|null;at:number}}).declined;
  expect(held.model).toBe('Opus 5.5');
  expect(held.at).toBeGreaterThanOrEqual(asked);
  // Another stretch short of the hold: still held (measured from the last request, not the decline).
  skew+=CLAUDE_EFFORT_DECLINE_HOLD_MS-1_000;
  const still=j6({afterS:'confirm',idle:j6Model('Opus 5.5')});
  still.control.refusal=warm.refusals[0] as EffortRuntimeControl['refusal'];
  expect(await changeWorkroomEffort(still.control)).toBe('unsupported');
  expect(still.writes).toEqual([]);
  // Quiet for the whole hold: the cache has cooled, so the change is tried again, and it applies.
  skew+=CLAUDE_EFFORT_DECLINE_HOLD_MS+1_000;
  const cold=j6({idle:j6Model('Opus 5.5')});
  cold.control.refusal=still.refusals[0] as EffortRuntimeControl['refusal'];
  expect(await changeWorkroomEffort(cold.control)).toBe('applied');
  expect(cold.writes).toEqual(['/effort\r','\x1b[D','s']);
 }finally{Date.now=real;}
});
test('a slider clipped after a decline keeps the decline beside its size',async()=>{
 const at=Date.now();
 const f=j6({picker:unreadablePicker,idle:j6Model('Opus 5.5')});
 f.control.refusal={declined:{model:'Opus 5.5',at}};
 f.control.idle=()=>true;
 // A larger screen than the decline knew nothing about: only the model counts, so this does not try.
 expect(await changeWorkroomEffort(f.control)).toBe('unsupported');
 const g=j6({picker:unreadablePicker,idle:j6Model('Sonnet 5.5')});
 g.control.refusal={declined:{model:'Opus 5.5',at}};
 expect(await changeWorkroomEffort(g.control)).toBe('unchanged');
 expect(g.refusals).toEqual([{declined:{model:'Opus 5.5',at},rows:10,cols:79}]);
});
test('rollback Esc still goes out when active() turns false after /effort, through the escape channel',async()=>{
 const f=j6();let active=true;const escapes:string[]=[];
 const write=f.control.write;
 f.control.active=()=>active;
 f.control.write=data=>{if(!active)throw Error('gated');write(data);if(data==='/effort\r')active=false;};
 f.control.escape=async()=>{escapes.push('\x1b');write('\x1b');};
 await expect(changeWorkroomEffort(f.control)).rejects.toThrow('변경');
 expect(escapes).toEqual(['\x1b']);
 expect(f.writes).toEqual(['/effort\r','\x1b']);
 expect(f.frame()).toBe(j6Cancelled);
});
/**
 * Claude empties its composer on `/effort⏎` and draws the slider a moment later. Read in that gap, the screen looked clean:
 * the back-out ended without Esc, and the slider opened under the next request (desk-fix review, 2026-12-07).
 */
const lateSlider=(f:ReturnType<typeof j6>,shownFrom:number)=>{
 let active=true,pickerReads=0;const escapes:string[]=[],read=f.control.read,write=f.control.write;
 f.control.active=()=>active;
 f.control.read=async()=>{const frame=await read();return frame===j6Picker&&++pickerReads<shownFrom?j6Idle:frame;};
 f.control.write=data=>{if(!active)throw Error('gated');write(data);if(data==='/effort\r')active=false;};
 f.control.escape=async()=>{escapes.push('\x1b');write('\x1b');};
 return escapes;
};
test('a slider drawn a moment after /effort⏎ is not taken for a clean screen: it is closed with Esc even after active() turned false',async()=>{
 const f=j6(),escapes=lateSlider(f,3);
 await expect(changeWorkroomEffort(f.control)).rejects.toThrow('변경');
 expect(escapes).toEqual(['\x1b']);
 expect(f.writes).toEqual(['/effort\r','\x1b']);
 expect(f.frame()).toBe(j6Cancelled);
});
test('a slider that never draws: the back-out keeps looking for about a second, types nothing and keeps the original error',async()=>{
 const f=j6(),escapes=lateSlider(f,Number.POSITIVE_INFINITY);
 f.control.sleep=ms=>Bun.sleep(ms);
 const begun=Date.now();
 await expect(changeWorkroomEffort(f.control)).rejects.toThrow('변경');
 expect(Date.now()-begun).toBeGreaterThanOrEqual(900);
 expect(escapes).toEqual([]);
 expect(f.writes).toEqual(['/effort\r']);
 expect(f.log.filter(entry=>entry==='read').length).toBeGreaterThan(5);
});
/**
 * After each Esc the back-out waited only for the frame to change, then read once more: a frame that was neither the picker
 * nor the composer — Ink erasing the dialog and drawing the composer over more than one write — made it give up at once,
 * and the request was refused although the cancel finished a moment later (desk-fix review, 2026-12-07). Such a frame is
 * now waited out, without a key, until the back-out's deadline.
 */
const between:EffortFrame={rows:['','❯ /effort','','','','','','','',''],cursorRow:9,cursorCol:0,alternate:false};
test('a frame between the picker and its cancel is waited out without a key, then the proven cancel counts',async()=>{
 const f=j6({picker:unreadablePicker});
 let after=0;const read=f.control.read;
 f.control.read=async()=>{const frame=await read();return frame===j6Cancelled&&++after<=3?between:frame;};
 expect(await changeWorkroomEffort(f.control)).toBe('unchanged');
 expect(f.writes).toEqual(['/effort\r','\x1b']);
 expect(f.refusals).toEqual([{rows:10,cols:79}]);
});
test('a frame that stays between: no second Esc, and the back-out gives up only at its deadline with the original error',async()=>{
 const f=j6({picker:unreadablePicker});
 const read=f.control.read;let reads=0;
 f.control.read=async()=>{const frame=await read();if(frame!==j6Cancelled)return frame;reads++;return between;};
 f.control.sleep=ms=>Bun.sleep(ms);
 const begun=Date.now();
 await expect(changeWorkroomEffort(f.control)).rejects.toThrow('안내가 화면에 보이지 않습니다');
 expect(f.writes).toEqual(['/effort\r','\x1b']);
 expect(reads).toBeGreaterThan(3);
 // Within the back-out's own budget (3 s), not past it.
 expect(Date.now()-begun).toBeLessThan(3_000+4_000);
},15_000);
test('what counts as an open Claude picker: only marker rows with no composer below them',()=>{
 expect(claudeEffortPickerOpen(j6Picker)).toBe(true);
 expect(claudeEffortPickerOpen(unreadablePicker)).toBe(true);
 expect(claudeEffortPickerOpen(j6Idle)).toBe(false);
 expect(claudeEffortPickerOpen(j6Cancelled)).toBe(false);
 // The title left in scrollback above the cancelled command is transcript, not an open dialog.
 expect(claudeEffortPickerOpen({...j6Cancelled,rows:[J6_RULE,'  Effort',...j6Cancelled.rows.slice(1,9)]})).toBe(false);
 // A transcript quoting the slider (this repository's fixtures do) with the composer under it.
 expect(claudeEffortPickerOpen({...j6Idle,rows:[...j6Picker.rows.slice(1,4),J6_RULE,'❯ ',J6_RULE,'  ⏸ manual mode on','','','']})).toBe(false);
 // The confirm dialog whose title went above a short screen: its own Yes row still says what it is.
 expect(claudeEffortPickerOpen({...effortConfirm,rows:[...effortConfirm.rows.slice(3),'','','']})).toBe(true);
});

// ── 「어려운 작업은 '높음'보다 더 올리기」 (owner decision 2026-12-12) ────────────────────────────────────────────────
// The adapter already drove levels above high for a person's choice; auto now asks it for them too, with the same keys.
const FULL=['low','medium','high','xhigh','max'];
test('「더 올리기」: Codex is raised with the same session-only shortcut, one press per level, and never past the target',async()=>{
 const f=fixture('codex','high',[...FULL,'ultra']);f.control.level='xhigh';
 expect(await changeWorkroomEffort(f.control)).toBe('applied');expect(f.writes).toEqual(['\x1b.']);
 const m=fixture('codex','medium',[...FULL,'ultra']);m.control.level='max';
 expect(await changeWorkroomEffort(m.control)).toBe('applied');expect(m.writes).toEqual(Array(3).fill('\x1b.'));
 expect([...f.writes,...m.writes].some(x=>x.includes('/model')||x.includes('\r'))).toBe(false);
});
test('「더 올리기」: Claude is raised through the session-only slider — never `/effort xhigh`, never Enter',async()=>{
 const f=fixture('claude','high',FULL);f.control.level='xhigh';
 expect(await changeWorkroomEffort(f.control)).toBe('applied');expect(f.writes).toEqual(['/effort\r','\x1b[C','s']);
 const m=fixture('claude','medium',FULL);m.control.level='max';
 expect(await changeWorkroomEffort(m.control)).toBe('applied');expect(m.writes).toEqual(['/effort\r','\x1b[C','\x1b[C','\x1b[C','s']);
 for(const write of [...f.writes,...m.writes]){expect(write).not.toMatch(/^\/effort\s+\w/);expect(write==='\r').toBe(false);}
});
test('「더 올리기」: a Claude slider that does not list the level is cancelled with Esc, and the session stays where it was',async()=>{
 const supported=['low','medium','high'];let level='high',picker=false,selected=2;const writes:string[]=[];
 const frame=():EffortFrame=>picker?{rows:['   Effort','','         Faster                             Smarter','         ──────────────────────────────▲───────────','         '+supported.join('     '),'','   ←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel'],cursorRow:6,cursorCol:0,alternate:false}
  :{rows:[`◐ ${level} · /effort`,'› '],cursorRow:1,cursorCol:2,alternate:false};
 const control:EffortRuntimeControl={agent:'claude',level:'xhigh',current:'high',read:async()=>frame(),write:data=>{writes.push(data);
  if(data==='/effort\r')picker=true;else if(data==='s'){level=supported[selected]!;picker=false;}else if(data==='\x1b')picker=false;else selected+=data==='\x1b[C'?1:-1;},
  active:()=>true,idle:()=>true,claudeSessionPicker:true,codexDefaultKeys:true,sleep:async()=>{}};
 expect(await changeWorkroomEffort(control)).toBe('unchanged');
 expect(writes).toEqual(['/effort\r','\x1b']);expect(level).toBe('high');
});
test('「더 올리기」: with a fallback the same Claude slider takes the next level it lists — xhigh for max, else the tier — and says which',async()=>{
 const slider=(supported:string[],start:string,level:'xhigh'|'max',fallback:('xhigh'|'high')[])=>{
  let current=start,picker=false,selected=supported.indexOf(start);const writes:string[]=[],chose:string[]=[];
  const frame=():EffortFrame=>picker?{rows:['   Effort','','         Faster                             Smarter','         ──────────────────────────────▲───────────','         '+supported.join('     '),'','   ←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel'],cursorRow:6,cursorCol:0,alternate:false}
   :{rows:[`◐ ${current} · /effort`,'› '],cursorRow:1,cursorCol:2,alternate:false};
  const control:EffortRuntimeControl={agent:'claude',level,current:start,fallback,chose:picked=>{chose.push(picked);},read:async()=>frame(),write:data=>{writes.push(data);
   if(data==='/effort\r'){picker=true;selected=supported.indexOf(current);}else if(data==='s'){current=supported[selected]!;picker=false;}else if(data==='\x1b')picker=false;else selected+=data==='\x1b[C'?1:-1;},
   active:()=>true,idle:()=>true,claudeSessionPicker:true,codexDefaultKeys:true,sleep:async()=>{}};
  return {control,writes,chose,level:()=>current};
 };
 // max is not listed, xhigh is: two steps right from medium… to xhigh, session only.
 const a=slider(['low','medium','high','xhigh'],'medium','max',['xhigh','high']);
 expect(await changeWorkroomEffort(a.control)).toBe('applied');
 expect(a.writes).toEqual(['/effort\r','\x1b[C','\x1b[C','s']);expect(a.chose).toEqual(['xhigh']);expect(a.level()).toBe('xhigh');
 // Nothing above high is listed: the picker this request opened ends at the tier.
 const b=slider(['low','medium','high'],'medium','xhigh',['high']);
 expect(await changeWorkroomEffort(b.control)).toBe('applied');
 expect(b.writes).toEqual(['/effort\r','\x1b[C','s']);expect(b.chose).toEqual(['high']);expect(b.level()).toBe('high');
 // Already at the best level it lists: said, cancelled with Esc, nothing moved.
 const c=slider(['low','medium','high','xhigh'],'xhigh','max',['xhigh','high']);
 expect(await changeWorkroomEffort(c.control)).toBe('unchanged');
 expect(c.writes).toEqual(['/effort\r','\x1b']);expect(c.chose).toEqual(['xhigh']);expect(c.level()).toBe('xhigh');
 // The level is listed: the fallback is not used and nothing is said.
 const d=slider(['low','medium','high','xhigh','max'],'high','max',['xhigh','high']);
 expect(await changeWorkroomEffort(d.control)).toBe('applied');expect(d.chose).toEqual([]);expect(d.level()).toBe('max');
 for(const f of [a,b,c,d])for(const write of f.writes){expect(write).not.toMatch(/^\/effort\s+\w/);expect(write==='\r').toBe(false);}
});
test('「더 올리기」: Hermes gets its own session command for the level, without --global',async()=>{
 const f=fixture('hermes','high',FULL);f.control.level='xhigh';
 expect(await changeWorkroomEffort(f.control)).toBe('applied');
 expect(f.writes.join('')).toContain('/reasoning xhigh');expect(f.writes.join('')).not.toContain('--global');
});
test('「더 올리기」: a declined 「Change effort level?」 on the way up is remembered for that model like any other change',async()=>{
 const first=j6({afterS:'confirm',idle:j6Model('Opus 5.5')});first.control.level='xhigh';
 expect(await changeWorkroomEffort(first.control)).toBe('unchanged');
 expect(first.writes).toEqual(['/effort\r','\x1b[C','s','\x1b','\x1b']);
 expect(first.refusals).toEqual([{declined:{model:'Opus 5.5',at:expect.any(Number)}}]);
 const again=j6({afterS:'confirm',idle:j6Model('Opus 5.5')});again.control.level='xhigh';
 again.control.refusal=first.refusals[0] as EffortRuntimeControl['refusal'];
 expect(await changeWorkroomEffort(again.control)).toBe('unsupported');expect(again.writes).toEqual([]);
});
