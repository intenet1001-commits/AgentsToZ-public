/** A headless stand-in for the dock panel: polls the host like DockDelegatedPhonePilot and stamps phase changes. */
import {randomUUID} from 'node:crypto';
import type {PhonePilotState} from '../../src/delegatedPhonePilotProtocol';
import type {CallSim} from './delegated-phone-sim';

/** `pollMs` may follow the phase, as the dock's poll does (`phonePilotPollMs`). */
export function simScreen(sim: CallSim, pollMs: number | ((phase: string) => number) = 25) {
  const id = randomUUID();
  let last: PhonePilotState | undefined, phase = '', stopped = false, paused = false, acting = 0;
  const record = (state: PhonePilotState) => {
    last = state;
    if (state.phase !== phase) { phase = state.phase; sim.mark('phase:' + phase, state.notice); }
    for (const flag of ['needsRoute', 'handoffReady', 'endingOnPhone'] as const) {
      if (state[flag] && !sim.timeline.some(e => e.kind === 'flag:' + flag)) sim.mark('flag:' + flag);
    }
    return state;
  };
  const read = async (action: string, fields: Record<string, unknown> = {}) =>
    record(await sim.pilot.perform({action, id, ...fields}) as PhonePilotState);
  /** An operator action. Like the dock (`action.current`), the screen does not poll while one is in flight. */
  const perform = async (action: string, fields: Record<string, unknown> = {}) => {
    if (action === 'state') return read(action, fields);
    acting++;
    try { return await read(action, fields); } finally { acting--; }
  };
  const loop = async () => {
    while (!stopped) {
      if (!paused && !acting && last) await read('state').catch(() => {});
      await Bun.sleep(typeof pollMs === 'number' ? pollMs : pollMs(last?.phase ?? ''));
    }
  };
  void loop();
  return {
    id, perform,
    state: () => last,
    /** Stop the heartbeat, as a frozen or hidden window would. */
    pause: () => { paused = true; },
    async start(voice: 'default' | 'personal' = 'default') {
      return perform('start', {voice, name:'시뮬레이션 식당', number:'02-0000-0000', purpose:'토요일 저녁 7시 두 자리 예약 가능 여부'});
    },
    async until(predicate: (state: PhonePilotState) => boolean, timeoutMs = 8_000, label = 'state') {
      const deadline = performance.now() + timeoutMs;
      while (performance.now() < deadline) {
        if (last && predicate(last)) return last;
        await Bun.sleep(5);
      }
      throw Error(`timed out waiting for ${label}; last phase ${last?.phase}: ${last?.notice}`);
    },
    async event(kind: string, timeoutMs = 8_000) {
      const deadline = performance.now() + timeoutMs;
      while (performance.now() < deadline) {
        const found = sim.at(kind);
        if (found !== undefined) return found;
        await Bun.sleep(5);
      }
      throw Error('timed out waiting for sim event ' + kind);
    },
    stop() { stopped = true; },
  };
}
