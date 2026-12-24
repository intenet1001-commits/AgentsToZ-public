import {expect,test} from 'bun:test';
import {changeWorkroomEffort,claudeEffortPickerOpen,claudePickerScreenClean,claudeSliderOverComposer,WorkroomEffortNotReadyError,type EffortFrame,type EffortRuntimeControl} from '../src/workroomEffortRuntime';
import {workroomTurnStillRunning,WORKROOM_EFFORT_TURN_END_WAIT_MS} from '../src/workroomEffortTurnEnd';
import {teamPhaseEffortSwitch,TEAM_PHASE_READY_WAIT_MS} from '../src/teamMemberEffort';

/**
 * Claude Code 2.1.353, live on the installed app 4820 (2026-12-20, 100×28 Workroom, scratch project atz-teams-scratch-4735).
 * Team member m1 (Sonnet 5.5, medium) reported done at 10:35:11.478; the leader's `phase: handoff` (low) went out 70 ms later.
 * The member's screen at that moment (its own PTY stream) still ran the turn's Stop hooks —
 * 「✻ Forging… (running Stop hooks… 0/8 · 11s …)」 above an EMPTY composer and 「· esc to interrupt」 in the footer — while
 * the activity tracker already said the turn had finished (the transcript ended it). `/effort⏎` was typed, and 2.1.353 drew
 * its slider ABOVE the composer that stayed below it (idle, the slider replaces the composer: rows captured from the same
 * build at 10:38 below). The slider reader required no composer below the slider, so the open slider was never seen, the
 * wait ran out and the receipt was OUTCOME_UNKNOWN, with the slider left open on the member's screen.
 */
const RULE='─'.repeat(100);
const STATUS='  atz-teams-scratch-4735/team/261447/m1-claude → git merge team/261447/m1-claude (into main)';
const ANSWER=['⏺ I finished the read-only check and sent the "done" report to the leader. The server accepted it.',''];
/** The member right after its report: Stop hooks running over an empty composer (stream seq 134). */
const HOOKS_RUNNING:EffortFrame={rows:[...ANSWER,'✻ Forging… (running Stop hooks… 0/8 · 11s · ↓ 663 tokens)','',RULE,'❯ ',RULE,STATUS,'  ⏸ manual mode on · esc to interrupt'],cursorRow:5,cursorCol:2,alternate:false};
/** After `/effort⏎` during those hooks (stream seq 146–156): the slider over the composer, the spinner still above it. */
const SLIDER_OVER_TURN:EffortFrame={rows:[...ANSWER,'✢ Forging… (running Stop hooks… 7/8 · 16s · ↓ 925 tokens)','',RULE,'  Effort','',
  '                   Faster                             Smarter',
  '                   ──────────▲───────────────────────────────      Ultracode  off',
  '                   low     medium     high     xhigh      max      tab to toggle','',
  '                                  The default effort for this model','','',
  '  ←/→ to adjust · s to use this session only · enter to save · esc to cancel','',
  RULE,'❯ ',RULE,STATUS,'  ⏸ manual mode on'],cursorRow:18,cursorCol:2,alternate:false};
/** The same build idle (10:38, Opus 5.5 at xhigh): the slider replaces the composer — nothing below it. */
const SLIDER_IDLE:EffortFrame={rows:[' ▐▛███▛█   Claude Code v2.1.353','▝▜██████▀  Opus 5.5 with xhigh effort · Claude Ultra','','❯ /effort','',RULE,'  Effort','',
  '                   Faster                             Smarter',
  '                   ──────────────────────────────▲───────────      Ultracode  off',
  '                   low     medium     high     xhigh      max      tab to toggle','',
  '                          ~2.5x the estimated cost of medium (the default)','','',
  '  ←/→ to adjust · s to use this session only · enter to save · esc to cancel'],cursorRow:15,cursorCol:0,alternate:false};

function control(frames:{now:EffortFrame},overrides:Partial<EffortRuntimeControl>={}){
  const writes:string[]=[];
  const c:EffortRuntimeControl={agent:'claude',level:'low',current:'medium',read:async()=>frames.now,write:data=>{writes.push(data);},
    active:()=>true,idle:()=>true,claudeSessionPicker:true,codexDefaultKeys:true,sleep:async()=>{},timeoutMs:0,...overrides};
  return {c,writes};
}

test('Claude 2.1.353: the footer and the hook row say the turn still runs, also under 「⏵⏵ bypass permissions on」',()=>{
  expect(workroomTurnStillRunning('claude',HOOKS_RUNNING.rows)).toBe(true);
  // The repro Workroom (bypass mode): only the footer, with a two-glyph mark.
  expect(workroomTurnStillRunning('claude',['  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt'])).toBe(true);
  // An answer quoting the words is not the footer.
  expect(workroomTurnStillRunning('claude',['  The footer says esc to interrupt while it works.'])).toBe(false);
  expect(workroomTurnStillRunning('claude',[RULE,'❯ ',RULE,'  ⏵⏵ bypass permissions on (shift+tab to cycle)'])).toBe(false);
});

test('Claude 2.1.353: an idle tracker over a running turn (Stop hooks) types nothing — NOT_READY, never OUTCOME_UNKNOWN',async()=>{
  const {c,writes}=control({now:HOOKS_RUNNING});
  await expect(changeWorkroomEffort(c)).rejects.toBeInstanceOf(WorkroomEffortNotReadyError);
  expect(writes).toEqual([]);
});

test('Claude 2.1.353: once the hooks end inside the bounded wait, the change goes through the normal slider',async()=>{
  let reads=0,level='medium',slider=false;
  const idle=():EffortFrame=>({rows:[...ANSWER,'✻ Cogitated for 16s',RULE,'❯ ',RULE,`${STATUS.padEnd(80)}◐ ${level} · /effort`,'  ⏸ manual mode on'],cursorRow:4,cursorCol:2,alternate:false});
  const writes:string[]=[];
  const c:EffortRuntimeControl={agent:'claude',level:'low',current:'medium',claudeSessionPicker:true,codexDefaultKeys:true,sleep:async()=>{},timeoutMs:60_000,
    active:()=>true,idle:()=>true,
    read:async()=>{reads++;if(reads<4)return HOOKS_RUNNING;if(slider)return {...SLIDER_IDLE,rows:SLIDER_IDLE.rows.map(row=>row.includes('▲')?'                   ──────────▲───────────────────────────────      Ultracode  off':row)};return idle();},
    write:data=>{writes.push(data);if(data==='/effort\r'){expect(reads).toBeGreaterThanOrEqual(4);slider=true;}else if(data==='s'){slider=false;level='low';}}};
  expect(await changeWorkroomEffort(c)).toBe('applied');
  expect(writes).toEqual(['/effort\r','\x1b[D','s']);
});

test('Claude 2.1.353: the slider drawn over a running turn is recognised as open (fence and back-out), the idle one still is',()=>{
  expect(claudeSliderOverComposer(SLIDER_OVER_TURN)).toBe(true);
  expect(claudeEffortPickerOpen(SLIDER_OVER_TURN)).toBe(true);
  expect(claudePickerScreenClean(SLIDER_OVER_TURN)).toBe(false);
  expect(claudeEffortPickerOpen(SLIDER_IDLE)).toBe(true);
  expect(claudeSliderOverComposer(SLIDER_IDLE)).toBe(false);
  expect(claudeSliderOverComposer(HOOKS_RUNNING)).toBe(false);
  expect(claudePickerScreenClean(HOOKS_RUNNING)).toBe(true);
  // A transcript that quotes the slider while the CLI is idle is not an open slider: no running turn under it.
  const quoted:EffortFrame={...SLIDER_OVER_TURN,rows:SLIDER_OVER_TURN.rows.filter(row=>!row.includes('Forging')).map(row=>row==='  ⏸ manual mode on'?'  ⏸ manual mode on            ◐ medium · /effort':row)};
  expect(claudeSliderOverComposer(quoted)).toBe(false);
});

test('Claude 2.1.353: a turn that starts between the ready check and `/effort⏎` — the slider over it is never driven, one Esc closes it, nothing applied',async()=>{
  const idleFrame:EffortFrame={rows:[...ANSWER,RULE,'❯ ',RULE,`${STATUS.padEnd(80)}◐ medium · /effort`,'  ⏸ manual mode on'],cursorRow:3,cursorCol:2,alternate:false};
  const frames={now:idleFrame};
  const {c,writes}=control(frames,{timeoutMs:60_000,write:data=>{writes.push(data);
    if(data==='/effort\r')frames.now=SLIDER_OVER_TURN;
    else if(data==='\x1b'&&frames.now===SLIDER_OVER_TURN)frames.now=HOOKS_RUNNING;}});
  expect(await changeWorkroomEffort(c)).toBe('unchanged');
  // No arrow, no `s`, no Enter: only the command and the Esc that cancels it.
  expect(writes).toEqual(['/effort\r','\x1b']);
});

test('team phase boundary: waits for the member\'s turn to end (bounded like an AI-written instruction), never resends after unknown',async()=>{
  expect(TEAM_PHASE_READY_WAIT_MS).toBe(WORKROOM_EFFORT_TURN_END_WAIT_MS);
  const calls:any[]=[];
  const view={sessionId:'s-1',agent:'claude',supported:true,choices:['low','medium','high','xhigh','max'],current:'medium',model:'Sonnet 5.5',binding:'b'.repeat(32),inputRevision:0} as any;
  const notReady=Object.assign(new Error('CLI가 응답 중이거나 입력칸·선택 화면이 사용 중입니다.'),{name:'WorkroomEffortChoiceError',code:'NOT_READY'});
  const change=await teamPhaseEffortSwitch({effortChoice:async()=>view,chooseEffort:async(input:any)=>{calls.push(input);throw notReady;}},
    {sessionId:'s-1',targetId:'t-1',task:'README를 읽고 한 줄로 보고',phase:'handoff',requestId:'team-phase:x:m1:r1',at:'2026-12-20T10:35:11.551Z'});
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({level:'low',readyWaitMs:TEAM_PHASE_READY_WAIT_MS});
  expect(change).toMatchObject({outcome:'refused',code:'NOT_READY',previousEffort:'medium',requested:'low'});
  expect(change.note).toContain('턴');
  expect(change.note).toContain('새 requestId');
});
