/**
 * Journey scoring (M6) — the step-counter calibration as a runnable variant (one per engine).
 *
 * A known sequence on calibration.html must give exactly CALIBRATION_EXPECTED_STEPS in WebKit (390×844, touch) and
 * Chromium (1440×900, mouse). The runner plays it once per engine before any other variant and refuses to start an
 * engine's sets when it does not match (M6-DESIGN §1.3 「엔진 보정」). `--only calibration-webkit,calibration-chromium`
 * runs it as a set of its own — that is how the runner itself is proved without any app build (J2).
 *
 * Steps: launch 1 · tap 1 · Shift+letters in a field 1 · open the collapsed composer 1 · type in it 1 · type in the send
 * field 1 · Enter that sends 1 · Enter outside a field 1 · Meta+K 1 · tap whose target re-renders 1 · tap that opens a
 * dialog 1 · accept the dialog 1 · wheel burst to reach the far control 1 · tap it 1 = 14.
 */
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const CALIBRATION_EXPECTED_STEPS = 14;
const id = name => `[data-testid="${name}"]`;

async function play(actor, _probe, ctx) {
  await actor.launch({url: ctx.url('/calibration.html')});
  await actor.tap(id('cal-tap'));
  await actor.type(id('cal-field'), 'Hello World');
  await actor.tap(id('cal-expand'));
  await actor.type(id('cal-composer'), 'note');
  await actor.type(id('cal-send-field'), 'Go');
  await actor.press('Enter', {send: true});
  await actor.press('Enter');
  await actor.shortcut('Meta+k');
  await actor.tap(id('cal-rerender'));
  await actor.tap(id('cal-confirm'));
  await actor.acceptDialog();
  await actor.tap(id('cal-far'));
}

const base = {
  journey: 'calibration',
  reference: true,
  calibration: true,
  fake: 'none',
  cadence: 'immediate',
  startStateName: 'closed',
  expectedSteps: CALIBRATION_EXPECTED_STEPS,
  prepareKey: 'calibration-page',
  /** Serves only calibration.html from this folder — no build. */
  prepare: async () => ({root: join(here, '..'), files: ['calibration.html'], bundleText: ''}),
  paths: [{
    name: 'current',
    requires: {},
    expect: {sends: {inputs: 0, submissions: 0, started: 0, resumes: 0}},
    sends: 1,
    startState: {pages: 0},
    end: {selector: id('cal-done')},
    firstVisible: {selector: id('cal-tap')},
    firstVisibleDef: 'cal-tap',
    run: play,
  }],
};

export default [
  {...base, id: 'calibration-webkit', surface: 'phone', engine: 'webkit', viewport: {width: 390, height: 844}, touch: true},
  {...base, id: 'calibration-chromium', surface: 'desktop', engine: 'chromium', viewport: {width: 1440, height: 900}, touch: false},
];
