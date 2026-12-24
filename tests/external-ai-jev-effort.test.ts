import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {EgressResult} from '../src/external-ai/egress';
import {createJevEffort} from '../src/external-ai/jevEffort';
import {ExternalAiOwnerProofVerifier} from '../src/external-ai/ownerProof';
import {createExternalAiRuntime} from '../src/external-ai/runtime';
import {planWorkroomEffort} from '../src/workroomEffortSession';

const roots: string[] = [];
const request = 'Find problems in the settings panel and fix the missing action.';
afterEach(async () => {
  await Bun.sleep(30);
  for (const root of roots.splice(0)) rmSync(root, {recursive:true, force:true});
});

async function readyRuntime(now: () => number = Date.now) {
  const root = mkdtempSync(join(tmpdir(), 'atz-jev-effort-'));
  roots.push(root);
  const values = new Map<string, string>();
  const runtime = createExternalAiRuntime({
    appDataDir:root, platform:'darwin', env:{}, now, verifier:new ExternalAiOwnerProofVerifier(null),
    secrets:{
      async get(_service, name) {return values.get(name) ?? null;},
      async set(_service, name, value) {values.set(name, value);},
      async delete(_service, name) {values.delete(name);},
    },
  });
  const keyring = runtime.keyrings.jev;
  const {keyId} = await keyring.add({
    key:'local-fixture-credential-only', label:'Jev', expectedRevision:keyring.listSync().revision,
  });
  await runtime.usage.jev.markKey(keyId, 'ready');
  return runtime;
}

const answer = (confidence = 0.96): EgressResult => ({
  ok:true, status:200, bytes:140, sentBytes:200, retryAfterSeconds:null,
  json:{answers:{effort:{type:'choice', choice:'high', confidence, probabilities:{low:0.01, medium:0.02, high:0.96, unsure:0.01}}}},
});

test('routing goes through the armed provider once and masks the outgoing request', async () => {
  const runtime = await readyRuntime();
  let sent = 0;
  const route = createJevEffort(runtime, async call => {
    sent++;
    expect(call.beforeFetch()).toBe(true);
    expect(call.path).toBe('/v1/systemone');
    const body = JSON.parse(call.body!);
    expect(body.state).toBe('Find the missing action for [address] in [path] [reference].');
    expect(body.questions.effort).toMatchObject({type:'choice', criteria:{unsure:expect.any(String)}});
    return answer();
  });
  const input = 'Find the missing action for fixture@example.test in /Users/fixture/project #dev.';
  expect(await route(input)).toBeNull();
  expect(sent).toBe(0);
  runtime.switches.jev.turnOn(runtime.specs.jev.consentVersion);
  expect(await route('Inspect the component that stores this API key.')).toBeNull();
  expect(sent).toBe(0);
  let waits = 0;
  const onWait = () => { waits++; };
  expect(await route(input, undefined, onWait)).toBe('high');
  expect(sent).toBe(1);
  expect(waits).toBe(1);
  expect(await route(input, undefined, onWait)).toBe('high');
  expect(sent).toBe(1);
  expect(waits).toBe(1);
  await runtime.off('jev', 'card');
  expect(await route(input)).toBeNull();
  runtime.switches.jev.turnOn(runtime.specs.jev.consentVersion);
  expect(await route(input)).toBe('high');
  expect(sent).toBe(2);
});

test('low confidence and disabling midway keep the local route available', async () => {
  const runtime = await readyRuntime();
  runtime.switches.jev.turnOn(runtime.specs.jev.consentVersion);
  expect(await createJevEffort(runtime, async () => answer(0.4))(request)).toBeNull();
  const late = createJevEffort(runtime, async call => {
    expect(call.beforeFetch()).toBe(true);
    await runtime.off('jev', 'card');
    expect(call.beforeFetch()).toBe(false);
    return answer();
  });
  expect(await late(request)).toBeNull();
});

test('a timed-out request releases the caller without retrying', async () => {
  const runtime = await readyRuntime();
  runtime.switches.jev.turnOn(runtime.specs.jev.consentVersion);
  let sends = 0;
  const route = createJevEffort(runtime, async call => {
    sends++;
    await new Promise<void>(resolve => call.signal.addEventListener('abort', () => resolve(), {once:true}));
    return {ok:false, failure:'aborted', sent:true, sentBytes:200};
  });
  const start = performance.now();
  expect(await route(request)).toBeNull();
  expect(performance.now() - start).toBeLessThan(1_200);
  expect(await route(request)).toBeNull();
  expect(sends).toBe(1);
});

test('simultaneous agents share a route but only active callers use its decision', async () => {
  const runtime = await readyRuntime();
  runtime.switches.jev.turnOn(runtime.specs.jev.consentVersion);
  let sent = 0;
  let firstActive = true;
  const route = createJevEffort(runtime, async call => {
    sent++;
    await Bun.sleep(25);
    expect(call.beforeFetch()).toBe(true);
    return answer();
  });
  const first = route(request, () => firstActive);
  const others = Array.from({length:4}, () => route(request));
  firstActive = false;
  expect(await first).toBeNull();
  expect(await Promise.all(others)).toEqual(['high', 'high', 'high', 'high']);
  expect(sent).toBe(1);
});

test('the app sets no cap on effort calls: many at once, many a minute and many a day all reach Jev', async () => {
  const runtime = await readyRuntime();
  runtime.switches.jev.turnOn(runtime.specs.jev.consentVersion);
  for (let i = 0; i < 300; i++) {
    const admitted = runtime.begin('jev', 'effort');
    if (!admitted.ok) throw new Error(`call ${i}: ${admitted.code}`);
    admitted.ticket.settle(true);
  }
  expect(runtime.serviceView('jev').state).toBe('on');
  let sent = 0;
  const route = createJevEffort(runtime, async () => { sent++; await Bun.sleep(20); return answer(); });
  const different = Array.from({length:12}, (_, i) => route(`${request} Variant ${i}`));
  const same = Array.from({length:30}, () => route(request));
  expect(await Promise.all([...different, ...same])).toEqual(Array(42).fill('high'));
  expect(sent).toBe(13);
});

test.each([
  ['the wait TypeSafe asked for', 7, 7_000],
  ['a short pause when it gave none', null, 5_000],
  ['no wait when it asked for none', 0, 0],
] as const)('too many requests: %s', async (_name, retryAfterSeconds, pause) => {
  let clock = Date.now(), sent = 0;
  const runtime = await readyRuntime(() => clock);
  runtime.switches.jev.turnOn(runtime.specs.jev.consentVersion);
  const route = createJevEffort(runtime, async () => ++sent === 1
    ? {ok:true, status:429, retryAfterSeconds, bytes:0, sentBytes:100, json:null} : answer());
  expect(await route(request)).toBeNull();
  if (pause) {
    clock += pause - 1;
    expect(await route(request)).toBeNull();
    expect(sent).toBe(1);
    clock += 1;
  }
  expect(await route(request)).toBe('high');
  expect(sent).toBe(2);
});

test('a slow transport releases a shared decision by the deadline without admitting a duplicate', async () => {
  const runtime = await readyRuntime();
  runtime.switches.jev.turnOn(runtime.specs.jev.consentVersion);
  const transport = Promise.withResolvers<EgressResult>();
  let sends = 0;
  const route = createJevEffort(runtime, async () => {
    sends++;
    return transport.promise;
  });
  try {
    const start = performance.now();
    const both = await Promise.all([route(request), route(request)]);
    expect(both).toEqual([null, null]);
    expect(performance.now() - start).toBeLessThan(1_250);
    expect(await route(request)).toBeNull();
    expect(sends).toBe(1);
  } finally {
    transport.resolve({ok:false, failure:'aborted', sent:true, sentBytes:200});
  }
});

test('one routed tier drives all native Workroom agents under the existing model limits', () => {
  for (const agent of ['claude', 'codex', 'hermes', 'agy'] as const) {
    const base = {agent, prompt:request, auto:true, mode:'auto' as const, restricted:false, historyResume:false,
      envOverride:false, codexAllowed:() => ['low', 'medium', 'high']};
    expect(planWorkroomEffort({...base, routedTier:'low'})).toMatchObject({tier:'low',level:'low'});
    expect(planWorkroomEffort({...base, prompt:'Fix this intermittently failing startup.', routedTier:'low'})).toMatchObject({tier:'high'});
    expect(planWorkroomEffort({...base, mode:'recommend', routedTier:'low'})).toMatchObject({tier:'medium',skipped:'recommend'});
  }
});
