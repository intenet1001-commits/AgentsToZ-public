import {afterEach,expect,test} from 'bun:test';
import {stringWidth} from 'bun';
import {chmodSync,lstatSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {AiTerminalScreen} from '../src/aiTerminalScreen';
import {ExternalCliEffort} from '../src/externalCliEffort';
import {MODEL_AUTO_DEFAULT,WORKROOM_MODEL_AUTO_SETTING_FILE,createWorkroomModelAutoSetting,handleModelAutoRequest,modelAutoOn} from '../src/workroomModelAutoSetting';
import {MODEL_AUTO_PATH,normalizeModelAutoView} from '../src/workroomModelAutoProtocol';

const dirs:string[]=[];
afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
const temp=()=>{const dir=mkdtempSync(join(tmpdir(),'atz-model-auto-'));dirs.push(dir);return dir;};

test('「모델 자동」 is ON when this Mac never chose (owner 2026-12-21), and a saved off is kept',()=>{
  const dir=temp(),store=createWorkroomModelAutoSetting(dir);
  expect(MODEL_AUTO_DEFAULT).toBe('on');
  expect(store.getMode()).toBe('on');
  expect(modelAutoOn(store)).toBe(true);
  expect(store.setMode('off')).toBe('off');
  expect(store.getMode()).toBe('off');
  expect(createWorkroomModelAutoSetting(dir).get()).toBe(false);
  expect(store.setMode('on')).toBe('on');
  expect(store.get()).toBe(true);
});

test('「모델 자동」 is OFF when the file is damaged, too large, of another version or not a regular file',()=>{
  const dir=temp(),store=createWorkroomModelAutoSetting(dir),path=join(dir,WORKROOM_MODEL_AUTO_SETTING_FILE);
  for(const body of ['{', '{"version":2,"mode":"on"}', '{"version":1,"mode":"yes"}', '{"version":1,"auto":true}', JSON.stringify({version:1,mode:'on',pad:'x'.repeat(5000)})]){
    writeFileSync(path,body);expect(store.get()).toBe(false);
  }
  rmSync(path);const real=join(dir,'real.json');writeFileSync(real,'{"version":1,"mode":"on"}');symlinkSync(real,path);
  expect(store.get()).toBe(false);
  expect(modelAutoOn({get:()=>{throw Error('unreadable');}})).toBe(false);
  expect(modelAutoOn(undefined)).toBe(false);
});

test('「모델 자동」 is written 0600 by rename, and the route reads, sets and refuses anything else',()=>{
  const dir=temp(),store=createWorkroomModelAutoSetting(dir),path=join(dir,WORKROOM_MODEL_AUTO_SETTING_FILE);
  expect(handleModelAutoRequest({},store)).toEqual({mode:'on',default:'on'});
  expect(handleModelAutoRequest({mode:'on'},store)).toEqual({mode:'on',default:'on'});
  expect(lstatSync(path).mode&0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(path,'utf8'))).toMatchObject({version:1,mode:'on'});
  expect(store.get()).toBe(true);
  chmodSync(path,0o644);
  expect(handleModelAutoRequest({mode:'off'},store).mode).toBe('off');
  expect(lstatSync(path).mode&0o777).toBe(0o600);
  for(const bad of [null,[],'on',{mode:'auto'},{mode:'on',extra:1},{set:true}])expect(()=>handleModelAutoRequest(bad,store)).toThrow('모델 자동 요청');
  expect(store.getMode()).toBe('off');
  expect(MODEL_AUTO_PATH).toBe('/api/agent-runtime/model-auto');
  expect(normalizeModelAutoView({mode:'on',default:'on'})).toBe('on');
  expect(normalizeModelAutoView({mode:'auto'})).toBeNull();
});

/**
 * Captured live on 2026-12-01 (isolated tmux socket, 110×34, Claude Code 2.1.333, the owner's default Opus 5.5 / high,
 * this checkout's terminal host with an empty throwaway APP_DATA_DIR). START is the pane before typing; TYPED is the pane with
 * 「오타만 확인: ok」 in the composer (the footer shows no level then). Before this change the same request moved the session
 * to Sonnet 5.5 (「Set model to Sonnet 5.5 for this session only with low effort」); with 「모델 자동」 off it stays on Opus 5.5.
 */
const COLS=110,RULE='─'.repeat(COLS);
const HEAD=[' ▐▛███▛█   Claude Code v2.1.333','▝▜██████▀  Opus 5.5 with high effort · Claude Ultra',' ▝▝   ▝▝   /…/e7ddc8bc-a79a-449f-b672-936d38bf7482/scratchpad/live/proj','',
  '⚠ Agent descriptions are over the 15.0k-token limit (~19.4k tokens) · ask Claude to trim agent descriptions in','  .claude/agents/',''];
const FOOTER='  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents';

function capturedClaude(modelAuto:boolean|undefined){
  const screen=new AiTerminalScreen(COLS,34),levels=['low','medium','high','xhigh','max'];
  let level='high',model='Opus 5.5',draft='',view:'rest'|'slider'|'picker'='rest',index=1,seq=0,mark=true;
  const transcript:string[]=[],writes:string[]=[],sent:{draft:string;model:string;level:string}[]=[];
  const render=()=>{
    if(view==='slider'){
      const at=levels.indexOf(level)*9,track='─'.repeat(at)+'▲'+'─'.repeat(41-at);
      const rows=[...HEAD,'❯ /effort','',RULE,'  Effort','','                   Faster                             Smarter',
        `                   ${track}      Ultracode  off`,'                   low     medium     high     xhigh      max      Tab to toggle','','',
        '  ←/→ to adjust · s to use this session only · Enter to save · Esc to cancel'];
      screen.write(`\x1b[H\x1b[2J${rows.join('\r\n')}\x1b[${rows.length};1H`,++seq);return;
    }
    if(view==='picker'){
      const rows=['  Select model','    1. Default (recommended)  Opus 5.5 · Common default',
        `  ${index===1?'❯':' '} 2. Opus ${model==='Opus 5.5'?'✔ ':''} Opus 5.5 · Large tasks`,
        `  ${index===2?'❯':' '} 3. Sonnet ${model==='Sonnet 5.5'?'✔ ':''} Sonnet 5.5 · Routine tasks`,
        `  ◐ ${level} effort (default) ←/→ to adjust`,'  s to use this session only · Enter to save · Esc to cancel'];
      screen.write(`\x1b[H\x1b[2J${rows.join('\r\n')}`,++seq);return;
    }
    const composer=draft?'❯ '+draft:'❯ \x1b[2mTry "how do I log an error?"\x1b[0m';
    let footer=FOOTER;
    if(mark&&!draft){const text=`${level==='low'?'○':'●'} ${level} · /effort`;footer=footer.padEnd(COLS-2-stringWidth(text))+text;}
    const body=[...HEAD,...transcript.slice(-8),RULE];
    const rows=[...body,composer,RULE,footer];
    screen.write(`\x1b[H\x1b[2J${rows.join('\r\n')}\x1b[${body.length+1};${(draft?stringWidth(composer):2)+1}H`,++seq);
  };
  const input=(data:string)=>{
    writes.push(data);
    if(view==='slider'){
      if(data==='\x1b[D')level=levels[Math.max(0,levels.indexOf(level)-1)]!;
      else if(data==='\x1b[C')level=levels[Math.min(4,levels.indexOf(level)+1)]!;
      else if(data==='s'){view='rest';transcript.push('❯ /effort',`  ⎿  Set effort level to ${level} (this session only): Quick, straightforward implementation with minimal overhead`,'');}
    }else if(view==='picker'){
      if(data==='\x1b[B')index=Math.min(2,index+1);
      else if(data==='\x1b[A')index=Math.max(0,index-1);
      else if(data==='\x1b[D')level=levels[Math.max(0,levels.indexOf(level)-1)]!;
      else if(data==='\x1b[C')level=levels[Math.min(4,levels.indexOf(level)+1)]!;
      else if(data==='s'){model=index===2?'Sonnet 5.5':'Opus 5.5';view='rest';transcript.push('❯ /model',`  ⎿  Set model to ${model} for this session only with ${level} effort`,'');}
    }else if(data==='\x15')draft='';
    else if(data==='/effort\r'){view='slider';draft='';}
    else if(data==='\r'){if(draft==='/model'){view='picker';draft='';index=1;}else{sent.push({draft,model,level});transcript.push('❯ '+draft,'');draft='';mark=false;}}
    else draft+=data;
    render();
  };
  const notices:string[]=[],statuses:string[]=[];
  const host=new ExternalCliEffort({agent:'claude',claudeSessionPicker:true,codexDefaultKeys:false,mode:()=>'auto',
    ...(modelAuto===undefined?{}:{modelAuto:()=>modelAuto}),allowed:()=>true,active:()=>true,idle:()=>true,write:input,sleep:async()=>{},
    notice:m=>notices.push(m),status:m=>statuses.push(m),read:()=>screen.plainRows(),paste:async text=>{input(text);}});
  render();
  return {screen,host,writes,sent,notices,type:(text:string)=>{draft=text;render();}};
}

test.each([undefined,false])('captured Claude 2.1.333 pane, 「모델 자동」 %p: a typo request on Opus 5.5 / high changes only the effort — no `/model`',async modelAuto=>{
  const c=capturedClaude(modelAuto);
  try{
    c.host.observe(await c.screen.plainRows());
    c.type('오타만 확인: ok');await c.host.enter();
    expect(c.writes.includes('/model')).toBe(false);
    expect(c.writes).toEqual(['\x15','/effort\r','\x1b[D','\x1b[D','s','오타만 확인: ok','\r']);
    expect(c.sent).toEqual([{draft:'오타만 확인: ok',model:'Opus 5.5',level:'low'}]);
    expect(c.notices).toEqual(['에포트 자동 조절 · Opus 5.5 · high → low · 이 세션에 적용됨']);
  }finally{c.screen.dispose();}
});

test('captured Claude 2.1.333 pane, 「모델 자동」 on: the same request goes to the session-only Sonnet 5.5 pick, then out once',async()=>{
  const c=capturedClaude(true);
  try{
    c.host.observe(await c.screen.plainRows());
    c.type('오타만 확인: ok');await c.host.enter();
    expect(c.writes.slice(1,3)).toEqual(['/model','\r']);
    expect(c.writes).toContain('s');
    expect(c.writes.some(w=>/^\/(effort|model)\s+\S/.test(w))).toBe(false);
    expect(c.sent).toEqual([{draft:'오타만 확인: ok',model:'Sonnet 5.5',level:'low'}]);
    expect(c.notices).toEqual(['모델·에포트 자동 조절 · Opus 5.5 / high → Sonnet 5.5 / low · 이 세션의 다음 요청부터']);
  }finally{c.screen.dispose();}
});

test('「모델 자동」 copy: every language has its own text, and the Workroom option reads it through i18n',async()=>{
  const {translations,APP_LANGUAGES}=await import('../src/i18n');
  const keys=['modelAutoTitle','modelAutoOff','modelAutoOn','modelAutoHelp','modelAutoWorkroomLabel','modelAutoWorkroomHelp'] as const;
  for(const {id} of APP_LANGUAGES)for(const key of keys)expect((translations as any)[id][key]?.length).toBeGreaterThan(0);
  // zh-CN once carried the Japanese strings.
  for(const key of keys)expect(translations['zh-CN'][key]).not.toBe(translations.ja[key]);
  const source=readFileSync(join(import.meta.dir,'..','src','ModelAutoControls.tsx'),'utf8');
  const option=source.slice(source.indexOf('export function WorkroomModelAutoOption'));
  expect(option).toContain("t(shown,'modelAutoWorkroomLabel')");
  expect(option).not.toMatch(/[가-힣]/);
});

/**
 * The model path has the same short-screen hole as journey ⑥'s slider: its picker was closed only when its 「Select model」
 * title was on screen. On a 10-row Workroom the title goes above the screen, and there Enter would save the default for new
 * sessions. Picker shape: Claude's /model list, title scrolled off (not measured live at this size).
 */
test('a /model picker whose title is above the screen is closed with Esc and never Enter',async()=>{
  const {configureWorkroomModel}=await import('../src/workroomModelSelection');
  const rule='─'.repeat(79);
  let state:'idle'|'draft'|'picker'='idle';
  const writes:string[]=[];
  const idle={rows:['◐ high · /effort','',rule,'❯ ',rule,'  ⏸ manual mode on','','','',''],cursorRow:3,cursorCol:2,alternate:false};
  const draft={rows:['','',rule,'❯ /model',rule,'','','','',''],cursorRow:3,cursorCol:8,alternate:false};
  const picker={rows:['  ❯ 1. Default (recommended) ✔  Opus 5.5 · Most capable','    2. Sonnet                   Sonnet 5.5 · Everyday tasks',
    '    3. Haiku                    Haiku 5.5 · Fastest','','  ◉ high effort ← → to adjust','','  Enter to confirm · s for this session only · Esc to exit','','',''],cursorRow:9,cursorCol:0,alternate:false};
  await expect(configureWorkroomModel({agent:'claude',level:'low',current:'high',claudeSessionPicker:true,codexDefaultKeys:false,
    read:async()=>state==='idle'?idle:state==='draft'?draft:picker,
    write:d=>{writes.push(d);if(d==='/model')state='draft';else if(d==='\r'&&state==='draft')state='picker';else if(d==='\x1b')state='idle';},
    active:()=>true,idle:()=>true,timeoutMs:3000,sleep:async()=>{}},{model:'Sonnet 5.5',modelId:'claude-sonnet-5-5'},{expectedModel:'Opus 5.5'})).rejects.toThrow();
  expect(writes).toEqual(['/model','\r','\x1b']);
  expect(state).toBe('idle');
});

/**
 * Like the effort slider, Claude empties its composer on `/model⏎` and draws the picker a moment later. Read in that gap the
 * back-out took the screen for clean and sent no Esc (desk-fix review, 2026-12-07); with 「자동」 turned off at that Enter the
 * picker stayed open under the next request.
 */
test('a /model picker drawn a moment after its Enter is still closed with Esc, after the change was turned off at that Enter',async()=>{
  const {configureWorkroomModel}=await import('../src/workroomModelSelection');
  const rule='─'.repeat(79);
  let state:'idle'|'draft'|'picker'='idle',active=true,pickerReads=0;
  const writes:string[]=[];
  const idle={rows:['◐ high · /effort','',rule,'❯ ',rule,'  ⏸ manual mode on','','','',''],cursorRow:3,cursorCol:2,alternate:false};
  const draft={rows:['','',rule,'❯ /model',rule,'','','','',''],cursorRow:3,cursorCol:8,alternate:false};
  const picker={rows:['  ❯ 1. Default (recommended) ✔  Opus 5.5 · Most capable','    2. Sonnet                   Sonnet 5.5 · Everyday tasks',
    '    3. Haiku                    Haiku 5.5 · Fastest','','  ◉ high effort ← → to adjust','','  Enter to confirm · s for this session only · Esc to exit','','',''],cursorRow:9,cursorCol:0,alternate:false};
  await expect(configureWorkroomModel({agent:'claude',level:'low',current:'high',claudeSessionPicker:true,codexDefaultKeys:false,
    read:async()=>state==='idle'?idle:state==='draft'?draft:++pickerReads<3?idle:picker,
    write:d=>{if(!active)throw Error('gated');writes.push(d);if(d==='/model')state='draft';else if(d==='\r'&&state==='draft'){state='picker';active=false;}},
    escape:async()=>{writes.push('\x1b');state='idle';},
    active:()=>active,idle:()=>true,timeoutMs:3000,sleep:async()=>{}},{model:'Sonnet 5.5',modelId:'claude-sonnet-5-5'},{expectedModel:'Opus 5.5'})).rejects.toThrow();
  expect(writes).toEqual(['/model','\r','\x1b']);
  expect(state).toBe('idle');
});

/**
 * The model back-out took any highlighted numbered row (「❯ 1.」) or any 「Esc to …」 footer with no composer below for its
 * own picker (desk-fix review, 2026-12-07). A Claude permission prompt has both — 「❯ 1. Yes」 and 「Esc to cancel」 — and
 * its Esc denies it, so a question that is not ours on screen during a back-out got up to three Esc. Only the model
 * picker's own shape counts now: its title, 「Switch model?」 or its 「Yes, switch to …」 row, its effort row, or its
 * session-only footer. Prompt shape: Claude's Bash permission dialog (not measured at this size).
 */
test('a permission prompt on screen while a /model change backs out is never sent Esc',async()=>{
  const {configureWorkroomModel}=await import('../src/workroomModelSelection');
  const rule='─'.repeat(79);
  let state:'idle'|'draft'|'question'='idle',active=true;
  const writes:string[]=[];
  const idle={rows:['◐ high · /effort','',rule,'❯ ',rule,'  ⏸ manual mode on','','','',''],cursorRow:3,cursorCol:2,alternate:false};
  const draft={rows:['','',rule,'❯ /model',rule,'','','','',''],cursorRow:3,cursorCol:8,alternate:false};
  const question={rows:['  Bash command','','    rm -rf build','','  Do you want to proceed?','  ❯ 1. Yes',
    "    2. Yes, and don't ask again for rm commands in this project",'    3. No, and tell Claude what to do differently (esc)','',
    '  Esc to cancel · Tab to amend'],cursorRow:5,cursorCol:2,alternate:false};
  await expect(configureWorkroomModel({agent:'claude',level:'low',current:'high',claudeSessionPicker:true,codexDefaultKeys:false,
    read:async()=>state==='idle'?idle:state==='draft'?draft:question,
    write:d=>{if(!active)throw Error('gated');writes.push(d);if(d==='/model')state='draft';else if(d==='\r'&&state==='draft'){state='question';active=false;}},
    escape:async()=>{writes.push('\x1b');},
    active:()=>active,idle:()=>true,timeoutMs:3000,sleep:async()=>{}},{model:'Sonnet 5.5',modelId:'claude-sonnet-5-5'},{expectedModel:'Opus 5.5'})).rejects.toThrow();
  expect(writes).toEqual(['/model','\r']);
});

test('the clipped /model picker and its clipped 「Switch model?」 are still closed with Esc by their own rows',async()=>{
  const {configureWorkroomModel}=await import('../src/workroomModelSelection');
  const rule='─'.repeat(79);
  const idle={rows:['◐ high · /effort','',rule,'❯ ',rule,'  ⏸ manual mode on','','','',''],cursorRow:3,cursorCol:2,alternate:false};
  const draft={rows:['','',rule,'❯ /model',rule,'','','','',''],cursorRow:3,cursorCol:8,alternate:false};
  // 「Switch model?」 whose title and cache sentence went above a ten-row screen: its Yes row says what it is.
  const confirm={rows:['','','','','  ❯ 1. Yes, switch to Sonnet 5.5','    2. No, go back','','  Enter to confirm · Esc to cancel','',''],cursorRow:4,cursorCol:2,alternate:false};
  // The list whose title is above the screen and whose rows are cut: only its session-only footer is left.
  const footer={rows:['','','','','','','','','  Enter to confirm · s for this session only · Esc to exit',''],cursorRow:9,cursorCol:0,alternate:false};
  for(const shown of [confirm,footer]){
    let state:'idle'|'draft'|'shown'='idle',active=true;
    const writes:string[]=[];
    await expect(configureWorkroomModel({agent:'claude',level:'low',current:'high',claudeSessionPicker:true,codexDefaultKeys:false,
      read:async()=>state==='idle'?idle:state==='draft'?draft:shown,
      write:d=>{if(!active)throw Error('gated');writes.push(d);if(d==='/model')state='draft';else if(d==='\r'&&state==='draft'){state='shown';active=false;}},
      escape:async()=>{writes.push('\x1b');state='idle';},
      active:()=>active,idle:()=>true,timeoutMs:3000,sleep:async()=>{}},{model:'Sonnet 5.5',modelId:'claude-sonnet-5-5'},{expectedModel:'Opus 5.5'})).rejects.toThrow();
    expect(writes).toEqual(['/model','\r','\x1b']);
  }
});
