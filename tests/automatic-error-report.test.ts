import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AutomaticErrorReports } from '../src/automaticErrorReport.server';
import { AutomaticErrorReports as SharedReports } from '../src/automaticErrorReports';
import { automaticErrorClass, LIVE_ACTIVITY_STAGES, parseAutomaticErrorEvent, parseLiveActivityEvent, type AutomaticErrorEvent } from '../src/automaticErrorReport';
import { sendDiagnosticBundle, type DiagnosticBundle } from '../src/diagnosticLogBundle';

const dirs: string[] = [];
const event: AutomaticErrorEvent = {source: 'window-error', errorClass: 'TypeError', build: 3007, line: 2, column: 14};
const day = 86_400_000;
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); });

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'atz-automatic-report-'));
  dirs.push(directory);
  const received: string[] = [];
  const saved: DiagnosticBundle[] = [];
  let time = Date.parse('2026-11-22T00:00:00Z');
  const effects = {
    directory, platform: 'mac' as const, configured: () => true, now: () => time,
    send: (bundle: DiagnosticBundle, signal: AbortSignal) => sendDiagnosticBundle({
      bundle, signal, note: '', endpoint: 'https://fixture.supabase.co/functions/v1/submit-voc-log',
      installationId: 'fixture-installation-id',
      fetchImpl: (async (_url, options) => {
        received.push(String(options?.body));
        return Response.json({accepted: true, id: bundle.id, remaining: 9});
      }) as typeof fetch,
    }),
    save: (bundle: DiagnosticBundle) => { saved.push(bundle); },
  };
  return {directory, received, saved, effects, advance: () => { time += day + 1; }};
}

async function until(check: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await Bun.sleep(5);
  }
  throw new Error('automatic report did not settle');
}

test('automatic reports require saved consent and send a fixed projection through the diagnostic receiver', async () => {
  const f = fixture(), report = new AutomaticErrorReports(f.effects);
  expect(report.status().enabled).toBe(false);
  expect(report.report(event)).toBe(false);
  expect(f.received).toHaveLength(0);
  expect(report.setConsent(true).enabled).toBe(true);
  const file = join(f.directory, 'automatic-error-report.json');
  if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(report.report(event)).toBe(true);
  await until(() => report.status().lastDelivery === 'sent');
  expect(f.saved).toHaveLength(1);
  const payload = JSON.parse(f.received[0]!);
  expect(payload.record.appVersion).toBe('v3007');
  expect(payload.record.note).toBe('');
  expect(payload.record.content).toContain('event: window-error\nclass: TypeError\nlocation: 2:14');
  const restarted = new AutomaticErrorReports(f.effects);
  expect(restarted.status().enabled).toBe(true);
  expect(restarted.report(event)).toBe(false);
  expect(restarted.report({...event, column: 15})).toBe(true);
  await until(() => restarted.status().lastDelivery === 'sent');
  expect(restarted.report({...event, column: 16})).toBe(true);
  await until(() => restarted.status().lastDelivery === 'sent');
  expect(restarted.report({...event, column: 17})).toBe(false);
  expect(f.received).toHaveLength(3);
  f.advance();
  expect(restarted.report(event)).toBe(true);
  await until(() => restarted.status().lastDelivery === 'sent');
  restarted.setConsent(false);
  expect(new AutomaticErrorReports(f.effects).report({...event, column: 18})).toBe(false);
});

test('revocation stops an in-flight transfer without recording a delivery or retrying it', async () => {
  const f = fixture();
  let inFlight: AbortSignal | undefined;
  const report = new AutomaticErrorReports({...f.effects, send: (_bundle, signal) => {
    inFlight = signal;
    return new Promise(resolve => signal.addEventListener('abort', () => resolve({status: 'unknown', error: 'aborted'}), {once: true}));
  }});
  report.setConsent(true);
  expect(report.report(event)).toBe(true);
  await until(() => !!inFlight);
  expect(report.report({...event, column: 16})).toBe(false);
  report.setConsent(false);
  expect(inFlight?.aborted).toBe(true);
  expect(report.report(event)).toBe(false);
  expect(report.status()).toMatchObject({enabled: false, lastDelivery: 'unknown'});
  expect(f.saved).toHaveLength(0);
});

test('a diagnostics burst delivers distinct Live areas serially within the same daily budget', async () => {
  const f=fixture();
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  let sending=0;
  const report=new AutomaticErrorReports({...f.effects,send:async(bundle,signal)=>{
    if(++sending===1)await held;
    return f.effects.send(bundle,signal);
  }});
  report.setConsent(true);
  const voice={...event,source:'operation-failed' as const,area:'voice-option' as const};
  expect(report.report(voice)).toBe(true);
  await until(()=>sending===1);
  expect(report.report({...voice,area:'voice-result'})).toBe(true);
  expect(report.report({...voice,area:'voice-result'})).toBe(false);
  expect(report.report({...voice,area:'voice-configuration'})).toBe(true);
  expect(report.report({...voice,area:'voice-connection'})).toBe(false);
  release();
  await until(()=>f.received.length===3&&report.status().lastDelivery==='sent');
  const areas=f.received.map(raw=>JSON.parse(raw).record.content.match(/area: (.+)/)?.[1]);
  expect(areas).toEqual(['voice-option','voice-result','voice-configuration']);
});

test('revoking consent drops deferred Live failures even if consent is enabled again', async () => {
  const f=fixture();
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  let sending=0;
  const report=new AutomaticErrorReports({...f.effects,send:async(bundle,signal)=>{
    sending++;
    await held;
    return f.effects.send(bundle,signal);
  }});
  report.setConsent(true);
  const voice={...event,source:'operation-failed' as const,area:'voice-option' as const};
  expect(report.report(voice)).toBe(true);
  await until(()=>sending===1);
  expect(report.report({...voice,area:'voice-result'})).toBe(true);
  report.setConsent(false);
  report.setConsent(true);
  release();
  await Bun.sleep(20);
  expect(sending).toBe(1);
  expect(f.saved).toHaveLength(0);
});

test('invalid, symlinked and unavailable configuration cannot enable a report', () => {
  const f = fixture();
  const file = join(f.directory, 'automatic-error-report.json');
  const outside = join(f.directory, 'another-file');
  writeFileSync(outside, JSON.stringify({version: 1, enabled: true, attempts: [], lastDelivery: null}), {mode: 0o600});
  if (process.platform !== 'win32') {
    symlinkSync(outside, file);
    expect(new AutomaticErrorReports(f.effects).report(event)).toBe(false);
  }
  const missing = new AutomaticErrorReports({...f.effects, configured: () => false});
  expect(() => missing.setConsent(true)).toThrow();
  expect(missing.report(event)).toBe(false);
  expect(parseAutomaticErrorEvent(event)).toEqual(event);
  expect(parseAutomaticErrorEvent({...event, message: 'credential could appear here'})).toBeNull();
  expect(parseAutomaticErrorEvent({...event, source: 'unexpected-source'})).toBeNull();
  expect(parseAutomaticErrorEvent({...event, area: 'agent-launch'})).toBeNull();
  expect(parseAutomaticErrorEvent({...event, source: 'operation-failed', area: '/Users/secret/project'})).toBeNull();
  expect(parseAutomaticErrorEvent({...event, errorClass: 'some-user@example.com'})).toBeNull();
  expect(automaticErrorClass(Object.assign(new Error('hidden'), {name: 'some-user@example.com'}))).toBe('other');
});


test('two portal pages share consent and a pending reservation, and saved opt-out aborts the sender', async () => {
  let stored: string | null = null;
  let sending: AbortSignal | undefined;
  const effects = {
    platform: 'ios' as const, shared: true, configured: () => true,
    read: () => stored, write: (text: string) => { stored = text; },
    send: (_bundle: DiagnosticBundle, signal: AbortSignal) => {
      sending = signal;
      return new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
    },
  };
  const first = new SharedReports(effects);
  const second = new SharedReports(effects);
  first.setConsent(true);
  expect(second.report(event)).toBe(true);
  await until(() => !!sending);
  expect(first.report({...event, column: 16})).toBe(false);
  first.setConsent(false);
  second.syncStoredState();
  expect(sending?.aborted).toBe(true);
  expect(second.report({...event, column: 16})).toBe(false);
});

test('Live activity needs separate consent and keeps only bounded stage evidence', async () => {
  const f = fixture();
  const errors = new AutomaticErrorReports(f.effects);
  const activityEffects = {...f.effects, liveActivity: true as const};
  const activity = new AutomaticErrorReports(activityEffects);
  const base = {source: 'live-activity', build: 3007, stage: 'call-opened'} as const;
  errors.setConsent(true);
  expect(activity.status().enabled).toBe(false);
  expect(activity.report(base)).toBe(false);
  activity.setConsent(true);
  expect(parseLiveActivityEvent({...base, requestId: 'private fixture'})).toBeNull();
  expect(parseLiveActivityEvent({...base, stage: 'private fixture'})).toBeNull();
  expect(errors.report(base)).toBe(false);
  expect(activity.report(event)).toBe(false);
  for (const stage of LIVE_ACTIVITY_STAGES) {
    expect(activity.report({...base, stage})).toBe(true);
  }
  expect(activity.report({...base, build: 3008})).toBe(false);
  expect(errors.report(event)).toBe(true);
  await until(() => f.received.length === LIVE_ACTIVITY_STAGES.length + 1 && activity.status().lastDelivery === 'sent');
  const stages = f.received.map(raw => JSON.parse(raw).record.content.match(/stage: (.+)/)?.[1]).filter(Boolean);
  expect(stages).toEqual([...LIVE_ACTIVITY_STAGES]);
  expect(f.received.join('\n')).not.toContain('private fixture');
  expect(new AutomaticErrorReports(activityEffects).report(base)).toBe(false);
  activity.setConsent(false);
  expect(new AutomaticErrorReports(f.effects).status().enabled).toBe(true);
});

function sharedLiveReports() {
  const f = fixture();
  let stored: string | null = null;
  let time = Date.parse('2026-11-22T00:00:00Z');
  let firstStarted = false;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const effects = {
    ...f.effects, platform:'ios' as const, shared:true, liveActivity:true as const,
    read:()=>stored, write:(text:string)=>{stored=text;}, now:()=>time,
  };
  const owner = new SharedReports({...effects,send:async(bundle,signal)=>{
    firstStarted=true;
    await held;
    return effects.send(bundle,signal);
  }});
  const peer = new SharedReports(effects);
  owner.setConsent(true);
  return {owner,peer,firstStarted:()=>firstStarted,stored:()=>stored,release,received:f.received,advance:(ms:number)=>{time+=ms;}};
}

const liveCall = {source:'live-activity',stage:'call-opened',build:3210} as const;
const liveAccepted = {...liveCall,stage:'instruction-accepted'} as const;
const liveCompleted = {...liveCall,stage:'result-completed'} as const;

test('an opted-in sibling portal delivers a distinct Live stage when the shared reservation closes', async()=>{
  const f=sharedLiveReports();
  expect(f.owner.report(liveCall)).toBe(true);
  await until(f.firstStarted);
  expect(f.peer.report(liveAccepted)).toBe(true);
  expect(f.peer.report(liveAccepted)).toBe(false);
  expect(f.peer.report(liveCall)).toBe(false);
  expect(f.received).toHaveLength(0);
  f.release();
  await until(()=>f.owner.status().lastDelivery==='sent');
  f.peer.observeSharedStorageChange(f.stored());
  await until(()=>f.received.length===2 && f.peer.status().lastDelivery==='sent');
  expect(f.received.map(raw=>JSON.parse(raw).record.content.match(/stage: (.+)/)?.[1]))
    .toEqual(['call-opened','instruction-accepted']);
});

test('a delayed opt-out event drops a waiting stage even when another page has already enabled reporting again',async()=>{
  const f=sharedLiveReports();
  expect(f.owner.report(liveCall)).toBe(true);
  await until(f.firstStarted);
  expect(f.peer.report(liveAccepted)).toBe(true);
  f.owner.setConsent(false);
  const optOut=f.stored();
  f.owner.setConsent(true);
  f.peer.observeSharedStorageChange(optOut);
  f.peer.observeSharedStorageChange(f.stored());
  expect(f.peer.report(liveCompleted)).toBe(true);
  await until(()=>f.peer.status().lastDelivery==='sent');
  f.release();
  await until(()=>f.received.length===1);
  expect(JSON.parse(f.received[0]!).record.content).toContain('stage: result-completed');
  expect(f.received.join('')).not.toContain('stage: instruction-accepted');
});

test('expiry releases a different waiting stage without admitting the original unconfirmed stage again',async()=>{
  const f=sharedLiveReports();
  expect(f.owner.report(liveCall)).toBe(true);
  await until(f.firstStarted);
  expect(f.peer.report(liveAccepted)).toBe(true);
  f.advance(31_001);
  f.peer.observeSharedStorageChange(f.stored());
  await until(()=>f.peer.status().lastDelivery==='sent');
  expect(f.peer.report(liveCall)).toBe(false);
  expect(JSON.parse(f.received[0]!).record.content).toContain('stage: instruction-accepted');
  f.owner.setConsent(false);
  f.release();
});
