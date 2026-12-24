import {expect,test} from 'bun:test';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {agyEffortSettings,reserveAgySettings} from '../src/agyEffortSettings';
import {automaticHermesWorkroomModel} from '../src/hermesEffortModel';
import {automaticAgyWorkroomModel,automaticClaudeWorkroomModel,configureWorkroomModel} from '../src/workroomModelSelection';
import {effortComposerEmpty, type EffortRuntimeControl} from '../src/workroomEffortRuntime';

const DOWN='\x1b[B',UP='\x1b[A',RIGHT='\x1b[C',LEFT='\x1b[D',ESC='\x1b';
const ENTER='\r';
function picker(agent:'claude'|'agy', valid=true, confirmation?:string,agyModels=['Gemini 4 Neon','Gemini 4 Carbon']) {
  const claude=agent==='claude';
  const levels=['low','medium','high','xhigh'];
  const labels=claude?['Opus 5.5','Sonnet 5.5']:agyModels;
  let draft='',open=false,index=0,selected=0,effort=1,pickEffort=1,confirming=false;
  let prefs='{"model":"unchanged","personal":true}';
  const original=prefs,writes:string[]=[];
  const settings=agyEffortSettings('fixture-'.concat(agent),{read:()=>prefs,write:(_path,next)=>{prefs=next;},remove:()=>{prefs='';}});
  const control:EffortRuntimeControl={
    agent,level:'high',claudeSessionPicker:claude,codexDefaultKeys:false,active:()=>true,idle:()=>true,sleep:async()=>{},
    agySettings:claude?undefined:settings,
    async read(){
      if(confirming)return {rows:['  Switch model?','  Your next response will be slower and use more tokens',
        `  ❯ 1. Yes, switch to ${confirmation}`,'    2. No, go back','  Enter to confirm · Esc to cancel'],cursorRow:2,cursorCol:2,alternate:false};
      if(!open) {
        const shown=claude?`⎿ Set model to ${labels[selected]} for this session only with ${levels[effort]} effort`
          :`  plan · ${labels[selected]} · ${levels[effort]}`;
        return {rows:[shown,'> '+draft],cursorRow:1,cursorCol:2+draft.length,alternate:false};
      }
      const pointer=(row:number)=>row===index?'❯':' ';
      const markers=levels.map((_,i)=>i===pickEffort?'◉':i<pickEffort?'●':'○');
      const rows=claude?['  Select model','  Your pick is the default for new sessions.',
        `    1. Default (recommended)  Opus 5.5 · Common default`,
        `  ${pointer(0)} 2. Opus ✔  Opus 5.5 · Large tasks`,
        `  ${pointer(1)} 3. Sonnet  Sonnet 5.5 · Routine tasks`,
        `  ◐ ${levels[pickEffort]} effort (default) ←/→ to adjust`,
        valid?'  s to use this session only · Enter to save · Esc to cancel':'  Enter to save · Esc to cancel',
      ]:['Switch Model',`${pointer(0)} ${labels[0]}      (current)`,`${pointer(1)} ${labels[1]}`,
        '  Effort ◂ '+markers.join('━━━')+' ▸','  '+levels.join('        '),
        'Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back'];
      return {rows,cursorRow:rows.length,cursorCol:0,alternate:false};
    },
    write(data){
      writes.push(data);
      if(confirming){if(data!==ENTER)throw Error('unexpected confirmation action');confirming=false;open=false;selected=index;effort=pickEffort;}
      else if(!open&&data===ENTER){if(draft!=='/model')throw Error('unexpected input');draft='';open=true;}
      else if(!open)draft=data;
      else if(data===DOWN)index++;
      else if(data===UP)index--;
      else if(data===RIGHT)pickEffort++;
      else if(data===LEFT)pickEffort--;
      else if(data===ESC)open=false;
      else if(data===(claude?'s':ENTER)){
        if(claude&&confirmation){confirming=true;return;}
        selected=index;effort=pickEffort;open=false;
        if(!claude)prefs=JSON.stringify({model:`${labels[selected]} (${levels[effort]})`,personal:true,newSetting:'keep'});
      }else throw Error('unexpected picker action');
    },
  };
  const choice=claude?{model:labels[1]!,modelId:'claude-sonnet-5-5'}:{model:labels[1]!,modelId:'gemini-4-carbon-high'};
  return {control,choice,settings,writes,original,prefs:()=>JSON.parse(prefs)};
}

test('Claude shows the exact named model and verified session-only effort after s',async()=>{
  const f=picker('claude');
  expect(await configureWorkroomModel(f.control,f.choice)).toMatchObject({
    previousModel:'Opus 5.5',previousEffort:'medium',model:'Sonnet 5.5',effort:'high',
  });
  expect(f.writes).toEqual(['/model',ENTER,DOWN,RIGHT,'s']);
});

test('Claude auto selects the offered same-generation model and effort for the current session',async()=>{
  const f=picker('claude');
  const choice=automaticClaudeWorkroomModel('Claude Opus 5.5','low')!;
  expect(choice).toEqual({model:'Sonnet 5.5',modelId:'claude-sonnet-5-5'});
  expect(await configureWorkroomModel({...f.control,level:'low'},choice,{expectedModel:'claude-opus-5-5'}))
    .toEqual({previousModel:'Opus 5.5',previousEffort:'medium',model:'Sonnet 5.5',effort:'low'});
  expect(f.writes).toEqual(['/model',ENTER,DOWN,LEFT,'s']);
  expect(automaticClaudeWorkroomModel('Sonnet 5.5','high')).toEqual({model:'Opus 5.5',modelId:'claude-opus-5-5'});
  expect(automaticClaudeWorkroomModel('Fable 5.1','high')).toBeNull();
  expect(automaticClaudeWorkroomModel('Claude Opus 5.5[1m]','low')).toBeNull();
  expect(automaticClaudeWorkroomModel('Claude Opus 5.5','medium')).toBeNull();
});

test('Claude auto closes the picker when the starting model changed or its generation is absent',async()=>{
  for(const expectedModel of ['Sonnet 5.5','Opus 5.4']){
    const f=picker('claude');
    const choice=automaticClaudeWorkroomModel('Claude Opus 5.5','low')!;
    expect(await configureWorkroomModel({...f.control,level:'low'},choice,{expectedModel})).toBe('unchanged');
    expect(f.writes).toEqual(['/model',ENTER,ESC]);
  }
});

test('Claude refuses a picker that has no session-only save',async()=>{
  const f=picker('claude',false);
  expect(await configureWorkroomModel(f.control,f.choice)).toBe('unchanged');
  expect(f.writes).toEqual(['/model',ENTER,ESC]);
});

test('Claude confirms the exact requested model after session-only selection',async()=>{
  const f=picker('claude',true,'Sonnet 5.5');
  expect(await configureWorkroomModel(f.control,f.choice)).toMatchObject({previousModel:'Opus 5.5',model:'Sonnet 5.5',effort:'high'});
  expect(f.writes).toEqual(['/model',ENTER,DOWN,RIGHT,'s',ENTER]);
});

test('Claude does not confirm a dialog that names a different model',async()=>{
  const f=picker('claude',true,'Opus 5.5');
  await expect(configureWorkroomModel(f.control,f.choice)).rejects.toThrow('선택 결과');
  // Never confirmed: its Esc (「No, go back」) closes it instead of leaving it over the terminal (2호, 2026-12-01).
  expect(f.writes).toEqual(['/model',ENTER,DOWN,RIGHT,'s',ESC]);
});

test('Antigravity switches to the named variant and restores only the model preference',async()=>{
  const f=picker('agy');
  expect(await configureWorkroomModel(f.control,f.choice)).toMatchObject({
    previousModel:'Gemini 4 Neon',previousEffort:'medium',model:'Gemini 4 Carbon',effort:'high',
  });
  expect(f.writes).toEqual(['/model',ENTER,DOWN,RIGHT,ENTER]);
  expect(f.prefs()).toEqual({...JSON.parse(f.original),newSetting:'keep'});
});

/**
 * agy's /model back-out took any 「Keyboard: … esc Go Back」 footer with no composer below for its own picker — the generic
 * shape Claude's back-out stopped trusting in 27f5f444a (desk-fix review 2, 2026-12-07). A question agy draws with such a
 * footer would get the Esc. Only the picker's own footer (↑/↓ Navigate · ←/→ Effort … esc Go Back, wrapped over at most two
 * rows) or its 「Switch Model」 title counts now. Dialog shape: synthetic (agy's approval dialog is not measured here).
 */
test('an agy dialog with a generic 「Keyboard: … esc Go Back」 footer gets no Esc while a /model change backs out',async()=>{
  const f=picker('agy');
  const composer=(draft:string)=>({rows:['  plan · Gemini 4 Neon · medium','> '+draft],cursorRow:1,cursorCol:2+draft.length,alternate:false});
  const dialog={rows:['Run command?','  rm -rf build','❯ Allow once','  Allow for this session','  Deny','',
    'Keyboard: ↑/↓ Navigate  enter Select  esc Go Back'],cursorRow:7,cursorCol:0,alternate:false};
  // The picker itself, its title above a short screen and its footer wrapped: still closed with one Esc.
  const clipped={rows:['  Effort ◂ ●━━━◉━━━○━━━○ ▸','  low        medium        high        xhigh','Keyboard: ↑/↓ Navigate  ←/→ Effort',
    'enter Select  esc Go Back'],cursorRow:4,cursorCol:0,alternate:false};
  for(const [shown,expected] of [[dialog,['/model',ENTER]],[clipped,['/model',ENTER,ESC]]] as const){
    let state:'idle'|'draft'|'shown'='idle';
    const writes:string[]=[];
    const control:EffortRuntimeControl={...f.control,timeoutMs:3000,
      async read(){return state==='shown'?shown:composer(state==='draft'?'/model':'');},
      write(data){writes.push(data);if(data==='/model')state='draft';else if(data===ENTER&&state==='draft')state='shown';else if(data===ESC)state='idle';},
    };
    await expect(configureWorkroomModel(control,f.choice)).rejects.toThrow();
    expect(writes).toEqual([...expected]);
  }
  expect(f.prefs()).toEqual(JSON.parse(f.original));
});

test('Antigravity auto uses the exact offered sibling and restores the default model before returning',async()=>{
  const f=picker('agy',true,undefined,['Claude Opus 5.5','Claude Sonnet 5.5']);
  const choice=automaticAgyWorkroomModel('Claude Opus 5.5','low')!;
  expect(choice).toEqual({model:'Claude Sonnet 5.5',modelId:'claude-sonnet-5-5-low',provider:'google'});
  expect(await configureWorkroomModel({...f.control,level:'low'},choice,{expectedModel:'Claude Opus 5.5'}))
    .toEqual({model:'Claude Sonnet 5.5',effort:'low',previousModel:'Claude Opus 5.5',previousEffort:'medium'});
  expect(f.writes).toEqual(['/model',ENTER,DOWN,LEFT,ENTER]);
  expect(f.prefs()).toEqual({...JSON.parse(f.original),newSetting:'keep'});
  expect(automaticAgyWorkroomModel('Gemini 4 Argon','low')).toBeNull();
  expect(automaticAgyWorkroomModel('Claude Opus 5.5','medium')).toBeNull();
});

test('Antigravity auto leaves the current choice intact if the account lacks the matching sibling',async()=>{
  const f=picker('agy',true,undefined,['Claude Opus 5.5','Claude Sonnet 5.4']);
  const choice=automaticAgyWorkroomModel('Claude Opus 5.5','low')!;
  expect(await configureWorkroomModel({...f.control,level:'low'},choice,{expectedModel:'Claude Opus 5.5'})).toBe('unchanged');
  expect(f.writes).toEqual(['/model',ENTER,ESC]);
  expect(f.prefs()).toEqual(JSON.parse(f.original));
});

test('Antigravity avoids a competing change to the same file or a model from another provider',async()=>{
  const f=picker('agy');
  const release=reserveAgySettings(f.settings)!;
  try {expect(await configureWorkroomModel(f.control,f.choice)).toBe('unsupported');}
  finally {release();}
  expect(await configureWorkroomModel(f.control,{model:'Claude Opus 5.5',modelId:'claude-opus-5-5',provider:'anthropic'})).toBe('unsupported');
  expect(f.writes).toEqual([]);
});

function hermes(atomicEffort?:string) {
  let draft='',model='claude-opus-5-5',effort='medium',rows:string[]=[];
  const writes:string[]=[];
  const control:EffortRuntimeControl={
    agent:'hermes',level:'high',claudeSessionPicker:false,codexDefaultKeys:false,
    active:()=>true,idle:()=>false,sleep:async()=>{},
    async read(){return {rows:[...rows,' ─ ready │ Hermes','────────','❯ '+draft,'────────'],cursorRow:rows.length+2,cursorCol:2+draft.length,alternate:true};},
    write(data){
      writes.push(data);
      if(data!==ENTER){draft=data;return;}
      if(draft==='/status ')rows=['Hermes CLI Status','Session ID: 20261126_105444_0c3117',`Model: ${model} (anthropic)`,`Reasoning: ${effort} (display: off)`,'Agent Running: No'];
      else if(draft==='/model claude-sonnet-5-5 --provider anthropic --session'+(atomicEffort?' --reasoning high':'')){
        model='claude-sonnet-5-5'; effort=atomicEffort??effort; rows=[`✓ Model switched: ${model}`];
      }else if(draft==='/reasoning high'){
        effort='high'; rows=["✓ Reasoning effort set to 'high' (session only — add --global to persist)"];
      }else throw Error('Unexpected Hermes command');
      draft='';
    },
  };
  return {control,writes,choice:{model:'claude-sonnet-5-5',modelId:'claude-sonnet-5-5',provider:'anthropic'}};
}

test('Hermes reads the same session and provider before and after both native commands',async()=>{
  const f=hermes();
  expect(await configureWorkroomModel(f.control,f.choice)).toEqual({
    model:'claude-sonnet-5-5',effort:'high',previousModel:'claude-opus-5-5',previousEffort:'medium',
  });
  expect(f.writes).toEqual(['/status ',ENTER,'/model claude-sonnet-5-5 --provider anthropic --session',ENTER,
    '/status ',ENTER,'/reasoning high',ENTER,'/status ',ENTER]);
});

test('Hermes never retries a partial model and effort result with a second mutation',async()=>{
  const f=hermes('medium');
  await expect(configureWorkroomModel({...f.control,hermesSessionModelEffort:true},f.choice)).rejects.toThrow('요청한 에포트');
  expect(f.writes).toEqual(['/status ',ENTER,'/model claude-sonnet-5-5 --provider anthropic --session --reasoning high',ENTER,'/status ',ENTER]);
});

test('Hermes refuses to leave the current provider before typing any change',async()=>{
  const f=hermes();
  expect(await configureWorkroomModel(f.control,{...f.choice,provider:'openai'})).toBe('unchanged');
  expect(f.writes).toEqual(['/status ',ENTER]);
});

test('Hermes Auto proposes the sibling only from the active profile’s fresh provider catalog',()=>{
  const profile=mkdtempSync(join(tmpdir(),'hermes-model-cache-'));
  try{
    const now=Date.now(),entry=(models:string[])=>({at:now/1000,fp:'0123456789abcdef',models});
    writeFileSync(join(profile,'provider_models_cache.json'),JSON.stringify({
      anthropic:entry(['claude-sonnet-5-5','claude-opus-5-5']),
      'openai-codex':entry(['gpt-5.6-luna-900k','gpt-5.6-terra-900k','gpt-6-luna']),
    }));
    const env={HERMES_HOME:profile};
    expect(automaticHermesWorkroomModel('claude-sonnet-5-5','high',env,now)).toMatchObject({modelId:'claude-opus-5-5',provider:'anthropic'});
    expect(automaticHermesWorkroomModel('gpt-5.6-terra-900k','low',env,now)).toMatchObject({modelId:'gpt-5.6-luna-900k',provider:'openai-codex'});
    expect(automaticHermesWorkroomModel('gpt-5.6-luna','high',env,now)).toBeNull();
    expect(automaticHermesWorkroomModel('claude-opus-5-5','low',env,now+3_600_001)).toBeNull();
    expect(automaticHermesWorkroomModel('claude-opus-5-5','medium',env,now)).toBeNull();
    expect(automaticHermesWorkroomModel('claude-opus-5-5','low',{HOME:profile},now)).toBeNull();
  }finally{rmSync(profile,{recursive:true,force:true});}
});

test('Hermes classic distinguishes its italic native placeholder from a user draft at Home',()=>{
  const frame={rows:[' ⚕ claude-opus-5-5 │ ctx --','────────','❯ Set a reminder or schedule a recurring task','────────'],
    cursorRow:2,cursorCol:2,alternate:false};
  expect(effortComposerEmpty({...frame,italicCursorTail:true},'hermes')).toBe(true);
  expect(effortComposerEmpty(frame,'hermes')).toBe(false);
  const paletteHint=[...frame.rows];
  paletteHint[0]=' ☤ gpt-5.2 │ ctx --';
  paletteHint[2]='❯ Type / to browse commands, or Ctrl+P for the palette';
  expect(effortComposerEmpty({...frame,rows:paletteHint,italicCursorTail:true},'hermes')).toBe(true);
  const busy=[...frame.rows];
  busy[2]='❯ msg=interrupt · /queue · /bg · /steer · Ctrl+C cancel';
  expect(effortComposerEmpty({...frame,rows:busy,italicCursorTail:true},'hermes')).toBe(false);
});
