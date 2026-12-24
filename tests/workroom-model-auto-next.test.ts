import {expect,test} from 'bun:test';
import {stringWidth} from 'bun';
import {codexAutomaticSibling,codexShownModelSlug} from '../src/codexEffortModel';
import {ExternalCliEffort} from '../src/externalCliEffort';
import {cliInfoFromScreen,codexRaiseModelFromScreen,codexStatusEffortFromScreen,nativeModelFromScreen} from '../src/workroomCliCommands';
import {claudeSwitchPromptOpen,configureWorkroomModel} from '../src/workroomModelSelection';
import type {EffortFrame,EffortRuntimeControl} from '../src/workroomEffortRuntime';

const DOWN='\x1b[B',UP='\x1b[A',ESC='\x1b',ENTER='\r';

/*
 * Claude Code 2.1.333, isolated tmux (own socket, throwaway cwd), 2026-12-01: after a turn on Sonnet 5.5, `/model` → Opus 5.5
 * → `s` asked this. Rows copied from `tmux capture-pane`; the cursor sat at column 2 of the 「❯ 1.」 row.
 */
const CONFIRM_60=['  .claude/agents/','','❯ reply ok only','','⏺ ok','','✻ Crunched for 25s · done 오후 1:03','','❯ /model',
  '  ⎿  Set model to Sonnet 5.5 for this session only','','❯ reply ok only','','⏺ ok','','✻ Worked for 19s · done 오후 1:04','',
  '❯ /model','','────────────────────────────────────────────────────────────','  Switch model?',
  '  Your next response will be slower and use more tokens','','  This conversation is cached for the current model.',
  '  Switching to Opus 5.5 means the full history gets','  re-read.','','  ❯ 1. Yes, switch to Opus 5.5','    2. No, go back','',
  '  Enter to confirm · Esc to cancel',''];
const CONFIRM_60_CURSOR=27;
const RULE_100='─'.repeat(100);
const CONFIRM_100=['','✻ Crunched for 25s · done 오후 1:03','','❯ /model','  ⎿  Set model to Sonnet 5.5 for this session only','',
  '❯ reply ok only','','⏺ ok','','✻ Worked for 19s · done 오후 1:04','','❯ /model','',RULE_100,'  Switch model?',
  '  Your next response will be slower and use more tokens','',
  '  This conversation is cached for the current model. Switching to Opus 5.5 means the full history','  gets re-read.','',
  '  ❯ 1. Yes, switch to Opus 5.5','    2. No, go back','','  Enter to confirm · Esc to cancel','','','','','','',''];
const CONFIRM_100_CURSOR=21;

test('2.1.333 「Switch model?」 is recognised at 100 and at 60 columns (the cache sentence wraps to three rows)',()=>{
  expect(CONFIRM_60[CONFIRM_60_CURSOR]).toContain('Yes, switch to Opus 5.5');
  expect(CONFIRM_100[CONFIRM_100_CURSOR]).toContain('Yes, switch to Opus 5.5');
  expect(claudeSwitchPromptOpen({rows:CONFIRM_60,cursorRow:CONFIRM_60_CURSOR,cursorCol:2,alternate:false})).toBe(true);
  expect(claudeSwitchPromptOpen({rows:CONFIRM_100,cursorRow:CONFIRM_100_CURSOR,cursorCol:2,alternate:false})).toBe(true);
});

test('a 60-column receipt wrapped before 「effort」 still names the model and its level',()=>{
  // Live, same session after the switch back: the wrapped receipt made the next sibling lookup fail.
  const rows=['❯ /model','  ⎿  Set model to Opus 5.5 for this session only with high','     effort','','❯ next','',
    '────────────────────────────────────────────────────────────','❯ ','────────────────────────────────────────────────────────────'];
  expect(cliInfoFromScreen('claude',rows)).toMatchObject({model:'Opus 5.5',effort:'high'});
  expect(cliInfoFromScreen('claude',['  ⎿  Set model to Sonnet 5.5 for this session only with low effort','','❯ '])).toMatchObject({model:'Sonnet 5.5',effort:'low'});
});

/** Claude 2.1.333 as captured: the picker rows of that session, then the 「Switch model?」 screen above at the given width. */
function claude(width:60|100,receipt=(model:string)=>[`  ⎿  Set model to ${model} for this session only with high`,'     effort'],footer='  Enter to confirm · Esc to cancel') {
  const labels=['Default (recommended)','Opus 5.5','Fable 5.2','Sonnet 5.5','Haiku 5.5'];
  let state:'composer'|'picker'|'confirm'='composer',draft='',index=3,model='Sonnet 5.5',history=[`  ⎿  Set model to Sonnet 5.5 for this session only`];
  const writes:string[]=[];
  const rule='─'.repeat(width);
  const read=async():Promise<EffortFrame>=>{
    if(state==='confirm'){
      const rows=(width===60?CONFIRM_60:CONFIRM_100).map(row=>row.trim()==='Enter to confirm · Esc to cancel'?footer:row);
      return {rows,cursorRow:width===60?CONFIRM_60_CURSOR:CONFIRM_100_CURSOR,cursorCol:2,alternate:false};
    }
    if(state==='picker'){
      const rows=['❯ /model','',rule,'  Select model','  Your pick is the default for new sessions. For other models, use --model.','',
        `  ${index===0?'❯':' '} 1.  Default (recommended)  Opus 5.5 · Best for everyday, complex tasks`,
        `  ${index===1?'❯':' '} 2.  Opus 5.5${model==='Opus 5.5'?' ✔ ':'   '}            For complex work and everyday tasks`,
        `  ${index===2?'❯':' '} 3.  Fable 5.2              For your toughest challenges`,
        `  ${index===3?'❯':' '} 4.  Sonnet 5.5${model==='Sonnet 5.5'?' ✔ ':'   '}          Most efficient for simpler tasks`,
        `  ${index===4?'❯':' '} 5.  Haiku 5.5              Fastest for quick answers`,'    ▸   More models','',
        index===1?'  ● High effort ←/→ to adjust':'  ◐ Medium effort (default) ←/→ to adjust','',
        '  s to use this session only · Enter to save · Esc to cancel'];
      return {rows,cursorRow:rows.length-1,cursorCol:2,alternate:false};
    }
    const rows=[...history,"",rule,"❯ "+draft,rule,`  ⏵⏵ auto mode on (shift+tab to cycle)    ${model==="Opus 5.5"?"● high":"◐ medium"} · /effort`];
    return {rows,cursorRow:rows.length-3,cursorCol:2+draft.length,alternate:false};
  };
  const control:EffortRuntimeControl={agent:'claude',level:'high',claudeSessionPicker:true,codexDefaultKeys:false,
    active:()=>true,idle:()=>true,sleep:async()=>{},timeoutMs:60_000,read,
    write(data){
      writes.push(data);
      if(state==='composer'){if(data===ENTER){if(draft!=='/model')throw Error('unexpected Enter');draft='';state='picker';}else draft=data;return;}
      if(state==='picker'){
        if(data===UP)index--;else if(data===DOWN)index++;
        else if(data==='s')state='confirm';
        else if(data===ESC)state='composer';
        else throw Error('unexpected picker key '+JSON.stringify(data));
        return;
      }
      if(data===ENTER){model=labels[index]!;history=[...history,'❯ /model',...receipt(model)];state='composer';}
      else if(data===ESC)state='picker';
      else throw Error('unexpected confirmation key '+JSON.stringify(data));
    }};
  return {control,writes,get model(){return model;}};
}

for(const width of [60,100] as const){
  test(`Sonnet → Opus answers the cache question with 「Yes」 once and proves the switch is session-only (${width} columns)`,async()=>{
    const f=claude(width);
    const result=await configureWorkroomModel(f.control,{model:'Opus 5.5',modelId:'claude-opus-5-5'},{expectedModel:'Sonnet 5.5'});
    expect(result).toMatchObject({previousModel:'Sonnet 5.5',model:'Opus 5.5',effort:'high',cacheReread:true});
    // Never Enter in the picker (that saves a default); `s`, then Enter only on the confirmation's 「Yes」.
    expect(f.writes).toEqual(['/model',ENTER,UP,UP,'s',ENTER]);
  });
}

test('a confirmed switch whose receipt does not say 「for this session only」 is not reported as done',async()=>{
  const f=claude(60,model=>[`  ⎿  Set model to ${model}`]);
  f.control.timeoutMs=200;
  await expect(configureWorkroomModel(f.control,{model:'Opus 5.5',modelId:'claude-opus-5-5'},{expectedModel:'Sonnet 5.5'})).rejects.toThrow();
  expect(f.writes.filter(key=>key===ENTER)).toHaveLength(2);
});

test('Claude Code 2.1.341 confirms the selected session-only switch with its lowercase footer',async()=>{
  const f=claude(100,undefined,'  enter to confirm · esc to cancel');
  f.control.timeoutMs=200;
  const result=await configureWorkroomModel(f.control,{model:'Opus 5.5',modelId:'claude-opus-5-5'},{expectedModel:'Sonnet 5.5'});
  expect(result).toMatchObject({previousModel:'Sonnet 5.5',model:'Opus 5.5',effort:'high',cacheReread:true});
  expect(f.writes).toEqual(['/model',ENTER,UP,UP,'s',ENTER]);
});

// ── Codex 0.170 ───────────────────────────────────────────────────────────────────────────────────────────────────────

const CATALOG=JSON.stringify({models:[
  {slug:'gpt-6.2-sol',display_name:'GPT-6.2-Sol',visibility:'list',supported_reasoning_levels:['low','medium','high','xhigh'].map(effort=>({effort}))},
  {slug:'gpt-6.2-astra',display_name:'GPT-6.2-Astra',visibility:'list',supported_reasoning_levels:['low','medium','high','xhigh'].map(effort=>({effort}))},
  {slug:'gpt-6.1-sol',display_name:'GPT-6.1-Sol',visibility:'list',supported_reasoning_levels:['low','medium','high'].map(effort=>({effort}))},
]});

test('Codex sibling comes from its own catalog, by slug or by the footer display name',()=>{
  expect(codexAutomaticSibling(CATALOG,'GPT-6.2-Sol','high')).toEqual({model:'GPT-6.2-Astra',modelId:'gpt-6.2-astra'});
  expect(codexAutomaticSibling(CATALOG,'gpt-6.2-astra','low')).toEqual({model:'GPT-6.2-Sol',modelId:'gpt-6.2-sol'});
  expect(codexAutomaticSibling(CATALOG,'gpt-6.2-sol','medium')).toBeNull();
  expect(codexAutomaticSibling(CATALOG,'gpt-6.2-astra','high')).toBeNull();
  // No same-generation sibling in the catalog.
  expect(codexAutomaticSibling(CATALOG,'gpt-6.1-sol','high')).toBeNull();
  expect(codexAutomaticSibling(null,'gpt-6.2-sol','high')).toBeNull();
  const twice=JSON.stringify({models:[...JSON.parse(CATALOG).models,{slug:'other',display_name:'GPT-6.2-Sol',visibility:'list'}]});
  expect(codexAutomaticSibling(twice,'GPT-6.2-Sol','high')).toBeNull();
});

test('a visible Codex picker label names exactly one listed catalog slug, or none',()=>{
  // The picker shows 「GPT-6.2 Sol」; the catalog's display name is 「GPT-6.2-Sol」.
  expect(codexShownModelSlug(CATALOG,'GPT-6.2 Sol')).toBe('gpt-6.2-sol');
  expect(codexShownModelSlug(CATALOG,'GPT-6.2-Astra')).toBe('gpt-6.2-astra');
  expect(codexShownModelSlug(CATALOG,'gpt-6.1-sol')).toBe('gpt-6.1-sol');
  expect(codexShownModelSlug(CATALOG,'GPT-6.2')).toBeNull();
  expect(codexShownModelSlug(CATALOG,'')).toBeNull();
  expect(codexShownModelSlug(null,'GPT-6.2 Sol')).toBeNull();
  const twice=JSON.stringify({models:[...JSON.parse(CATALOG).models,{slug:'other',display_name:'GPT 6.2 Sol',visibility:'list'}]});
  expect(codexShownModelSlug(twice,'GPT-6.2 Sol')).toBeNull();
});

/**
 * Codex 0.170 as captured (isolated CODEX_HOME, 2026-12-01). `Enter` in the reasoning list is 「enter default」 — it wrote
 * `model`/`model_reasoning_effort` into config.toml there — so this fake records it as a saved default.
 */
function codex(opts:{session?:boolean;draft?:string;level?:string;clipTitle?:boolean;spaced?:boolean;receipt?:string}={}) {
  const MODELS=[['GPT-6.2-Sol','gpt-6.2-sol','Fast, go-to model for coding and everyday work.'],
    ['GPT-6.2-Astra','gpt-6.2-astra','Our most capable model for complex coding and professional work.'],
    ['GPT-6.1 Terra','gpt-6.1-terra','Efficient model that excels at visual understanding and computer use.']];
  if(opts.spaced)for(const row of MODELS)row[0]=row[0]!.replace(/-(Sol|Astra)$/,' $1');
  const LEVELS=['Low','Medium','High','Extra high','More reasoning…'];
  let state:'composer'|'models'|'levels'='composer',draft=opts.draft??'',model=0,effort=opts.level??'medium',list=0,levels=0,savedDefaults=0;
  const history:string[]=['  /review - review any changes and find issues'];
  const writes:string[]=[];
  const read=async():Promise<EffortFrame>=>{
    if(state==='models'){
      const rows=[...history,'','  Select Model and Effort','','',
        ...MODELS.map(([label,,text],i)=>`${i===list?'›':' '} ${i+1}. ${(label+(i===model?' (current)':'')).padEnd(24)} ${text}`),
        '↓','  enter select · esc back'];
      // A short Workroom: the title and the rows above the list scrolled off.
      const shown=opts.clipTitle?rows.slice(rows.indexOf('  Select Model and Effort')+3):rows;
      return {rows:shown,cursorRow:shown.length-1,cursorCol:100,alternate:false};
    }
    if(state==='levels'){
      const rows=[...history,'',`  Select Reasoning Level for ${MODELS[list]![0]}`,'','',
        ...LEVELS.map((label,i)=>`${i===levels?'›':' '} ${i+1}. ${(label+(i===0?' (default)':'')).padEnd(16)} …`),'',
        opts.session===false?'  enter default · esc back':'  enter default · s session · esc back'];
      return {rows,cursorRow:rows.length-1,cursorCol:38,alternate:false};
    }
    const composer='› '+(draft||'Ask Codex to do anything');
    const rows=[...history,'','','',composer,'',`  ${MODELS[model]![0]} ${effort} · /private/tmp/atz-amn-codex`,
      '  ← for agents · ? for shortcuts'];
    return {rows,cursorRow:rows.length-4,cursorCol:draft?stringWidth('› '+draft):2,alternate:false,...(draft?{}:{dimmedCursorTail:true as const})};
  };
  const write=(data:string)=>{
    writes.push(data);
    if(state==='composer'){
      if(data==='\x15')draft='';
      else if(data===ENTER){if(draft!=='/model')throw Error('request sent: '+draft);draft='';state='models';list=model;}
      else if(data==='\x1b.'){effort=effort==='low'?'medium':'high';}
      else if(data==='\x1b,'){effort=effort==='high'?'medium':'low';}
      else draft+=data;
      return;
    }
    if(state==='models'){
      if(data===DOWN)list++;else if(data===UP)list--;else if(data===ENTER){state='levels';levels=0;}else if(data===ESC)state='composer';
      else throw Error('unexpected model key '+JSON.stringify(data));
      return;
    }
    if(data===DOWN)levels++;else if(data===UP)levels--;else if(data===ESC)state='models';
    else if(data==='s'||data===ENTER){
      if(data==='s'&&opts.session===false)throw Error('no session key here');
      model=list;effort=LEVELS[levels]!.toLowerCase();state='composer';
      if(data===ENTER)savedDefaults++;
      history.push(opts.receipt??`• Model changed to ${MODELS[model]![opts.spaced?0:1]} ${effort}${data==='s'?' for this session only':''}`);
    }else throw Error('unexpected level key '+JSON.stringify(data));
  };
  return {read,write,writes,get state(){return state;},get draft(){return draft;},get model(){return MODELS[model]![1];},
    get effort(){return effort;},get savedDefaults(){return savedDefaults;},sent:[] as string[]};
}

const codexControl=(f:ReturnType<typeof codex>,level:'low'|'high'):EffortRuntimeControl=>({agent:'codex',level,
  claudeSessionPicker:false,codexDefaultKeys:true,active:()=>true,idle:()=>true,sleep:async()=>{},timeoutMs:60_000,read:f.read,write:f.write});

test('Codex: /model → sibling → level → `s`, never the Enter that saves config.toml',async()=>{
  const f=codex();
  const result=await configureWorkroomModel(codexControl(f,'high'),{model:'GPT-6.2-Astra',modelId:'gpt-6.2-astra'},{expectedModel:'GPT-6.2-Sol'});
  expect(result).toEqual({model:'GPT-6.2-Astra',effort:'high',previousModel:'GPT-6.2-Sol',previousEffort:'medium'});
  expect(f.writes).toEqual(['/model',ENTER,DOWN,ENTER,DOWN,DOWN,'s']);
  expect(f.savedDefaults).toBe(0);
  expect(f.model).toBe('gpt-6.2-astra');
});

test('Codex without the session-only key backs out of both lists and changes nothing',async()=>{
  const f=codex({session:false});
  expect(await configureWorkroomModel(codexControl(f,'high'),{model:'GPT-6.2-Astra',modelId:'gpt-6.2-astra'},{expectedModel:'GPT-6.2-Sol'})).toBe('unchanged');
  expect(f.writes).toEqual(['/model',ENTER,DOWN,ENTER,ESC,ESC]);
  expect(f.state).toBe('composer');
  expect(f.model).toBe('gpt-6.2-sol');
  expect(f.savedDefaults).toBe(0);
});

/**
 * The Codex back-out closed its list only once it had read it, and only through the gated write (desk-fix review,
 * 2026-12-07): a list whose title was above a short screen, or 「자동」 turned off at the Enter, stayed open — and Codex's
 * Enter there saves the pick to config.toml.
 */
test('Codex: a /model list whose title is above the screen is closed with Esc, never Enter',async()=>{
  const f=codex({clipTitle:true});
  await expect(configureWorkroomModel(codexControl(f,'high'),{model:'GPT-6.2-Astra',modelId:'gpt-6.2-astra'},{expectedModel:'GPT-6.2-Sol'})).rejects.toThrow();
  expect(f.writes).toEqual(['/model',ENTER,ESC]);
  expect(f.state).toBe('composer');
  expect(f.savedDefaults).toBe(0);
});

test('Codex: turning the change off at the /model Enter still closes the list, through the escape channel',async()=>{
  const f=codex();let active=true;const escapes:string[]=[];
  const control=codexControl(f,'high');
  control.active=()=>active;
  control.write=data=>{if(!active)throw Error('gated');f.write(data);if(data===ENTER&&f.state==='models')active=false;};
  control.escape=async()=>{escapes.push(ESC);f.write(ESC);};
  await expect(configureWorkroomModel(control,{model:'GPT-6.2-Astra',modelId:'gpt-6.2-astra'},{expectedModel:'GPT-6.2-Sol'})).rejects.toThrow();
  expect(escapes).toEqual([ESC]);
  expect(f.writes).toEqual(['/model',ENTER,ESC]);
  expect(f.state).toBe('composer');
  expect(f.savedDefaults).toBe(0);
});

test('Codex whose running model is no longer the one judged types nothing',async()=>{
  const f=codex();
  expect(await configureWorkroomModel(codexControl(f,'high'),{model:'GPT-6.2-Astra',modelId:'gpt-6.2-astra'},{expectedModel:'GPT-6.1-Sol'})).toBe('unchanged');
  expect(f.writes).toEqual([]);
});

function terminal(modelAuto:boolean,text:string,level='low',spaced=false) {
  const f=codex({draft:text,level,spaced});
  const notices:string[]=[];
  const host=new ExternalCliEffort({agent:'codex',claudeSessionPicker:false,codexDefaultKeys:true,
    mode:()=>'auto',modelAuto:()=>modelAuto,active:()=>true,idle:()=>true,allowed:model=>model?.toLowerCase()===f.model,sleep:async()=>{},
    codexModelForEffort:(model,tier)=>codexAutomaticSibling(CATALOG,model,tier),
    read:f.read,notice:m=>notices.push(m),
    write:data=>{if(data===ENTER&&f.state==='composer'&&f.draft&&f.draft!=='/model'){f.writes.push(data);f.sent.push(f.draft);return;}f.write(data);},
    paste:async pasted=>{f.writes.push('paste:'+pasted);for(const ch of [pasted])f.write(ch);f.writes.pop();},
  });
  return {f,host,notices};
}

test('terminal Codex with 「모델 자동」 on: the draft out, the sibling for this session, the draft back, one Enter',async()=>{
  const text='unresolved concurrency bug in privilege isolation: reply ok only';
  const {f,host,notices}=terminal(true,text);
  await host.enter();
  expect(f.writes).toEqual(['\x15','/model',ENTER,DOWN,ENTER,DOWN,DOWN,'s','paste:'+text,ENTER]);
  expect(f.sent).toEqual([text]);
  expect(f.model).toBe('gpt-6.2-astra');
  expect(f.effort).toBe('high');
  expect(f.savedDefaults).toBe(0);
  expect(notices.at(-1)).toContain('GPT-6.2-Sol / low → GPT-6.2-Astra / high');
});

test('terminal Codex with 「모델 자동」 off keeps the model and only uses the effort shortcut',async()=>{
  const text='unresolved concurrency bug in privilege isolation: reply ok only';
  const {f,host}=terminal(false,text);
  await host.enter();
  expect(f.writes).not.toContain('/model');
  expect(f.writes.at(-1)).toBe(ENTER);
  expect(f.sent).toEqual([text]);
  expect(f.model).toBe('gpt-6.2-sol');
});

test('Codex can pair integer generations and spaced display names but cannot cross generations or collide',()=>{
  const six=CATALOG.replaceAll('6.2','6');
  expect(codexAutomaticSibling(six,'GPT-6 Sol','high')?.modelId).toBe('gpt-6-astra');
  expect(codexAutomaticSibling(six,'gpt-6-astra','low')?.modelId).toBe('gpt-6-sol');
  expect(codexAutomaticSibling(six,'gpt-6.1-sol','high')).toBeNull();
  expect(codexAutomaticSibling(CATALOG,'GPT-6.2 Sol','high')?.modelId).toBe('gpt-6.2-astra');
  const duplicates=JSON.stringify({models:[...JSON.parse(six).models,{slug:'other',display_name:'GPT-6 Sol',visibility:'list'}]});
  expect(codexAutomaticSibling(duplicates,'GPT-6-Sol','high')).toBeNull();
});

test('Codex spaced model names resolve from status, footer and native receipts without swallowing prose',()=>{
  for(const version of ['6','6.2']){
    for(const family of ['Sol','Astra']){
      const shown='GPT-'+version+' '+family,slug=shown.toLowerCase().replace(' ','-');
      const rows=['› Ask Codex to do anything','', '  '+shown+' medium · 98% context left','  ← for agents · ? for shortcuts'];
      const status='  Model: '+shown+' (reasoning medium, summaries auto)';
      const receipt='• Model changed to '+shown+' medium for this session only';
      for(const screen of [rows,[status],[receipt],['│ model:       '+shown+' medium   /model to change │']]){
        const info=cliInfoFromScreen('codex',screen);
        expect(info.model?.toLowerCase()).toBe(slug);
        expect(info.effort).toBe('medium');
      }
      expect(codexRaiseModelFromScreen(rows)?.toLowerCase()).toBe(slug);
      expect(codexStatusEffortFromScreen(rows)).toBe('medium');
      expect(codexRaiseModelFromScreen([receipt,'› '])).toBeUndefined();
      expect(nativeModelFromScreen('codex',['• The log said '+receipt])).toBeUndefined();
    }
  }
  for(const row of ['GPT-6.2 Solar high','GPT-6.2 Sol preview high','GPT-6.2 Solitude low','GPT-6.2 Astra-plugin high',
    '• Model changed to GPT-6.2 Sol preview high for this session only']){
    expect(nativeModelFromScreen('codex',[row])).toBeUndefined();
  }
  expect(codexAutomaticSibling(CATALOG,'GPT-6/2 Sol','high')).toBeNull();
  const misleading=CATALOG.replace('GPT-6.2-Sol','GPT-6.3 Sol');
  expect(codexAutomaticSibling(misleading,'GPT-6.3 Sol','high')).toBeNull();
});

test('Codex spaced picker and receipt apply a catalog sibling to the exact draft once without a default change',async()=>{
  const text='unresolved concurrency bug in privilege isolation: reply ok only';
  const {f,host}=terminal(true,text,'low',true);
  await host.enter();
  expect(f.model).toBe('gpt-6.2-astra');
  expect(f.effort).toBe('high');
  expect(f.savedDefaults).toBe(0);
  expect(f.writes).toEqual(['\x15','/model',ENTER,DOWN,ENTER,DOWN,DOWN,'s','paste:'+text,ENTER]);
  expect(f.sent).toEqual([text]);
});

test('a spaced Codex footer cannot stand in for an exact native session-only receipt',async()=>{
  for(const receipt of ['• Model changed to GPT-6.1 Astra high for this session only',
    '• Model changed to GPT-6.2 Astra high','• I saw Model changed to GPT-6.2 Astra high for this session only']){
    const f=codex({spaced:true,receipt});
    await expect(configureWorkroomModel(codexControl(f,'high'),{model:'GPT-6.2-Astra',modelId:'gpt-6.2-astra'},
      {expectedModel:'GPT-6.2-Sol'})).rejects.toThrow('확인하지 못했습니다');
    expect(f.savedDefaults).toBe(0);
  }
});

test('Codex 0.178 lower composer border permits independent session readback, not quoted model changes',()=>{
  const screen=['• Model changed to gpt-6.2-astra high for this session only','─'.repeat(148),
    '› Ask Codex to do anything','─'.repeat(148),'  GPT-6.2-Astra high · ~','  ← for agents · ? for shortcuts'];
  expect(codexRaiseModelFromScreen(screen)).toBe('GPT-6.2-Astra');
  expect(codexStatusEffortFromScreen(screen)).toBe('high');
  for(const line of ['──────── transcript','Model changed to GPT-6.2-Astra high','────────›']){
    const changed=[...screen];changed[3]=line;
    expect(codexStatusEffortFromScreen(changed)).toBeUndefined();
  }
});
