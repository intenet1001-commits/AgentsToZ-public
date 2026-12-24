import {expect,test} from 'bun:test';
import {stringWidth} from 'bun';
import {ExternalCliEffort,externalCliPrompt,externalHermesClassicDraft,externalMultilineDraft} from '../src/externalCliEffort';
import {effortComposerEmpty,hermesClassicBusy,hermesClassicStash,type EffortFrame} from '../src/workroomEffortRuntime';
import {externalCliSubmitKey} from '../src/externalCliEffortHost';
import {hostNoticeRoute} from '../src/externalCliStatusLine';
import type {AiTerminalAgent} from '../src/aiTerminalProtocol';

/*
 * Screens captured on 2026-12-01 in an isolated tmux (100x32): agy 1.5.20 (`agy --mode plan`), Hermes OMH v0.22.2 as
 * `hermes` (its TUI, alternate screen) and as `hermes --cli` (the classic REPL). Rows are the composer and what borders
 * it; the transcript above is cut to what the readers look at.
 */
const RULE='─'.repeat(100);
const LAYOUTS:('status-above'|'status-below')[]=['status-above','status-below'];
const pad=(rows:string[],height=32)=>[...Array(Math.max(0,height-rows.length)).fill(''),...rows];

/** agy: two rows typed with Ctrl+J, the cursor at the end of the second (tmux cursor 14,16). */
function agyMultiline():EffortFrame {
  const rows=[...Array(11).fill(''),' ┃ Introducing Gemini 4 Neon',' ┃ Our best balance of intelligence, cost, and latency. Get building today with Neon.',
    ' ┃ esc to dismiss',RULE,'> 오타만 확인해줘','  README 첫 줄',RULE,
    '                                                                         auto · Gemini 4 Neon · high',...Array(13).fill('')];
  return {rows,cursorRow:16,cursorCol:14,alternate:false};
}
/** Hermes TUI: Alt+Enter between the two rows (tmux cursor 15,29, alternate_on 1). */
function hermesTuiMultiline():EffortFrame {
  const rows=pad([' ─ ready │ opus 5.5 high │ 16s │ voice off │ 17 sessions             ─ …38bf7482/scratchpad/live/hm',
    ' '+RULE.slice(2),' ❯ 오타만 확인해줘','   README 첫 줄',' '+RULE.slice(2),' ⚚ [OMH] v2.0.4 │ 0 agents • yolo mode: on']);
  return {rows,cursorRow:29,cursorCol:15,alternate:true};
}

const BAR=' ☤ claude-opus-5-5 │ ctx -- │ [░░░░░░░░░░] -- │ 15s │ ⏲ 0s';
const FOOTER=' ☤ claude-opus-5-5 · 46.3K/1M · [░░░░░░░░░░] 5% · 15s · ⏲ 0s';

test('agy and Hermes TUI requests over several rows are read for the judgement only',()=>{
  // Before: the one-line reader gave up, so these went out with no judgement and no sign.
  expect(externalCliPrompt(agyMultiline(),'agy')).toBeNull();
  expect(externalCliPrompt(hermesTuiMultiline(),'hermes')).toBeNull();
  expect(externalMultilineDraft(agyMultiline(),'agy')).toBe('오타만 확인해줘\nREADME 첫 줄');
  expect(externalMultilineDraft(hermesTuiMultiline(),'hermes')).toBe('오타만 확인해줘\nREADME 첫 줄');
  // Wrong CLI or screen kind, or a cursor outside the block: nothing.
  expect(externalMultilineDraft(agyMultiline(),'hermes')).toBeNull();
  expect(externalMultilineDraft({...agyMultiline(),cursorRow:18},'agy')).toBeNull();
  expect(externalMultilineDraft({...hermesTuiMultiline(),alternate:false},'hermes')).toBeNull();
  // One row is the one-line reader's.
  const one=agyMultiline();one.rows.splice(16,1);one.cursorRow=15;
  expect(externalMultilineDraft(one,'agy')).toBeNull();
});

function judgedOnly(agent:AiTerminalAgent,frame:EffortFrame) {
  const writes:string[]=[],notices:string[]=[],statuses:string[]=[];
  const host=new ExternalCliEffort({agent,claudeSessionPicker:false,codexDefaultKeys:false,
    agySettings:{path:'/nonexistent',snapshot:()=>null,restore:()=>{}} as never,
    mode:()=>'auto',active:()=>true,idle:()=>true,allowed:()=>true,read:async()=>frame,sleep:async()=>{},
    write:data=>{writes.push(data);},paste:async()=>{throw Error('never pasted');},notice:m=>notices.push(m),status:m=>statuses.push(m)});
  return {host,writes,notices,statuses};
}

test('agy: a request over several rows goes out once, unchanged, with a one-line sign',async()=>{
  const f=judgedOnly('agy',agyMultiline());await f.host.enter();
  expect(f.writes).toEqual(['\r']);
  expect(f.notices).toEqual([]);
  expect(f.statuses).toEqual(['에포트 자동 · 여러 줄 요청은 바꿀 수 없어 high 그대로 보냈습니다 (요청 판정 low)']);
});

test('Hermes TUI: a request over several rows goes out once, unchanged, with a one-line sign',async()=>{
  const f=judgedOnly('hermes',hermesTuiMultiline());await f.host.enter();
  expect(f.writes).toEqual(['\r']);
  expect(f.notices).toEqual([]);
  expect(f.statuses[0]).toContain('여러 줄 요청은 바꿀 수 없어');
});

/**
 * Classic Hermes as measured: Ctrl+S parks a non-empty composer and gives the one parked draft back on an empty one;
 * the empty composer then reads 「Ctrl+S to restore: <preview>」 and the bar ends 「· 📌 1」 (hermes_cli/prompt_stash.py).
 */
function classicHermes(draft:string[],options:{parked?:string[];busy?:boolean;ignoreStash?:boolean;
  /** A dangerous-command approval comes up right after the first Ctrl+S (Hermes blanks the composer for it). */
  approvalAfterStash?:boolean;
  /** The status bar is cut short before its 「📌 n」, so a parked draft is not seen before Enter. */
  barHidesPin?:boolean;
  /** Hermes's PTY has been quiet for a second (the single-line path waits for it). */
  idle?:boolean;
  /** Called on the 250 ms settle before the Enter, with the composer it can change. */
  onSettle?:(composer:string[])=>string[];
  /**
   * Hermes 1.0.x's default layout (installed 1.0.7, real PTY 2026-12-21, tests/fixtures/hermes-107-screens.ts): its footer
   * BELOW the composer, 「·」 between its fields, `☤ ❯ ` and the busy text in italics while a turn runs, `⚠ ❯ ` for an approval.
   */
  layout?:'status-above'|'status-below';}={}) {
  let composer=[...draft], level:string|undefined, receipt:string[]=[], sent:string[]|null=null, approval=false;
  const stash:string[][]=options.parked?[options.parked]:[];
  const log:string[]=[], notices:string[]=[], statuses:string[]=[];
  const preview=(rows:string[])=>rows.join(' ⏎ ');
  const frame=():EffortFrame => {
    if(options.layout==='status-below')return frameBelow();
    const bar=BAR+(stash.length&&!options.barHidesPin?` · 📌 ${stash.length}`:'');
    const typed=composer.length&&composer.some(Boolean);
    // The busy placeholder as Hermes OMH v0.22.2 draws it (locales/en.yaml `cli.tui.placeholder_busy`).
    const body=typed?['❯ '+composer[0],...composer.slice(1)]
      :[approval?'❯ ':options.busy?'❯ msg=interrupt · /queue · /bg · /steer · Ctrl+C cancel':stash.length===1?'❯ Ctrl+S to restore: '+preview(stash[0]!)
        :stash.length?`❯ Ctrl+S to browse ${stash.length} stashed drafts`:'❯ Ask anything, or type / for commands…'];
    const rows=pad([...receipt,bar,RULE,...body,RULE,approval?'⚠ Dangerous command: rm -rf build — allow? [y/n]':'']);
    const top=rows.length-body.length-2;
    return typed?{rows,cursorRow:top+body.length-1,cursorCol:stringWidth(body.at(-1)!),alternate:false}
      :{rows,cursorRow:top,cursorCol:2,alternate:false,...(approval?{}:{italicCursorTail:true as const})};
  };
  const frameBelow=():EffortFrame => {
    const footer=FOOTER+(stash.length&&!options.barHidesPin?` · 📌 ${stash.length}`:'')+(options.busy?'      enter interrupt · tab queue · ctrl+c stop':'  / commands · @ files · ! shell');
    const typed=composer.length&&composer.some(Boolean);
    const prompt=approval?'⚠ ❯ ':options.busy?'☤ ❯ ':'❯ ';
    const body=typed?[prompt+composer[0],...composer.slice(1)]
      :[approval?'⚠ ❯':options.busy?'☤ ❯ type to redirect this turn · Tab queues it for after':stash.length===1?'❯ Ctrl+S to restore: '+preview(stash[0]!)
        :stash.length?`❯ Ctrl+S to browse ${stash.length} stashed drafts`:'❯ Research this topic and write me a brief'];
    const top=options.busy?'── ⠦ Working… · 3s '+'─'.repeat(78)+' 오타 확인 ─':'─'.repeat(86)+' 오타 확인 ─';
    const rows=pad([...receipt,'─ 7.4s · 5:56 AM',top,...body,RULE,footer]);
    const first=rows.length-body.length-2;
    return typed?{rows,cursorRow:first+body.length-1,cursorCol:stringWidth(body.at(-1)!),alternate:false}
      :{rows,cursorRow:first,cursorCol:stringWidth(prompt),alternate:false,...(approval?{}:{italicCursorTail:true as const})};
  };
  const host=new ExternalCliEffort({agent:'hermes',claudeSessionPicker:false,codexDefaultKeys:false,
    mode:()=>'auto',active:()=>true,idle:()=>!!options.idle,allowed:()=>true,read:async()=>frame(),
    sleep:async ms=>{if(ms>=250){log.push('wait:'+ms);if(ms===250&&options.onSettle)composer=options.onSettle(composer);}},
    write:data=>{
      log.push(data);
      if(approval)return; // An approval prompt takes the keys; nothing here is what the test wants to see pressed.
      if(data==='\x13'){
        if(options.ignoreStash)return;
        if(composer.some(Boolean)){stash.unshift(composer);composer=[];if(options.approvalAfterStash)approval=true;}
        else if(stash.length===1)composer=stash.shift()!;
      } else if(data==='\x15'){composer=[];
      } else if(data==='\r'){
        if(composer.length===1&&composer[0]!.startsWith('/reasoning ')){
          level=composer[0]!.split(' ')[1];
          receipt=['⚙️  /'+composer[0]!.slice(1),`  ✓ Reasoning effort set to '${level}' (this session — use --global to persist)`];
          composer=[];
        } else {sent=composer;composer=[];}
      } else composer=[composer.join('')+data];
    },
    paste:async text=>{log.push('paste:'+text);composer=text.split('\n');},notice:m=>notices.push(m),status:m=>statuses.push(m)});
  return {host,log,notices,statuses,frame,get sent(){return sent;},get level(){return level;},get stash(){return stash;}};
}

test('the parked-draft hint is an empty composer, and says how many are parked',()=>{
  const one=classicHermes([],{parked:['오타 확인: teh','한 단어로만 답해']}).frame();
  expect(one.rows[one.cursorRow]).toBe('❯ Ctrl+S to restore: 오타 확인: teh ⏎ 한 단어로만 답해');
  expect(hermesClassicStash(one)).toBe('one');
  expect(effortComposerEmpty(one,'hermes')).toBe(true);
  const typed=classicHermes(['Ctrl+S to restore: 내 글']).frame();
  expect(hermesClassicStash(typed)).toBeNull();
  expect(effortComposerEmpty(typed,'hermes')).toBe(false);
});

test.each(LAYOUTS)('classic Hermes (%s): a request over several rows is parked, the level set for this session, and the same draft sent once',async layout=>{
  const f=classicHermes(['오타 확인: teh','한 단어로만 답해'],{layout});
  // Before: neither reader took it, so it went out with no change.
  expect(externalCliPrompt(f.frame(),'hermes')).toBeNull();
  expect(externalHermesClassicDraft(f.frame())?.text).toBe('오타 확인: teh\n한 단어로만 답해');
  await f.host.enter();
  expect(f.log.filter(entry=>!entry.startsWith('wait:'))).toEqual(['\x13','/reasoning low','\r','\x13','\r']);
  // Hermes reads an Enter within 50 ms of a composer change as a line break: the draft stands still before it.
  expect(f.log.slice(-2)).toEqual(['wait:250','\r']);
  expect(f.sent).toEqual(['오타 확인: teh','한 단어로만 답해']);
  expect(f.level).toBe('low');expect(f.stash).toEqual([]);
  expect(f.notices).toEqual(['에포트 자동 조절 · claude-opus-5-5 · 이전 강도 미확인 → low · 이 세션에 적용됨']);
});

test.each(LAYOUTS)('classic Hermes (%s): another parked draft is never touched — the request goes out as typed',async layout=>{
  const f=classicHermes(['오타 확인: teh','한 단어로'],{parked:['보관용 메모'],layout});
  expect(externalHermesClassicDraft(f.frame())?.parked).toBe(true);
  await f.host.enter();
  expect(f.log).toEqual(['\r']);
  expect(f.sent).toEqual(['오타 확인: teh','한 단어로']);expect(f.stash).toEqual([['보관용 메모']]);
  expect(f.statuses[0]).toContain('Hermes 보관함(Ctrl+S)에 다른 요청이 있어');
});

test.each(LAYOUTS)('classic Hermes (%s): with a turn running the draft is given back and sent once, as typed',async layout=>{
  const f=classicHermes(['오타 확인: teh','한 단어로'],{busy:true,layout});
  await f.host.enter();
  // 0.20.5 draws `❯ ` during a turn too, so only parking the draft shows its busy text; 1.0 says it in its prompt `☤ ❯ `.
  expect(f.log.filter(entry=>!entry.startsWith('wait:'))).toEqual(layout==='status-above'?['\x13','\x13','\r']:['\r']);
  expect(f.sent).toEqual(['오타 확인: teh','한 단어로']);expect(f.level).toBeUndefined();
  expect(f.statuses[0]).toContain('응답이 진행 중이라');
});

test('classic Hermes: a stash key that does nothing leaves the request as it is',async()=>{
  const f=classicHermes(['오타 확인: teh','한 단어로'],{ignoreStash:true});
  await f.host.enter();
  expect(f.log).toEqual(['\x13','\r']);
  expect(f.sent).toEqual(['오타 확인: teh','한 단어로']);
  expect(f.statuses[0]).toContain('입력칸을 보관하지 못해');
});

test('the busy placeholder of classic Hermes is read as a running turn, and nothing else is',()=>{
  const busy=classicHermes([],{parked:['초안'],busy:true}).frame();
  expect(hermesClassicBusy(busy)).toBe(true);
  expect(hermesClassicStash(busy)).toBeNull();
  // Every locale keeps the three commands (locales/ja.yaml).
  const ja=busy.rows.slice();ja[busy.cursorRow]='❯ メッセージ=中断 · /queue · /bg · /steer · Ctrl+C でキャンセル';
  expect(hermesClassicBusy({...busy,rows:ja})).toBe(true);
  // A request that quotes it is a draft (cursor after it); the idle hint and the parked hint are not busy.
  expect(hermesClassicBusy(classicHermes(['x · /queue · /bg · /steer']).frame())).toBe(false);
  expect(hermesClassicBusy(classicHermes([]).frame())).toBe(false);
  expect(hermesClassicBusy(classicHermes([],{parked:['초안']}).frame())).toBe(false);
});

test('Hermes 1.0 below-footer layout: the busy text, the parked hints and an approval read as on 0.20.5',()=>{
  const busy=classicHermes([],{parked:['초안'],busy:true,layout:'status-below'}).frame();
  expect(hermesClassicBusy(busy)).toBe(true);
  expect(hermesClassicStash(busy)).toBeNull();
  expect(effortComposerEmpty(busy,'hermes')).toBe(false);
  expect(hermesClassicBusy(classicHermes(['x · /queue · /bg · /steer'],{layout:'status-below'}).frame())).toBe(false);
  expect(hermesClassicBusy(classicHermes([],{layout:'status-below'}).frame())).toBe(false);
  const one=classicHermes([],{parked:['초안'],layout:'status-below'}).frame();
  expect(hermesClassicStash(one)).toBe('one');
  const many=classicHermes([],{parked:['초안'],layout:'status-below'});many.stash.push(['둘째']);
  expect(hermesClassicStash(many.frame())).toBe('many');
  expect(effortComposerEmpty(many.frame(),'hermes')).toBe(true);
});

test('the 「browse N stashed drafts」 hint is an empty composer too',()=>{
  const many=classicHermes([],{parked:['초안']});many.stash.push(['둘째']);
  const frame=many.frame();
  expect(frame.rows[frame.cursorRow]).toBe('❯ Ctrl+S to browse 2 stashed drafts');
  expect(hermesClassicStash(frame)).toBe('many');
  expect(effortComposerEmpty(frame,'hermes')).toBe(true);
});

test.each(LAYOUTS)('classic Hermes (%s): an approval raised right after the request was parked gets no key — the draft stays parked',async layout=>{
  const f=classicHermes(['rm -rf build 해줘','한 단어로'],{approvalAfterStash:true,layout});
  await f.host.enter();
  // Before: after 120 reads with no idle hint a second Ctrl+S went blind into the approval prompt.
  expect(f.log.filter(entry=>!entry.startsWith('wait:'))).toEqual(['\x13']);
  expect(f.sent).toBeNull();
  expect(f.stash).toEqual([['rm -rf build 해줘','한 단어로']]);
  expect(f.notices).toEqual(['자동 변경이 중단됐습니다. 요청은 Hermes가 보관하고 있습니다 — 빈 입력칸에서 Ctrl+S를 누르면 돌아옵니다.',
    'Hermes 화면을 확인하지 못해 키를 더 누르지 않았습니다.']);
});

test('classic Hermes: a draft parked unseen behind the request opens a list — nothing more is pressed, one notice',async()=>{
  const f=classicHermes(['오타 확인: teh','한 단어로'],{parked:['보관용 메모'],barHidesPin:true});
  // The bar shows no 「📌」, so the request looks like the only draft.
  expect(externalHermesClassicDraft(f.frame())?.parked).toBe(false);
  await f.host.enter();
  expect(f.log).toEqual(['\x13']);
  expect(f.sent).toBeNull();
  // The request is the newest in Hermes's list.
  expect(f.stash).toEqual([['오타 확인: teh','한 단어로'],['보관용 메모']]);
  expect(f.notices).toEqual(['자동 변경이 중단됐습니다. 요청은 Hermes 보관함 목록의 맨 위에 있습니다 — 빈 입력칸에서 Ctrl+S로 목록을 열고 Enter를 누르면 돌아옵니다.']);
});

test.each(LAYOUTS)('classic Hermes (%s), one line: the request stands still for 250 ms and is read again before its Enter',async layout=>{
  const f=classicHermes(['오타 확인: teh'],{idle:true,layout});
  expect(externalCliPrompt(f.frame(),'hermes')).toBe('오타 확인: teh');
  await f.host.enter();
  expect(f.sent).toEqual(['오타 확인: teh']);
  expect(f.level).toBe('low');
  expect(f.log.slice(-3)).toEqual(['paste:오타 확인: teh','wait:250','\r']);
});

test('classic Hermes, one line: a request changed during that wait is not sent',async()=>{
  const f=classicHermes(['오타 확인: teh'],{idle:true,onSettle:composer=>[composer.join('')+'x']});
  await f.host.enter();
  expect(f.sent).toBeNull();
  expect(f.log.at(-1)).toBe('wait:250');
  expect(f.notices.at(-1)).toBe('입력이 변경되어 자동 전송을 멈췄습니다. 입력칸을 확인한 뒤 Enter를 눌러 주세요.');
});

test('the host holds only Return as a send — Ctrl+J (LF) is the newline key and goes through',()=>{
  expect(externalCliSubmitKey('\r')).toBe(true);
  expect(externalCliSubmitKey('\n')).toBe(false);
  expect(externalCliSubmitKey('\r\n')).toBe(false);
});

test('a change report on agy or classic Hermes waits for the free last row instead of being dropped',()=>{
  const report='에포트 자동 조절 · claude-opus-5-5 · low → high · 이 세션에 적용됨';
  const free=classicHermes(['x']).frame();
  // A hint across the whole last row: no free spot (cliNoticeSpot) for either CLI.
  const taken={...free,rows:[...free.rows.slice(0,-1),'  some hint of its own '+'-'.repeat(70)]};
  const atBottom={...free,cursorRow:free.rows.length-1};
  for (const agent of ['agy','hermes']) {
    expect(hostNoticeRoute({agent,frame:free,message:report,fallback:true})).toBe('line');
    expect(hostNoticeRoute({agent,frame:taken,message:report,fallback:true})).toBe('later');
    expect(hostNoticeRoute({agent,frame:atBottom,message:report,fallback:true})).toBe('later');
    expect(hostNoticeRoute({agent,frame:taken,message:'모델·에포트 자동 조절 · a / low → b / high · 이 세션의 다음 요청부터',fallback:true})).toBe('later');
    // A warning still goes out at once; a status line that had only the free row to offer is left out.
    expect(hostNoticeRoute({agent,frame:taken,message:'입력이 변경되어 자동 전송을 멈췄습니다.',fallback:true})).toBe('cursor');
    expect(hostNoticeRoute({agent,frame:taken,message:'에포트 자동 · high 유지',fallback:false})).toBe('none');
  }
  // Claude and an alternate screen keep the old line.
  expect(hostNoticeRoute({agent:'claude',frame:taken,message:report,fallback:true})).toBe('cursor');
  expect(hostNoticeRoute({agent:'hermes',frame:{...taken,alternate:true},message:report,fallback:true})).toBe('cursor');
});
