import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {EgressRequest} from '../src/external-ai/egress';
import {ExternalAiOwnerProofVerifier} from '../src/external-ai/ownerProof';
import {createExternalAiRuntime} from '../src/external-ai/runtime';
import {createTavilyConnectionAdapter, TavilySearch} from '../src/external-ai/tavily';
import {parseTavilyRequest} from '../src/external-ai/tavilyProtocol';

const dirs: string[] = [];
const key = 'tvly-fixture-key-abcdef0123456789';
const replacement = 'tvly-fixture-key-ghijkl0123456789';
const queries = {query: 'Supabase official Google OAuth callback address', requestId: 'tavily-search-test-1000', operation: 'search'} as const;
const quota = {key: {usage: 12, limit: null}, account: {plan_usage: 12, plan_limit: 1000}};
const results = {results: [{url: 'https://supabase.com/docs/guides/auth/social-login/auth-google?utm=fixture',
  title: 'Google login', content: 'Set the provider callback in Google.'},
  {url: 'http://127.0.0.1/test', title: 'private', content: 'local address'}], usage: {credits: 1}};

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true});
});

async function fixture(now: () => number = Date.now) {
  const dir = mkdtempSync(join(tmpdir(), 'atz-tavily-'));
  dirs.push(dir);
  const keys = new Map<string, string>();
  const runtime = createExternalAiRuntime({appDataDir: dir, platform: 'darwin', env: {}, now,
    verifier: new ExternalAiOwnerProofVerifier(null, Date.now),
    secrets: {async get(_service, id) {return keys.get(id) ?? null;},
      async set(_service, id, value) {keys.set(id, value);},
      async delete(_service, id) {keys.delete(id);}},
  });
  const ring = runtime.keyrings.tavily;
  const one = await ring.add({key, label: 'Research', monthlyCap: null, expectedRevision: ring.listSync().revision});
  const two = await ring.add({key: replacement, label: 'QA', monthlyCap: null, expectedRevision: ring.listSync().revision});
  await runtime.usage.tavily.markKey(one.keyId, 'ready');
  await runtime.usage.tavily.markKey(two.keyId, 'ready');
  runtime.switches.tavily.turnOn(1);
  return {dir, runtime, ring, one, two, keys};
}
function answer(json: unknown, status = 200) {
  return {ok: true as const, json, bytes: 1, retryAfterSeconds: null, sentBytes: 10, status};
}

test('Tavily checks account usage without sending a query and verifies the shape', async () => {
  const adapter = createTavilyConnectionAdapter(async input => {
    expect(input).toMatchObject({operation: 'check', method: 'GET', path: '/usage', key});
    expect(input.body).toBeUndefined();
    return answer(quota);
  });
  expect(await adapter.checkKey(key, AbortSignal.timeout(1000))).toBe('ready');
  expect(await createTavilyConnectionAdapter(async () => answer({})).checkKey(key, AbortSignal.timeout(1000))).toBe('unknown');
});

test('ordered verified keys, one-search receipt, restart and content-free journal', async () => {
  const f = await fixture();
  await f.ring.reorder({keyIds: [f.two.keyId, f.one.keyId], expectedRevision: f.ring.listSync().revision});
  const calls: EgressRequest[] = [];
  const search = new TavilySearch(f.dir, f.runtime, async input => {
    calls.push(input);
    expect(input.beforeFetch()).toBe(true);
    expect(input.key).toBe(replacement);
    return answer(input.path === '/usage' ? quota : results);
  });
  const first = await search.handle(queries, () => true);
  expect(first).toEqual({state: 'ok', evidence: 'untrusted-public-web', results: [{
    url: 'https://supabase.com/docs/guides/auth/social-login/auth-google', title: 'Google login',
    excerpt: 'Set the provider callback in Google.',
  }]});
  expect(await search.handle(queries, () => true)).toEqual(first);
  expect(calls.map(call => call.path)).toEqual(['/usage', '/search']);
  expect(JSON.parse(calls[1]!.body!)).toMatchObject({search_depth: 'basic', auto_parameters: false, include_raw_content: false});
  const restarted = new TavilySearch(f.dir, f.runtime, async () => { throw Error('replayed'); });
  expect(await restarted.handle(queries, () => true)).toEqual({state: 'result-expired'});
  const raw = readFileSync(join(f.dir, 'external-ai/tavily/search-receipts.json'), 'utf8');
  expect(raw).not.toContain(queries.query);
  expect(raw).not.toContain(queries.requestId);
  expect(raw).not.toContain(replacement);
  expect(f.runtime.usage.tavily.usedThisMonth(f.two.keyId).cost).toBe(1);
});

const low = {key: {usage: 5, limit: null}, account: {plan_usage: 997, plan_limit: 1000}};

test('private material never leaves the Mac', async () => {
  const {dir, runtime} = await fixture();
  const calls: EgressRequest[] = [];
  const search = new TavilySearch(dir, runtime, async input => { calls.push(input); return answer(quota); });
  for (const query of ['private owner person@example.com project notes', 'find /Users/private/project', key]) {
    await expect(search.handle({...queries, query}, () => true)).rejects.toThrow();
  }
  await expect(search.handle(queries, () => false)).rejects.toThrow();
  expect(calls).toHaveLength(0);
});

test('a spent first key hands the search to the next key in order before anything is sent', async () => {
  const f = await fixture();
  const calls: Array<[string, string]> = [];
  const search = new TavilySearch(f.dir, f.runtime, async input => {
    calls.push([input.path, input.key]);
    if (input.path === '/usage') return answer(input.key === key ? low : quota);
    return answer(results);
  });
  expect(await search.handle(queries, () => true)).toMatchObject({state: 'ok'});
  // Key 1 was checked and passed over; only key 2 carried the query.
  expect(calls).toEqual([['/usage', key], ['/usage', replacement], ['/search', replacement]]);
  expect(f.runtime.usage.tavily.keyState(f.one.keyId)).toMatchObject({state: 'exhausted'});
  expect(f.runtime.usage.tavily.usedThisMonth(f.one.keyId).cost).toBe(0);
  expect(f.runtime.usage.tavily.usedThisMonth(f.two.keyId).cost).toBe(1);
  // The next search skips the spent key without asking Tavily about it again.
  calls.length = 0;
  expect(await search.handle({...queries, requestId: 'tavily-search-test-1101'}, () => true)).toMatchObject({state: 'ok'});
  expect(calls).toEqual([['/usage', replacement], ['/search', replacement]]);
  expect(f.runtime.state('tavily')).toBe('on');
});

test('plan limit (432), rejected (401) and missing keys pass to the next key; all spent stops without a search', async () => {
  for (const status of [432, 433, 401]) {
    const f = await fixture();
    const calls: Array<[string, string]> = [];
    const search = new TavilySearch(f.dir, f.runtime, async input => {
      calls.push([input.path, input.key]);
      if (input.path === '/usage') return input.key === key ? answer(null, status) : answer(quota);
      return answer(results);
    });
    expect(await search.handle(queries, () => true)).toMatchObject({state: 'ok'});
    expect(calls).toEqual([['/usage', key], ['/usage', replacement], ['/search', replacement]]);
    expect(f.runtime.usage.tavily.keyState(f.one.keyId)?.state)
      .toBe(status === 432 ? 'exhausted' : status === 433 ? 'paygo-limit' : 'rejected');
  }

  // A keychain item deleted outside the app: that key is marked missing and the next key answers.
  const gone = await fixture();
  gone.keys.delete(gone.one.keyId);
  const goneCalls: Array<[string, string]> = [];
  const goneSearch = new TavilySearch(gone.dir, gone.runtime, async input => {
    goneCalls.push([input.path, input.key]);
    return answer(input.path === '/usage' ? quota : results);
  });
  expect(await goneSearch.handle(queries, () => true)).toMatchObject({state: 'ok'});
  expect(goneCalls).toEqual([['/usage', replacement], ['/search', replacement]]);
  expect(gone.runtime.usage.tavily.keyState(gone.one.keyId)?.state).toBe('missing');

  const spent = await fixture();
  const spentCalls: string[] = [];
  const spentSearch = new TavilySearch(spent.dir, spent.runtime, async input => {
    spentCalls.push(input.path);
    return answer(low);
  });
  expect(await spentSearch.handle(queries, () => true)).toEqual({state: 'limited'});
  expect(spentCalls).toEqual(['/usage', '/usage']);
  expect(spent.runtime.state('tavily')).toBe('all-keys-exhausted');
  spentCalls.length = 0;
  // With every key spent the service itself reports the limit; nothing reaches Tavily.
  await expect(spentSearch.handle({...queries, requestId: 'tavily-search-test-1102'}, () => true))
    .rejects.toMatchObject({code: 'EXT_AI_CAP'});
  expect(spentCalls).toEqual([]);
});

test('a search refused after sending is not resent; the next request starts from the next key', async () => {
  const f = await fixture();
  const calls: Array<[string, string]> = [];
  const search = new TavilySearch(f.dir, f.runtime, async input => {
    calls.push([input.path, input.key]);
    if (input.path === '/usage') return answer(quota);
    return input.key === key ? answer(null, 432) : answer(results);
  });
  expect(await search.handle(queries, () => true)).toEqual({state: 'limited'});
  expect(calls).toEqual([['/usage', key], ['/search', key]]);
  calls.length = 0;
  expect(await search.handle({...queries, requestId: 'tavily-search-test-1103'}, () => true)).toMatchObject({state: 'ok'});
  expect(calls).toEqual([['/usage', replacement], ['/search', replacement]]);
});

test('a spent key is used again after the monthly reset', async () => {
  let now = Date.UTC(2026, 11, 20, 3);
  const f = await fixture(() => now);
  const calls: Array<[string, string]> = [];
  let firstKeyBalance: unknown = low;
  const search = new TavilySearch(f.dir, f.runtime, async input => {
    calls.push([input.path, input.key]);
    if (input.path === '/usage') return answer(input.key === key ? firstKeyBalance : quota);
    return answer(results);
  });
  expect(await search.handle(queries, () => true)).toMatchObject({state: 'ok'});
  now = Date.UTC(2027, 0, 1, 0, 5);
  firstKeyBalance = quota;
  calls.length = 0;
  expect(await search.handle({...queries, requestId: 'tavily-search-test-1104'}, () => true)).toMatchObject({state: 'ok'});
  expect(calls).toEqual([['/usage', key], ['/search', key]]);
});

test('rate limit does not rotate to any other key or dispatch a retry', async () => {
  const {dir, runtime} = await fixture();
  const calls: string[] = [];
  const search = new TavilySearch(dir, runtime, async input => {
    calls.push(input.path);
    return input.path === '/usage' ? answer(quota) : {...answer(null, 429), retryAfterSeconds: 45};
  });
  expect(await search.handle(queries, () => true)).toEqual({state: 'rate'});
  expect(await search.handle({...queries, requestId: 'tavily-search-test-1002'}, () => true)).toEqual({state: 'rate'});
  expect(calls).toEqual(['/usage', '/search']);
});

test('a balance check reserves the only search slot and disabling prevents the pending search', async () => {
  const {dir, runtime} = await fixture();
  const checkStarted = Promise.withResolvers<void>();
  const releaseCheck = Promise.withResolvers<void>();
  const calls: string[] = [];
  const search = new TavilySearch(dir, runtime, async input => {
    calls.push(input.path);
    checkStarted.resolve();
    await releaseCheck.promise;
    return answer(quota);
  });
  const first = search.handle(queries, () => true);
  await checkStarted.promise;
  try {
    expect(await search.handle(queries, () => true)).toEqual({state: 'pending'});
    await expect(search.handle({...queries, requestId: 'tavily-search-test-1003'}, () => true)).rejects.toMatchObject({code: 'EXT_AI_BUSY'});
    await runtime.off('tavily', 'card');
  } finally {
    releaseCheck.resolve();
    await first;
  }
  expect(await search.handle({...queries, operation: 'receipt'}, () => true)).toEqual({state: 'refused'});
  expect(calls).toEqual(['/usage']);
});

test('strict requests reject private target or credential arguments', () => {
  expect(parseTavilyRequest(queries)).toEqual(queries);
  expect(() => parseTavilyRequest({...queries, key})).toThrow();
  expect(() => parseTavilyRequest({...queries, query: '\u202eevil'})).toThrow();
  expect(() => parseTavilyRequest({...queries, deviceId: 'remote'})).toThrow();
});
