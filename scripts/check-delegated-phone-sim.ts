/**
 * 대신 전화 end-to-end simulation in the real dock UI (Chromium + WebKit).
 * The page is the voice dock fixture with the pilot panel; its requests reach a real DelegatedPhonePilotHost wired to
 * the simulation in tests/fixtures/delegated-phone-sim.ts (fake helper, fake audio loop, scripted Gemini Live).
 * Prints the UI-observed timings of each scenario. Port: DELEGATED_PHONE_SIM_PORT (default 9561).
 */
import {chromium,webkit,type Page} from 'playwright';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {PHONE_PILOT_ATTEMPT_LOST,PHONE_PILOT_INTRO,PHONE_PILOT_PATH} from '../src/delegatedPhonePilotProtocol';
import {PHONE_CALL_NOT_VISIBLE,PHONE_NOT_VISIBLE_BEFORE_CONSENT,PHONE_NO_ANSWER} from '../src/delegatedPhone';
import {createCallSim,type CallSim} from '../tests/fixtures/delegated-phone-sim';

let sim: CallSim | undefined;
const fresh = async (profile: Parameters<typeof createCallSim>[0] = {}) => {
  sim?.dispose();
  // Production poll and probe intervals, so the printed numbers are what a person would see.
  sim = createCallSim({probeMs:600, ringMs:300, introMs:1_200, connectMs:400, firstReplyMs:500, replyMs:600, vadMs:300,
    aiUtteranceMs:1_200, peerDelayMs:400, peerSpeechMs:800, ...profile});
  await sim.keyReady;
  return sim;
};
const bundle = await Bun.build({entrypoints:['tests/fixtures/voice/delegated-phone.tsx'],target:'browser',define:{'process.env.NODE_ENV':'"development"'}});
if (!bundle.success) throw Error(bundle.logs.map(String).join('\n'));
const js = bundle.outputs.find(x => x.path.endsWith('.js'))!;
const css = (await Promise.all(bundle.outputs.filter(x => x.path.endsWith('.css')).map(x => x.text()))).join('\n');
const server = Bun.serve({port:Number(process.env.DELEGATED_PHONE_SIM_PORT ?? 9561), hostname:'127.0.0.1', fetch(request) {
  const path = new URL(request.url).pathname;
  if (path === PHONE_PILOT_PATH && request.method === 'POST') return request.json().then(body => sim!.pilot.perform(body))
    .then(result => Response.json(result)).catch(error => Response.json({error:error.message}, {status:400}));
  if (path === '/demo.js') return new Response(js, {headers:{'content-type':'text/javascript'}});
  if (path === '/demo.css') return new Response(css, {headers:{'content-type':'text/css'}});
  if (path !== '/') return new Response(null, {status:404});
  return new Response('<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/demo.css"><div id="root"></div><script type="module" src="/demo.js"></script></html>', {headers:{'content-type':'text/html'}});
}});
const out = process.env.DELEGATED_PHONE_SCREENSHOTS;
if (out) await mkdir(out, {recursive:true});
const timings: Record<string, Record<string, number>> = {};
const waitEvent = async (kind: string, timeoutMs = 15_000) => {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) { const t = sim!.at(kind); if (t !== undefined) return t; await Bun.sleep(10); }
  throw Error('sim event did not happen: ' + kind);
};
/** 「알림 · 이 기기」 on for this page (settings live in this browser only), looked at, so a notice is a card. */
async function notifyOn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('agentstoz:device-notify:v1', JSON.stringify({version:1, enabled:true,
      events:{'needs-answer':true, 'turn-finished':true, 'browser-waiting':true, 'call-ended':true}, quiet:{enabled:false, start:1320, end:420}}));
    document.hasFocus = () => true;
  });
}
async function openPanel(page: Page) {
  await page.addInitScript(() => localStorage.setItem('portmanager-voice-preferences', '{"interactionMode":"text"}'));
  await page.goto(new URL('?pilot', server.url).toString());
  await page.getByRole('button', {name:'대신 전화', exact:true}).click();
  const panel = page.getByRole('region', {name:'대신 전화', exact:true});
  await panel.getByRole('button', {name:'USB 연결 전화', exact:true}).click();
  return panel;
}
async function dial(page: Page, voice: '기본' | '합성' = '기본') {
  const panel = await openPanel(page);
  await panel.getByLabel('받는 사람').fill('시뮬레이션 식당');
  await panel.getByLabel('전화번호').fill('02-0000-0000');
  await panel.getByLabel('통화 목적').fill('토요일 저녁 7시 두 자리 예약 가능 여부');
  const select = panel.getByLabel('이번 통화 음성');
  assert.deepEqual(await select.locator('option').allTextContents(), ['Gemini 기본 음성', '내 합성 음성']);
  await select.selectOption({label:voice === '기본' ? 'Gemini 기본 음성' : '내 합성 음성'});
  await panel.getByRole('button', {name:'발신 내용 확인'}).click();
  await panel.getByText(/에 iPhone으로 전화를 겁니다/).waitFor();
  await panel.getByRole('button', {name:'확인하고 전화 걸기'}).click();
  return panel;
}

try {
  for (const [engine, launcher] of Object.entries({chromium, webkit})) {
    const browser = await launcher.launch();
    try {
      const page = async () => {
        const p = await browser.newPage({viewport:{width:360, height:720}});
        const errors: string[] = [];
        p.on('pageerror', error => errors.push(error.message));
        return {p, errors};
      };
      // 1. Whole pilot flow with the default Gemini voice. 「알림 · 이 기기」 is on: the end shows once as a card in the pop-out.
      {
        const s = await fresh();
        const {p, errors} = await page();
        await notifyOn(p);
        const panel = await dial(p);
        const dialClick = s.now();
        await panel.getByText('발신 전 준비 확인 중 · Gemini Live 연결 검사…').waitFor();
        const needsRoute = panel.getByRole('button', {name:'연결·동의 확인, AI 시작'});
        await needsRoute.waitFor();
        const routeShown = s.now();
        await panel.getByText(/Mac 오른쪽 위의 ‘통화’를 눌러 발신하세요/).waitFor();
        await waitEvent('callee-answered');
        const connect = s.now();
        await needsRoute.click();
        const captions = panel.getByRole('list', {name:'실시간 통화 자막'});
        await captions.getByText(PHONE_PILOT_INTRO).waitFor();
        const introVisible = s.now();
        await panel.getByText('아젠투지가 대신 통화 중입니다.').waitFor();
        // Live view: one strip says who holds the line and shows the last in-progress line; the transcript holds the rest.
        const liveLine = panel.locator('.az-delegated-phone__live');
        await liveLine.waitFor();
        assert.match(await liveLine.locator('b').textContent() ?? '', /말하는 중|듣는 중|준비하는 중/);
        assert.equal(await captions.getByText(/· 필사 중/).count(), 0, 'the AI line in progress lives in the strip, not twice in the transcript');
        await captions.getByText('안녕하세요, 토요일 저녁 7시에 두 명 예약이 가능한지 여쭤봐도 될까요?').waitFor();
        const aiCaption = s.now();
        // The callee's words show at once (strip, then transcript while the AI answers) — not only at Gemini's turnComplete.
        await panel.getByText('네, 토요일 저녁 7시에 두 분 자리 있습니다.').first().waitFor();
        const peerCaption = s.now();
        await captions.getByText('네, 토요일 저녁 7시에 두 분 자리 있습니다.').waitFor();
        if (out) await p.screenshot({path:`${out}/${engine}-sim-live.png`});
        await panel.getByLabel('AI에만 전달할 추가 지시').fill('창가 자리도 물어봐');
        await panel.getByRole('button', {name:'추가 지시 보내기'}).click();
        await panel.getByText('전달한 지시 · 창가 자리도 물어봐').waitFor();
        assert.equal(s.counts().steers, 1);
        const takeover = s.now();
        await panel.getByRole('button', {name:'내가 이어받기'}).click();
        await panel.getByRole('button', {name:'내 목소리 연결 확인'}).waitFor();
        const handoff = s.now();
        await panel.getByText(/전화 앱에서 마이크를 Mac 또는 헤드셋으로 바꾸고/).waitFor();
        await panel.getByRole('button', {name:'내 목소리 연결 확인'}).click();
        await panel.getByText(/내가 통화 중/).waitFor();
        await panel.getByRole('button', {name:'통화 종료하기'}).click();
        await panel.getByRole('button', {name:'전화 앱에서 종료 확인'}).click();
        await panel.getByText('통화를 종료했습니다.').waitFor();
        await panel.getByRole('button', {name:'새 통화'}).waitFor();
        await p.getByTestId('device-notify-card').first().waitFor({timeout:3_000});
        assert.deepEqual(await p.getByTestId('device-notify-card').locator('span').allTextContents(), ['iPhone 회선 · 통화 기록을 확인하세요.'], 'one call-ended card');
        assert.equal(await p.getByTestId('device-notify-cards').getAttribute('data-placement'), 'popout');
        assert.equal(s.counts().dialed, 1);
        assert.deepEqual(errors, []);
        timings[engine + ' · 전체 흐름'] = {
          '발신 클릭→연결 확인 버튼 (검사 600 포함)': routeShown - dialClick,
          '연결 클릭→소개 자막 (소개 1200 포함)': introVisible - connect,
          '소개 끝→첫 AI 음성 (공백)': s.at('first-ai-audio')! - s.at('intro-played')!,
          '첫 AI 음성→AI 자막': aiCaption - s.at('first-ai-audio')!,
          '상대 말 끝→상대 자막': peerCaption - s.at('peer-turn-end')!,
          '이어받기 클릭→내 목소리 확인 버튼': handoff - takeover,
        };
        await p.close();
      }
      // 2. The callee hangs up while the AI talks: named end, no handover, Phone app stays where it is.
      {
        const s = await fresh({script:['네, 자리 있습니다.'], hangUpAtEnd:true, hangUpMs:300});
        const {p} = await page();
        const panel = await dial(p);
        await panel.getByRole('button', {name:'연결·동의 확인, AI 시작'}).waitFor();
        await waitEvent('callee-answered');
        await panel.getByRole('button', {name:'연결·동의 확인, AI 시작'}).click();
        await panel.getByText('상대방이 통화를 종료했습니다.').waitFor();
        const shown = s.now();
        await panel.getByText('상대방 마지막 확인 발언: 네, 자리 있습니다.').waitFor();
        assert.equal(await panel.getByRole('button', {name:'내 목소리 연결 확인'}).count(), 0);
        assert.equal(s.counts().shows, 0, 'a hang-up does not bring the Phone app forward');
        if (out) await p.screenshot({path:`${out}/${engine}-sim-hangup.png`});
        timings[engine + ' · 상대가 끊음'] = {'끊김→화면 문구 (상태 2회 조회, 500 간격)': shown - s.at('callee-hang-up')!};
        await p.close();
      }
      // 3. Declined before consent: the call drops out of sight, which is `unknown` — the person confirms the end. Not 「끝났습니다」.
      {
        const s = await fresh({answer:'decline', declineMs:800});
        const {p} = await page();
        await notifyOn(p);
        const panel = await dial(p);
        await panel.getByText(PHONE_NOT_VISIBLE_BEFORE_CONSENT).waitFor({timeout:15_000});
        const shown = s.now();
        assert.equal(await panel.getByRole('button', {name:'새 통화'}).count(), 0, 'not seeing the call is not a confirmed end');
        assert.equal(s.counts().sockets, 0, 'Gemini is never opened for a declined call');
        if (out) await p.screenshot({path:`${out}/${engine}-sim-declined.png`});
        await panel.getByRole('button', {name:'전화 앱에서 종료 확인'}).click();
        await panel.getByRole('button', {name:'전화 앱에서 종료 확인'}).waitFor({state:'detached'});
        assert.equal((await s.pilot.perform({action:'status'}) as {current?:unknown}).current, undefined);
        assert.equal(await p.getByTestId('device-notify-card').count(), 0, 'an unknown ending is not announced as ended');
        timings[engine + ' · 거절'] = {'거절→화면 문구 (1초 조회 3~4회)': shown - s.at('callee-declined')!};
        await p.close();
      }
      // 4. No answer: the operator says so, then confirms the end in the Phone app.
      {
        const s = await fresh({answer:'no-answer'});
        const {p} = await page();
        const panel = await dial(p);
        await panel.getByRole('button', {name:'상대가 받지 않음'}).click();
        await panel.getByRole('button', {name:'전화 앱에서 종료 확인'}).click();
        await panel.getByText(PHONE_NO_ANSWER).waitFor();
        assert.equal(s.counts().sockets, 0);
        await p.close();
      }
      // 5. Invalid key: caught before dialing, named, nothing dialed.
      {
        const s = await fresh({key:'invalid'});
        const {p} = await page();
        const panel = await dial(p);
        await panel.getByText(/Gemini Live 연결 검사에 실패해 발신하지 않았습니다\. Gemini API 키가 유효하지 않거나/).waitFor();
        assert.equal(await panel.getByText('확정된 상대방 발언이 없습니다.').count(), 0, 'no conversation summary for a call never placed');
        assert.equal(s.counts().dialed, 0);
        if (out) await p.screenshot({path:`${out}/${engine}-sim-invalid-key.png`});
        await p.close();
      }
      // 6. Missing key: readiness names it and the dial button stays off.
      {
        const s = await fresh({key:'missing'});
        const {p} = await page();
        const panel = await openPanel(p);
        await panel.getByText('Mac 앱 설정에서 Gemini Live를 연결하고 API 키를 저장하세요.').waitFor();
        await panel.getByLabel('받는 사람').fill('시뮬레이션 식당');
        await panel.getByLabel('전화번호').fill('02-0000-0000');
        await panel.getByLabel('통화 목적').fill('예약 문의');
        assert.equal(await panel.getByRole('button', {name:'발신 내용 확인'}).isDisabled(), true);
        assert.equal(s.counts().dialed, 0);
        await p.close();
      }
      // 7. 이번 통화 음성 = 내 합성 음성.
      {
        const s = await fresh({synthMs:700});
        const {p} = await page();
        const panel = await dial(p, '합성');
        await panel.getByRole('button', {name:'연결·동의 확인, AI 시작'}).waitFor();
        await waitEvent('callee-answered');
        await panel.getByRole('button', {name:'연결·동의 확인, AI 시작'}).click();
        await panel.getByRole('list', {name:'실시간 통화 자막'}).getByText('네, 토요일 저녁 7시에 두 분 자리 있습니다.').waitFor();
        assert.equal(s.counts().cloneOpened, 1);
        assert.equal(s.timeline.find(e => e.kind === 'first-ai-audio')?.detail, 'personal');
        timings[engine + ' · 내 합성 음성'] = {'소개 끝→첫 AI 음성 (공백, 합성 700 포함)': s.at('first-ai-audio')! - s.at('intro-played')!};
        await panel.getByRole('button', {name:'내가 이어받기'}).click();
        await panel.getByRole('button', {name:'내 목소리 연결 확인'}).click();
        await panel.getByRole('button', {name:'통화 종료하기'}).click();
        await panel.getByRole('button', {name:'전화 앱에서 종료 확인'}).click();
        await panel.getByText('통화를 종료했습니다.').waitFor();
        await p.close();
      }
      // 8. First-time readiness: a named checklist, and 「Gemini 키 확인」 names a rejected key before any dial.
      {
        const s = await fresh({key:'invalid'});
        const {p, errors} = await page();
        const panel = await openPanel(p);
        const ready = panel.getByRole('list', {name:'발신 전 점검'});
        await ready.getByText('확인됨', {exact:true}).waitFor();
        assert.match(await ready.locator('li[data-state="ok"] small').textContent() ?? '', /Gemini API 키/);
        await ready.getByText('시스템 오디오 녹음 권한', {exact:true}).waitFor();
        await ready.getByText(/화면 및 시스템 오디오 녹음에서 아젠투지를 허용/).waitFor();
        const checked = s.now();
        await panel.getByRole('button', {name:'Gemini 키 확인'}).click();
        await ready.getByText(/Gemini API 키가 유효하지 않거나/).waitFor();
        timings[engine + ' · 준비 점검'] = {'Gemini 키 확인 클릭→결과 (검사 600 포함)': s.now() - checked};
        assert.equal(s.counts().dialed, 0);
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'checklist fits at 360 px');
        assert.deepEqual(errors, []);
        if (out) await p.screenshot({path:`${out}/${engine}-sim-readiness.png`, fullPage:true});
        await p.close();
      }
      // 9. The person holds the call and it drops out of the Phone app: the screen must say so (it kept polling),
      //    not keep showing 「내가 통화 중」 — and the next dial waits for the person's confirmation.
      {
        const s = await fresh();
        const {p, errors} = await page();
        const panel = await dial(p);
        await panel.getByRole('button', {name:'연결·동의 확인, AI 시작'}).waitFor();
        await waitEvent('callee-answered');
        await panel.getByRole('button', {name:'연결·동의 확인, AI 시작'}).click();
        await panel.getByText('아젠투지가 대신 통화 중입니다.').waitFor();
        await panel.getByRole('button', {name:'내가 이어받기'}).click();
        await panel.getByRole('button', {name:'내 목소리 연결 확인'}).click();
        await panel.getByText(/내가 통화 중/).waitFor();
        s.hangUp();
        const gone = s.now();
        await panel.getByText(PHONE_CALL_NOT_VISIBLE).waitFor({timeout:15_000});
        timings[engine + ' · 이어받은 뒤 통화 사라짐'] = {'끊김→화면 문구 (2초 조회 2회)': s.now() - gone};
        assert.equal(await panel.getByRole('button', {name:'새 통화'}).count(), 0, 'not seeing the call is not a confirmed end');
        if (out) await p.screenshot({path:`${out}/${engine}-sim-human-gone.png`});
        await panel.getByRole('button', {name:'전화 앱에서 종료 확인'}).click();
        await panel.getByRole('button', {name:'발신 내용 확인'}).waitFor();
        assert.deepEqual(errors, []);
        await p.close();
      }
      // 10. The app restarted mid-call (the host no longer knows this attempt): no endless poll error with no way out.
      {
        await fresh();
        const {p, errors} = await page();
        const panel = await dial(p);
        await panel.getByRole('button', {name:'연결·동의 확인, AI 시작'}).waitFor();
        await waitEvent('callee-answered');
        await panel.getByRole('button', {name:'연결·동의 확인, AI 시작'}).click();
        await panel.getByText('아젠투지가 대신 통화 중입니다.').waitFor();
        const restarted = await fresh();
        await panel.getByText(PHONE_PILOT_ATTEMPT_LOST).waitFor({timeout:10_000});
        assert.equal(await panel.getByRole('button', {name:'내가 이어받기'}).count(), 0, 'no action that the host can no longer carry out');
        await panel.getByRole('button', {name:'대신 전화 닫기'}).waitFor();
        if (out) await p.screenshot({path:`${out}/${engine}-sim-attempt-lost.png`});
        await panel.getByRole('button', {name:'전화 앱에서 종료 확인'}).click();
        await panel.getByRole('button', {name:'발신 내용 확인'}).waitFor();
        assert.equal(restarted.counts().dialed, 0, 'never redialed after the restart');
        assert.deepEqual(errors, []);
        await p.close();
      }
      console.log(engine, 'delegated phone simulation: 10 scenarios passed');
    } finally { await browser.close(); }
  }
  console.table(timings);
} finally {
  sim?.dispose();
  server.stop(true);
}
