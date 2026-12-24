import {expect,test} from 'bun:test';
import {stringWidth} from 'bun';
import {AiTerminalScreen} from '../src/aiTerminalScreen';
import {ExternalCliEffort,claudeTurnRunning} from '../src/externalCliEffort';
import {TerminalStatusLine} from '../src/externalCliStatusLine';

/**
 * Claude Code 2.1.333 under the terminal effort host, as captured live on 2026-12-01 (isolated tmux, 100×32, Fable 5.2,
 * `--dangerously-skip-permissions`, the owner's own settings). The rows below are those panes:
 * - the level mark 「◐ medium · /effort」 is on the footer row under the composer, right of 「⏵⏵ bypass permissions on」;
 *   after a finished turn the footer shows no mark at all;
 * - a running turn has a spinner row 「✽ Osmosing… (running Stop hooks… 6/8 · 13s · ↓ 67 tokens)」 above the composer and
 *   「· esc to interrupt」 in the footer — the latter only while the composer is empty;
 * - an Enter during it is Claude's queue: 「⎿  Queued · ctrl+x ctrl+s to send now」;
 * - the slider carries 「Ultracode  off / Tab to toggle」 at the right and, on a model at its default, a row
 *   「The default effort for this model」; its footer is 「←/→ to adjust · s to use this session only · Enter to save · Esc to cancel」;
 * - `/model` → `s` writes 「⎿  Set model to Fable 5.2 for this session only」 with no effort in it.
 */
const COLS=100,RULE='─'.repeat(COLS);
const WARNING=[
  '  ⚠ Not loaded: your /ship. Rename it or set CLAUDE_CODE_DISABLE_SHIP=1, then restart. The',
  '  variable turns off the built-in /ship and /steward. To turn off only the built-in /ship, set',
  '  "ship-local": "off" under "skillOverrides" in a settings file, then restart',
];
const BANNER=[' ▐▛███▛█   Claude Code v2.1.333','▝▜██████▀  Fable 5.2 · Claude Ultra',' ▝▝   ▝▝   /…/scratchpad/proj',''];
const MARK:Record<string,string>={low:'○',medium:'◐',high:'●',xhigh:'◉',max:'◉'};
const SPINNER='✽ Osmosing… (running Stop hooks… 6/8 · 13s · ↓ 67 tokens)';
const DONE='✻ Cogitated for 22s · done 오전 10:04';

function claude2333(options:{level?:string;running?:boolean;mark?:boolean;defaultRow?:boolean;idle?:boolean;startsOnClear?:boolean;confirm?:boolean}={}) {
  const screen=new AiTerminalScreen(COLS,32),levels=['low','medium','high','xhigh','max'];
  let level=options.level??'medium',draft='',stash:string|null=null,slider=false,seq=0,running=options.running??false;
  let mark=options.mark??true,turns=0,confirm=false,opened=level;
  const transcript:string[]=[...BANNER],sent:{draft:string;level:string;queued:boolean}[]=[],writes:string[]=[];
  const wrap=(text:string)=>{
    const rows:string[]=[];let row='❯ ';
    for(const word of text.split(' ')){
      const next=row.length>2?row+' '+word:row+word;
      if(stringWidth(next)>COLS-2&&row.length>2){rows.push(row);row='  '+word;}else row=next;
    }
    return [...rows,row];
  };
  const render=()=>{
    if(confirm){
      // 2.1.337's 「Change effort level?」 after `s` while the prompt cache may be warm (read from the binary).
      const rows=[...transcript.slice(-6),'❯ /effort','',RULE,'  Change effort level?','  Your next response will be slower and use more tokens','',
        '  This conversation is cached for the current effort level. Switching to',`  ${level} means the full history gets re-read.`,'',
        `  ❯ 1. Yes, switch to ${level}`,'    2. No, go back','','  Enter to confirm · Esc to cancel'];
      screen.write(`\x1b[H\x1b[2J${rows.join('\r\n')}\x1b[${rows.length};1H`,++seq);return;
    }
    if(slider){
      const at=19+levels.indexOf(level)*9;
      const track='─'.repeat(at-19)+'▲'+'─'.repeat(41-(at-19));
      const rows=[...transcript.slice(-6),'❯ /effort','',RULE,'  Effort','',
        '                   Faster                             Smarter',
        `                   ${track}      Ultracode  off`,
        '                   low     medium     high     xhigh      max      Tab to toggle','',
        ...(options.defaultRow?['                                  The default effort for this model','']:[]),'',
        '  ←/→ to adjust · s to use this session only · Enter to save · Esc to cancel'];
      screen.write(`\x1b[H\x1b[2J${rows.join('\r\n')}\x1b[${rows.length};1H`,++seq);return;
    }
    const composer=draft?wrap(draft):['❯ \x1b[2mTry "fix typecheck errors"\x1b[0m'];
    // 「esc to interrupt」 only over an empty composer; the level mark at start, and with a request typed during a turn.
    let footer='  ⏵⏵ bypass permissions on (shift+tab to cycle)'+(running&&!draft?' · esc to interrupt':'');
    if(mark||running&&draft){const text=`${MARK[level]} ${level} · /effort`;footer=footer.padEnd(COLS-2-stringWidth(text))+text;}
    const body=[...transcript.slice(-12),...(turns||running?[running?SPINNER:DONE,'']:[]),RULE];
    const rows=[...body,...composer,RULE,...WARNING,footer,''];
    const col=draft?stringWidth(composer.at(-1)!):2;
    screen.write(`\x1b[H\x1b[2J${rows.join('\r\n')}\x1b[${body.length+composer.length};${col+1}H`,++seq);
  };
  const input=(data:string)=>{
    writes.push(data);
    if(confirm){
      // Its Esc is 「No, go back」: the slider again, at the level picked so far.
      if(data==='\x1b')confirm=false;
    }else if(slider){
      if(data==='\x1b[D')level=levels[Math.max(0,levels.indexOf(level)-1)]!;
      else if(data==='\x1b[C')level=levels[Math.min(levels.length-1,levels.indexOf(level)+1)]!;
      else if(data==='s'&&options.confirm)confirm=true;
      else if(data==='s'){slider=false;mark=true;transcript.push('❯ /effort',`  ⎿  Set effort level to ${level} (this session only): …`,'');if(stash!==null){draft=stash;stash=null;}}
      // A cancel puts the level back where the slider opened.
      else if(data==='\x1b'){slider=false;level=opened;transcript.push('❯ /effort','  ⎿  Cancelled','');}
    }else if(data==='\x13'){
      if(draft){stash=draft;draft='';}else if(stash!==null){draft=stash;stash=null;}
    }else if(data==='\x15'){draft='';if(options.startsOnClear)running=true;}
    else if(data==='/effort\r'){slider=true;draft='';opened=level;}
    else if(data==='\r'){
      sent.push({draft,level,queued:running});
      transcript.push('❯ '+draft,...(running?['  ⎿  Queued · ctrl+x ctrl+s to send now']:[]),'');
      draft='';turns++;running=true;
    }else draft+=data;
    render();
  };
  const notices:string[]=[],statuses:string[]=[];
  const host=new ExternalCliEffort({agent:'claude',claudeSessionPicker:true,codexDefaultKeys:false,mode:()=>'auto',allowed:()=>true,
    // The PTY never falls silent for a second where a background task or a status line repaints: that must not matter.
    active:()=>true,idle:()=>options.idle??false,write:input,sleep:async()=>{},
    notice:m=>notices.push(m),status:m=>statuses.push(m),read:()=>screen.plainRows(),paste:async text=>{input(text);}});
  render();
  return {screen,host,sent,writes,notices,statuses,transcript,
    type:(text:string)=>{draft=text;render();},finish:()=>{running=false;mark=false;render();},
    set(model:string){transcript.push('❯ /model',`  ⎿  Set model to ${model} for this session only`,'');mark=false;render();}};
}

test('Claude 2.1.333: a short request is sized from the footer mark and sent once — with no second of PTY silence asked for',async()=>{
  const c=claude2333();
  try{
    c.host.observe(await c.screen.plainRows());
    c.type('오타만 확인: ok');await c.host.enter();
    expect(c.writes).toEqual(['\x15','/effort\r','\x1b[D','s','오타만 확인: ok','\r']);
    expect(c.sent).toEqual([{draft:'오타만 확인: ok',level:'low',queued:false}]);
    expect(c.notices).toEqual(['에포트 자동 조절 · Fable 5.2 · medium → low · 이 세션에 적용됨']);
  }finally{c.screen.dispose();}
});

test('Claude 2.1.333: Enter while a turn runs is Claude\'s own queue — nothing is cleared or held, the request goes out once, and the person is told',async()=>{
  const c=claude2333({level:'low',running:true});
  try{
    c.host.observe(await c.screen.plainRows());
    c.type('보안 리뷰: ok 라고만 답해');
    const frame=await c.screen.plainRows();
    // The pane as captured: the spinner row above, the level mark instead of 「esc to interrupt」 below.
    expect(frame!.rows).toContain(SPINNER);
    expect(frame!.rows.some(row=>/bypass permissions on \(shift\+tab to cycle\)\s+○ low · \/effort$/.test(row))).toBe(true);
    expect(frame!.rows.some(row=>row.includes('esc to interrupt'))).toBe(false);
    expect(claudeTurnRunning(frame)).toBe(true);
    await c.host.enter();
    expect(c.writes).toEqual(['\r']);
    expect(c.sent).toEqual([{draft:'보안 리뷰: ok 라고만 답해',level:'low',queued:true}]);
    expect(c.statuses).toEqual(['에포트 자동 · 응답이 진행 중이라 low 그대로 보냈습니다 (요청 판정 high)']);
    expect(c.notices).toEqual([]);
  }finally{c.screen.dispose();}
});

test('Claude 2.1.333: a two-row request during a running turn is not stashed either',async()=>{
  const c=claude2333({level:'low',running:true});
  try{
    c.host.observe(await c.screen.plainRows());
    const words='README 한 줄의 설계 리뷰를 아주 짧게 해줘. 다른 설명은 붙이지 말고 그냥 ok 라고만 답해도 돼. 정말로 그냥 ok 라고만 짧게 한 단어로 답해줘';
    c.type(words);await c.host.enter();
    expect(c.writes).toEqual(['\r']);
    expect(c.sent).toEqual([{draft:words,level:'low',queued:true}]);
    expect(c.statuses[0]).toContain('응답이 진행 중이라');
  }finally{c.screen.dispose();}
});

test('Claude 2.1.333: after a finished turn the footer shows no level — the one last seen is used, and a two-row request with an image moves through the stash',async()=>{
  const c=claude2333({level:'low'});
  try{
    c.host.observe(await c.screen.plainRows());
    c.type('오타만 확인: ok');await c.host.enter(); // already low: unchanged
    c.finish();
    const idle=await c.screen.plainRows();
    expect(idle!.rows).toContain(DONE);
    expect(idle!.rows.some(row=>row.includes('· /effort'))).toBe(false);
    expect(claudeTurnRunning(idle)).toBe(false);
    const words='[Image #1] 이 그림 색을 한 단어로만 답해줘. 설계 검토 관점은 필요 없지만 일부러 길게 써서 두 줄로 접히게 만든 요청이야 정말로 한 단어만';
    c.type(words);await c.host.enter();
    expect(c.writes.slice(1)).toEqual(['\x13','/effort\r','\x1b[C','\x1b[C','s','\r']);
    expect(c.sent[1]).toEqual({draft:words,level:'high',queued:false});
    expect(c.statuses).toEqual(['에포트 자동 · low 유지']);
    expect(c.notices).toEqual(['에포트 자동 조절 · Fable 5.2 · low → high · 이 세션에 적용됨']);
  }finally{c.screen.dispose();}
});

test('Claude 2.1.333: after `/model` → Fable 5.2 for this session the level still changes, on a slider with 「The default effort for this model」, and no model picker is opened',async()=>{
  const c=claude2333({defaultRow:true});
  try{
    c.host.observe(await c.screen.plainRows());
    c.set('Fable 5.2');
    c.host.observe(await c.screen.plainRows());
    c.type('오타만 확인: ok');await c.host.enter();
    expect(c.writes).toEqual(['\x15','/effort\r','\x1b[D','s','오타만 확인: ok','\r']);
    expect(c.writes.some(data=>data.includes('/model'))).toBe(false);
    expect(c.sent).toEqual([{draft:'오타만 확인: ok',level:'low',queued:false}]);
    // A request that needs the level in force says so instead of saying nothing.
    c.finish();c.type('이름만 바꿔줘: ok');await c.host.enter();
    expect(c.writes.slice(6)).toEqual(['\r']);
    expect(c.statuses).toEqual(['에포트 자동 · low 유지']);
  }finally{c.screen.dispose();}
});

test('Claude 2.1.333: a turn that starts after the request was cleared leaves the control unused — the request is put back and sent once, unchanged',async()=>{
  const c=claude2333({startsOnClear:true});
  try{
    c.host.observe(await c.screen.plainRows());
    c.type('보안 설계 검토');await c.host.enter();
    // Cleared, never ready for `/effort` (two seconds), put back, sent: before, the Enter was dropped here.
    expect(c.writes).toEqual(['\x15','보안 설계 검토','\r']);
    expect(c.sent).toEqual([{draft:'보안 설계 검토',level:'medium',queued:true}]);
    expect(c.statuses).toEqual(['에포트 자동 · 단계를 바꾸지 못해 medium 그대로 보냈습니다 (요청 판정 high)']);
    expect(c.notices).toEqual([]);
  }finally{c.screen.dispose();}
},15000);

test('Claude 2.1.333: only the live spinner row and the footer say a turn is running',()=>{
  const frame=(above:string[],footer:string,composer='❯ ')=>{
    const rows=[...above,RULE,composer,RULE,...WARNING,footer,''];
    return {rows,cursorRow:above.length+1,cursorCol:2};
  };
  const footer='  ⏵⏵ bypass permissions on (shift+tab to cycle)';
  expect(claudeTurnRunning(frame(['⏺ ok','',DONE,''],footer))).toBe(false);
  expect(claudeTurnRunning(frame(['⏺ ok','','✻ Worked for 26s · done 오전 10:01',''],footer))).toBe(false);
  expect(claudeTurnRunning(frame(['❯ 안녕','','✢ Burrowing…',''],footer+' · esc to interrupt'))).toBe(true);
  // A request typed during the turn hides 「esc to interrupt」: the spinner row alone says it.
  expect(claudeTurnRunning(frame(['',SPINNER,''],footer+'                 ○ low · /effort','❯ 보안 리뷰'))).toBe(true);
  // A tip row may sit under the spinner (captured: 「⎿  Tip: Use /voice for push-to-talk dictation」).
  expect(claudeTurnRunning(frame(['❯ /effort','','· Shenaniganing…','  ⎿  Tip: Use /voice for push-to-talk dictation',''],footer))).toBe(true);
  // …and the tip may wrap onto a second row (captured, with a request typed: no 「esc to interrupt」 anywhere).
  expect(claudeTurnRunning(frame(['  ok 한 단어로만 답하면 돼','','✽ Transmuting… (3s · ↓ 31 tokens · thinking with high effort)',
    '  ⎿  Tip: Run /ultrareview for a cloud-based multi-agent review that finds and verifies bugs in your',
    '     branch — 3 free reviews left',''],footer,'❯\u00a0오타만 확인: ok'))).toBe(true);
  // A slash command's receipt, wrapped the same way, is not a spinner.
  expect(claudeTurnRunning(frame(['❯ /effort','  ⎿  Set effort level to high (this session only): Comprehensive implementation with extensive',
    '     testing and documentation',''],footer))).toBe(false);
  // An answer that quotes the words, or ends with an ellipsis, is not a running turn.
  expect(claudeTurnRunning(frame(['⏺ 「esc to interrupt」 라고 표시됩니다','',DONE,''],footer))).toBe(false);
  expect(claudeTurnRunning(frame(['⏺ Thinking…','  그 다음은…',''],footer))).toBe(false);
  expect(claudeTurnRunning(null)).toBe(false);
});

test('the host notice is drawn on the last row with the cursor saved, taken off before every chunk of CLI output and put back after it',()=>{
  const out:string[]=[];let now=1000;
  const line=new TerminalStatusLine({write:data=>out.push(data),rows:()=>32,cols:()=>100,now:()=>now});
  line.show('AgentsToZ · 에포트 자동 · high 유지',6000);
  expect(out).toEqual(['\x1b7\x1b[32;1H\x1b[0m\x1b[2K\x1b[2m AgentsToZ · 에포트 자동 · high 유지\x1b[0m\x1b8']);
  // No line feed, no move that is not undone: the CLI's relative drawing is not shifted.
  expect(out[0]).not.toMatch(/[\r\n]/);
  out.length=0;
  line.before();
  expect(out).toEqual(['\x1b7\x1b[32;1H\x1b[0m\x1b[2K\x1b8']);
  line.after(new TextEncoder().encode('\x1b[2C\x1b[6Asay\r\r\n'));
  expect(out[1]).toContain('에포트 자동 · high 유지');
  // A chunk that ends inside an escape sequence or a Hangul syllable: nothing is written until the stream is whole again.
  out.length=0;
  line.before();line.after(new TextEncoder().encode('ok\x1b[38;5'));
  expect(out).toHaveLength(1);
  line.before();line.after(new TextEncoder().encode(';102m').subarray(0));
  expect(out).toHaveLength(2);
  expect(out[1]).toContain('high 유지');
  out.length=0;
  const hangul=new TextEncoder().encode('안');
  line.before();line.after(hangul.subarray(0,2));
  expect(out).toHaveLength(1);
  line.before();line.after(hangul.subarray(2));
  expect(out).toHaveLength(2);
  // An OSC title the CLI is still writing is a sequence too.
  out.length=0;
  line.before();line.after(new TextEncoder().encode('\x1b]0;✳ 오타'));
  line.before();line.after(new TextEncoder().encode(' 확인\x07'));
  expect(out).toHaveLength(2);
  // After its time it is taken off and stays off.
  out.length=0;now+=7000;
  line.tick();
  expect(out).toEqual(['\x1b7\x1b[32;1H\x1b[0m\x1b[2K\x1b8']);
  expect(line.active).toBe(false);
  line.before();line.after(new TextEncoder().encode('x'));
  expect(out).toHaveLength(1);
});

test('the host notice is cut to the terminal width and never drawn on a terminal too small for it',()=>{
  const out:string[]=[];
  const line=new TerminalStatusLine({write:data=>out.push(data),rows:()=>32,cols:()=>40,now:()=>0});
  line.show('AgentsToZ · 에포트 자동 · 응답이 진행 중이라 low 그대로 보냈습니다 (요청 판정 high)',6000);
  const text=/\x1b\[2m(.*)\x1b\[0m\x1b8$/.exec(out[0]!)![1]!;
  expect(stringWidth(text)).toBeLessThanOrEqual(39);
  expect(text.endsWith('…')).toBe(true);
  const small:string[]=[];
  new TerminalStatusLine({write:data=>small.push(data),rows:()=>4,cols:()=>100,now:()=>0}).show('x',1000);
  expect(small).toEqual([]);
});

/**
 * Declining 2.1.337's 「Change effort level?」 repeated at every Enter of a warm conversation: `/effort⏎`, the arrow, `s` and
 * two Esc each time, for a level that never moved (desk-fix review, 2026-12-07). The terminal host now remembers the decline
 * for the model on screen, as a Workroom does: the next Enter types nothing into the CLI's own controls.
 */
test('Claude 2.1.337 under the terminal host: a declined 「Change effort level?」 is declined with Esc only, then not asked again for that model',async()=>{
  const c=claude2333({confirm:true});
  try{
    c.host.observe(await c.screen.plainRows());
    c.type('오타만 확인: ok');await c.host.enter();
    expect(c.writes).toEqual(['\x15','/effort\r','\x1b[D','s','\x1b','\x1b','오타만 확인: ok','\r']);
    expect(c.writes).not.toContain('\r'.repeat(2));
    expect(c.sent).toEqual([{draft:'오타만 확인: ok',level:'medium',queued:false}]);
    c.finish();
    const before=c.writes.length;
    c.type('오타만 다시 확인: ok');await c.host.enter();
    expect(c.writes.slice(before).filter(w=>w==='/effort\r'||w==='s'||w==='\x1b')).toEqual([]);
    expect(c.sent.at(-1)).toEqual({draft:'오타만 다시 확인: ok',level:'medium',queued:false});
  }finally{c.screen.dispose();}
});
