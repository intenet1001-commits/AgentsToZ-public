import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, mkdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WeeklyUsageHost} from '../src/weeklyUsageHost';
import {normalizeWeeklyUsageRequest, type WeeklyUsage} from '../src/weeklyUsage';
import type {WeeklyStopSettings} from '../src/weeklyWorkStop';

const dirs:string[]=[];
afterEach(()=>dirs.splice(0).forEach(dir=>rmSync(dir,{recursive:true,force:true})));
test('account stop rules coexist with Grok readings and phone alerts without applying a rule to Grok',async()=>{
  const root=mkdtempSync(join(tmpdir(),'weekly-merge-'));dirs.push(root);const app=join(root,'app');mkdirSync(app,{mode:0o700});
  let observed:WeeklyUsage[]=[];
  const grok:WeeklyUsage={provider:'grok',buckets:[{label:'weekly',remainingPercent:1,resetsAt:Date.now()/1000+3600}],checkedAt:new Date().toISOString(),source:'app',connected:true,canConnect:false};
  const host=new WeeklyUsageHost({appDataDir:app,home:root,python:null,available:()=>false,
    codex:async()=>({rateLimits:{primary:{window_minutes:10080,used_percent:98,resets_at:Date.now()/1000+3600}},checkedAt:new Date().toISOString()}),
    grok:()=>grok,alerts:{observe:async items=>{observed=items;},perform:async()=>({enabled:false})}});
  await host.perform({operation:'set-stop',provider:'codex',rule:{usedPercent:97,behavior:'interrupt'},expectedRevision:'0'});
  const response=await host.perform({operation:'status'}) as {items:WeeklyUsage[];stopSettings:WeeklyStopSettings};
  expect(response.items.map(item=>item.provider)).toContain('grok');
  expect(response.stopSettings.rules.codex?.usedPercent).toBe(97);
  expect(observed.map(item=>item.provider)).toContain('grok');
  expect((await host.evaluate({agent:'codex'})).state).toBe('reached');
  expect((await host.evaluate({agent:'grok'})).state).toBe('excluded');
  expect(()=>normalizeWeeklyUsageRequest({operation:'set-stop',provider:'grok',rule:null,expectedRevision:'0'})).toThrow();
  expect(await host.perform({operation:'alerts'})).toEqual({enabled:false});
});
