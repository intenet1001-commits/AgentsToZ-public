import {expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync,statSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {computerUseEffortStopsFile,computerUseEffortSwitchFile,parseComputerUseEffortStops,parseComputerUseEffortSwitch} from '../src/computerUseEffortSwitch';

// 「컴퓨터 유즈로 에포트 자동 조절」 outlives a restart. On by default (2026-11-14): only the person's saved off turns it off.
test('the switch file is on by default: missing is on, a saved off or an unreadable file is off, and it is written whole for this user only',()=>{
  const dir=mkdtempSync(join(tmpdir(),'effort-switch-'));
  try{
    const path=join(dir,'computer-use-effort.json'),store=computerUseEffortSwitchFile(path,()=>1234);
    expect(store.read()).toEqual({enabled:true,unreadable:false,mode:'auto',missing:true});
    store.write(false);expect(store.read()).toEqual({enabled:false,unreadable:false,mode:'recommend'});
    store.write(true);expect(store.read()).toEqual({enabled:true,unreadable:false,mode:'auto'});
    expect(JSON.parse(readFileSync(path,'utf8'))).toEqual({schemaVersion:1,enabled:true,changedAt:1234});
    expect(statSync(path).mode&0o777).toBe(0o600);
    store.write(false);expect(store.read().enabled).toBe(false);
    for(const bad of ['{','[]','{"schemaVersion":1,"enabled":"yes","changedAt":1}','{"schemaVersion":2,"enabled":true,"changedAt":1}','{"schemaVersion":1,"enabled":true,"changedAt":1,"extra":1}','x'.repeat(2000)]){
      writeFileSync(path,bad);expect(store.read()).toEqual({enabled:false,unreadable:true,mode:'off'});
    }
    expect(parseComputerUseEffortSwitch({schemaVersion:1,enabled:true,changedAt:-1})).toBe(null);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('the previous explicit user choices survive until the unified mode is written',()=>{
  const dir=mkdtempSync(join(tmpdir(),'desktop-effort-mode-'));
  try{
    const path=join(dir,'computer-use-effort.json'),legacy=join(dir,'desktop-effort-advice.json');
    const store=computerUseEffortSwitchFile(path,()=>1234);
    expect(store.read()).toMatchObject({mode:'auto',enabled:true});
    writeFileSync(legacy,JSON.stringify({version:1,mode:'off'}));
    expect(store.read()).toMatchObject({mode:'off',enabled:false});
    store.write(true);
    expect(store.read()).toMatchObject({mode:'off',enabled:false});
    for(const mode of ['auto','recommend','off'] as const){
      store.writeMode!(mode);
      expect(computerUseEffortSwitchFile(path).read()).toMatchObject({mode,enabled:mode==='auto'});
      expect(statSync(path).mode&0o777).toBe(0o600);
    }
    expect(JSON.parse(readFileSync(legacy,'utf8'))).toEqual({version:1,mode:'off'});
  }finally{rmSync(dir,{recursive:true,force:true});}
});

// Owner decision 2026-12-01: a v1 switch and the former advice file — the newer one wins; a v2 mode always wins.
test('between a v1 switch and the former advice file the newer one wins, and a v2 mode wins over both',()=>{
  const dir=mkdtempSync(join(tmpdir(),'desktop-effort-precedence-'));
  try{
    const path=join(dir,'computer-use-effort.json'),legacy=join(dir,'desktop-effort-advice.json');
    writeFileSync(legacy,JSON.stringify({version:1,mode:'off'}));
    utimesSync(legacy,1000,1000); // the advice file was written at 1,000,000 ms
    // A v1 switch saved after the advice file: it wins (on → auto, off → recommend).
    computerUseEffortSwitchFile(path,()=>2_000_000).write(true);
    expect(computerUseEffortSwitchFile(path).read()).toEqual({enabled:true,unreadable:false,mode:'auto'});
    computerUseEffortSwitchFile(path,()=>2_000_000).write(false);
    expect(computerUseEffortSwitchFile(path).read()).toEqual({enabled:false,unreadable:false,mode:'recommend'});
    // A v1 switch older than the advice file: the advice file wins.
    computerUseEffortSwitchFile(path,()=>500_000).write(true);
    expect(computerUseEffortSwitchFile(path).read()).toEqual({enabled:false,unreadable:false,mode:'off'});
    // The same instant keeps the advice file, as before this rule.
    computerUseEffortSwitchFile(path,()=>1_000_000).write(true);
    expect(computerUseEffortSwitchFile(path).read()).toMatchObject({mode:'off'});
    // A legacy file newer than the v1 switch, rewritten later: it wins again.
    computerUseEffortSwitchFile(path,()=>2_000_000).write(true);
    writeFileSync(legacy,JSON.stringify({version:1,mode:'recommend'}));utimesSync(legacy,3000,3000);
    expect(computerUseEffortSwitchFile(path).read()).toMatchObject({mode:'recommend',enabled:false});
    // A v2 mode wins regardless of the advice file's age.
    computerUseEffortSwitchFile(path,()=>1).writeMode!('auto');
    expect(computerUseEffortSwitchFile(path).read()).toEqual({enabled:true,unreadable:false,mode:'auto'});
    expect(JSON.parse(readFileSync(legacy,'utf8'))).toEqual({version:1,mode:'recommend'});
  }finally{rmSync(dir,{recursive:true,force:true});}
});

// Conversations a person changed by hand stay stopped across a restart (2026-11-14).
test('the stops file: missing is no stops, it round-trips for this user only, and anything else is unreadable',()=>{
  const dir=mkdtempSync(join(tmpdir(),'effort-stops-'));
  try{
    const path=join(dir,'computer-use-effort-stops.json'),store=computerUseEffortStopsFile(path);
    expect(store.read()).toEqual({stops:[],unreadable:false});
    const stops=[{bundleId:'com.openai.codex',conversation:'설계 검토',at:5},{bundleId:'com.anthropic.claudefordesktop',conversation:"it's \"quoted\"",at:6}];
    store.write(stops);expect(store.read()).toEqual({stops,unreadable:false});
    expect(JSON.parse(readFileSync(path,'utf8'))).toEqual({schemaVersion:1,stops});
    expect(statSync(path).mode&0o777).toBe(0o600);
    store.write([]);expect(store.read()).toEqual({stops:[],unreadable:false});
    // Only the newest 256 are written.
    store.write(Array.from({length:300},(_,i)=>({bundleId:'com.openai.codex',conversation:'대화 '+i,at:i})));
    const kept=store.read();expect(kept.unreadable).toBe(false);expect(kept.stops).toHaveLength(256);expect(kept.stops[0]!.conversation).toBe('대화 44');
    for(const bad of ['{','[]','{"schemaVersion":2,"stops":[]}','{"schemaVersion":1,"stops":[],"extra":1}','{"schemaVersion":1,"stops":[{"bundleId":"a","conversation":"b"}]}',
      '{"schemaVersion":1,"stops":[{"bundleId":"","conversation":"b","at":1}]}','{"schemaVersion":1,"stops":[{"bundleId":"a","conversation":"b","at":-1}]}']){
      writeFileSync(path,bad);expect(store.read()).toEqual({stops:[],unreadable:true});
    }
    expect(parseComputerUseEffortStops({schemaVersion:1,stops:Array.from({length:257},(_,i)=>({bundleId:'a',conversation:'c'+i,at:i}))})).toBe(null);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
