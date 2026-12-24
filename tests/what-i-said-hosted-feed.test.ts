import { expect, test } from 'bun:test';
import { isWhatISaidHostEnvelope } from '../src/whatISaidHostEnvelope';
import { opsRequestPrompt } from '../src/opsRequestHost';
import { redactWhatISaidForFeed } from '../src/whatISaidRedaction';
import { handleWhatISaidFeed } from '../supabase/functions/what-i-said-feed/index.ts';

test('the hosted feed withholds legacy OPS briefs without changing row positions or metadata', async () => {
  const requestId = 'a92ee908-5796-4543-8335-84efd4b43af1';
  const capability = '1234567' + 'ab'.repeat(28) + 'a';
  const brief = opsRequestPrompt({
    id: 'fixture', scope: 'fixture', origin: { endpointId: 'fixture', deviceId: 'fixture', name: '검증 기기' },
    text: '작업 상태를 확인해 주세요.', token: capability,
    receipt: { version: 'ops-request-v1', requestId, state: 'running', createdAt: 1, updatedAt: 2, windowOpened: false },
  });
  // The older upload projection treated parts of the UUID and the capability as phone numbers.
  const maskedBrief = brief.replaceAll(requestId, 'a92ee908-[phone removed]efd4b43af1');
  const maskedQuote = `이 문구의 의미를 알려줘\n${maskedBrief.replace(capability, `[phone removed]${capability.slice(7)}`)}`;
  expect(isWhatISaidHostEnvelope(maskedBrief)).toBe(true);
  expect(isWhatISaidHostEnvelope(maskedQuote)).toBe(false);
  expect(redactWhatISaidForFeed(maskedQuote).withheld).toBe(true);

  const firstCursor = 9007199254740993n;
  const nextCursor = String(firstCursor + 5n);
  const meta = {
    memory_id: 'test-memory', project_name: '검증 프로젝트', device_name: '검증 기기', agent: 'claude',
    recorded_at: '2026-11-12T09:00:00Z', retention_until: '2027-01-12T09:00:00Z', next_cursor: nextCursor,
    daily_remaining: '17',
  };
  const ordinary = 'OPS 실행 설정의 capability=read 의미를 알려줘';
  const bareMention = `${brief.split('\n')[0]} 이 안내 문장을 바꿔 주세요.`;
  const rows = [
    { body: brief, projection_hash: 'raw-projection', prompt_origin: 'human', redaction_state: 'clean', redaction_reasons: [], truncated: false },
    { body: `이 문구의 의미를 알려줘\n${brief}`, projection_hash: 'quoted-projection', prompt_origin: 'agentstoz', redaction_state: 'clean', redaction_reasons: [], truncated: false },
    { body: maskedQuote, projection_hash: 'masked-projection', prompt_origin: 'human', redaction_state: 'redacted', redaction_reasons: ['phone'], truncated: true },
    { body: ordinary, projection_hash: 'ordinary-projection', prompt_origin: 'agentstoz', redaction_state: 'clean', redaction_reasons: [], truncated: false },
    { body: bareMention, projection_hash: 'mention-projection', prompt_origin: 'human', redaction_state: 'clean', redaction_reasons: [], truncated: false },
    { body: null, projection_hash: null, prompt_origin: 'unknown', redaction_state: 'withheld', redaction_reasons: ['high-confidence-secret'], truncated: false },
  ].map((row, index) => ({ ...meta, ...row, id: `fixture-${index}`, feed_seq: String(firstCursor + BigInt(index)) }));

  const after = String(firstCursor - 1n);
  const bearer = 'b'.repeat(64);
  let calls = 0;
  const response = await handleWhatISaidFeed(new Request(`https://feed.example.test?after=${after}&limit=${rows.length}`, {
    headers: { Authorization: `Bearer ${bearer}` },
  }), {
    getEnv: name => ({ SUPABASE_URL: 'https://supabase.example.test', PORTMGR_SERVICE_SECRET_KEY: 'service-fixture' })[name],
    fetch: async (url, init) => {
      calls += 1;
      expect(url).toBe('https://supabase.example.test/rest/v1/rpc/portmgr_what_i_said_feed');
      expect(init.method).toBe('POST');
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer service-fixture');
      expect(JSON.parse(String(init.body))).toEqual({ p_token: bearer, p_after: after, p_limit: rows.length });
      return Response.json(rows);
    },
  });
  expect(calls).toBe(1);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const raw = await response.text();
  expect(raw).not.toContain(capability);
  expect(raw).not.toContain(capability.slice(7));
  const withheld = (reasons: string[], truncated = false) => ({
    text: null, projectionHash: null, redaction: { state: 'withheld', reasons, truncated },
  });
  const retained = (text: string, projectionHash: string) => ({
    text, projectionHash, redaction: { state: 'clean', reasons: [], truncated: false },
  });
  const projections = [
    withheld(['high-confidence-secret']), withheld(['high-confidence-secret']),
    withheld(['phone', 'high-confidence-secret'], true),
    retained(ordinary, 'ordinary-projection'), retained(bareMention, 'mention-projection'),
    withheld(['high-confidence-secret']),
  ];
  expect(JSON.parse(raw)).toEqual({
    schemaVersion: 3,
    items: rows.map((row, index) => ({
      cursor: row.feed_seq, id: row.id, memoryId: meta.memory_id, projectName: meta.project_name,
      recordedAt: meta.recorded_at, retentionUntil: meta.retention_until, agent: meta.agent,
      promptOrigin: row.prompt_origin, deviceName: meta.device_name, ...projections[index],
    })),
    nextCursor, hasMore: true, dailyRemaining: 17,
  });
});
