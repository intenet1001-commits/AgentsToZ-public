import {describe, expect, test} from 'bun:test';
import {
  WORKROOM_ACTIVITY_SAMPLE_MS, initialWorkroomActivityTracker, reduceWorkroomActivity, workroomSampleInputs, workroomSampleWantsRows,
  type WorkroomActivityInput, type WorkroomActivityTracker, type WorkroomSampleMemory,
} from '../src/aiTerminalActivity';
import {AiTerminalScreen} from '../src/aiTerminalScreen';
import {parseWorkroomOsc9, parseWorkroomProgramReport, workroomOsc777Attention, workroomRowsWorkKey} from '../src/workroomProgramStatus';

/**
 * S09: what a CLI without a transcript reports about itself (OSC 7501, OSC 9;4 progress, OSC 9 / 777 / BEL attention),
 * fed as real bytes through the host's headless screen, the shipped sampler and the reducer on a fake clock — the same
 * path AiTerminalService runs for generic CLIs, Hermes and agy (never for Claude or Codex).
 */
const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const ESC = '\x1b', ST = '\x1b\\', BEL = '\x07';

class Rig {
  now = 1_000_000;
  screen = new AiTerminalScreen(80, 24, () => this.now);
  tracker: WorkroomActivityTracker;
  memory: WorkroomSampleMemory;
  lastOutputAt: number | null = null;
  turn = 0;
  seq = 0;
  states: {at: number; state: string; exact: boolean; reason?: unknown}[] = [];
  constructor(readonly options: {workFilter?: boolean; program?: boolean} = {}) {
    this.tracker = initialWorkroomActivityTracker(this.now);
    this.memory = {startedAt: this.now};
  }
  apply(input: WorkroomActivityInput) {
    const result = reduceWorkroomActivity(this.tracker, input);
    this.tracker = result.tracker;
    if (result.changed) this.states.push({at: input.at, state: this.tracker.activity.state, exact: this.tracker.activity.exact,
      ...(this.tracker.activity.reason ? {reason: this.tracker.activity.reason} : {})});
  }
  nextSweep = 1_000_000 + WORKROOM_ACTIVITY_SAMPLE_MS;
  /** Output between sweeps (a write is always later than the sweep before it, as on a real clock). */
  write(text: string) { this.now += 1; this.out(text); }
  out(text: string) { this.screen.write(text, ++this.seq); this.lastOutputAt = this.now; }
  submit() { this.turn++; this.apply({type: 'submit', at: this.now, turn: this.turn}); }
  keys() { this.turn++; this.apply({type: 'keys', at: this.now, turn: this.turn}); }
  async sweep() {
    let rows: string[] | null | undefined, program;
    if (workroomSampleWantsRows(this.memory, this.lastOutputAt)) {
      rows = (await this.screen.plainRows())?.rows ?? null;
      if (this.options.program !== false) program = this.screen.programSignals();
    }
    for (const input of workroomSampleInputs(this.memory, {at: this.now, turn: this.turn, lastOutputAt: this.lastOutputAt, rows, ...(program ? {program} : {})},
      undefined, {workFilter: this.options.workFilter})) this.apply(input);
  }
  /** Advance `ms`, writing `each(t)` every `everyMs` and sweeping every second. */
  async run(ms: number, everyMs = 100, each?: (t: number) => string | null) {
    for (let t = 0; t < ms; t += everyMs) {
      this.now += everyMs;
      const chunk = each?.(t);
      if (chunk) this.out(chunk);
      while (this.now >= this.nextSweep) { await this.sweep(); this.nextSweep += WORKROOM_ACTIVITY_SAMPLE_MS; }
    }
  }
  get state() { return this.tracker.activity; }
}

describe('program status parsing (OSC 7501, 9, 777)', () => {
  test('OSC 7501 reports: states, wait kinds, text, and what is not the program\'s own', () => {
    expect(parseWorkroomProgramReport('state=blocked:kind=permission')).toEqual({state: 'blocked', kind: 'permission'});
    expect(parseWorkroomProgramReport(' state = working : progress=40 ')).toEqual({state: 'working'});
    expect(parseWorkroomProgramReport(`state=error:msg=${b64('API 키가 만료됐습니다   다시 로그인하세요')}`)).toEqual({state: 'error', text: 'API 키가 만료됐습니다 다시 로그인하세요'});
    expect(parseWorkroomProgramReport('state=clear')).toEqual({state: 'idle'});
    // kind only with blocked; a child's record, a query, an unknown state, a control character → not a report
    expect(parseWorkroomProgramReport('state=done:kind=permission')).toEqual({state: 'done'});
    expect(parseWorkroomProgramReport('state=blocked:id=child/1')).toBeNull();
    expect(parseWorkroomProgramReport('?')).toBeNull();
    expect(parseWorkroomProgramReport('state=sleeping')).toBeNull();
    expect(parseWorkroomProgramReport(`state=error:msg=${b64('a\u0007b')}`)).toBeNull();
    expect(parseWorkroomProgramReport(`state=error:msg=${b64('line one\nline two')}`)).toBeNull();
    expect(parseWorkroomProgramReport(`state=error:msg=${'A'.repeat(5000)}`)).toBeNull();
  });
  test('OSC 9 progress versus a message; OSC 777 notify only', () => {
    expect(parseWorkroomOsc9('4;3')).toEqual({progress: true});
    expect(parseWorkroomOsc9('4;1;40')).toEqual({progress: true});
    expect(parseWorkroomOsc9('4;0')).toEqual({progress: false});
    expect(parseWorkroomOsc9('Task done')).toEqual({attention: true});
    expect(parseWorkroomOsc9('9;C:\\path')).toBeNull();
    expect(workroomOsc777Attention('notify;Gemini;done')).toBe(true);
    expect(workroomOsc777Attention('preexec')).toBe(false);
  });
  test('the work key blanks idle animation but keeps text', () => {
    expect(workroomRowsWorkKey(['⠋ Waiting 12:00:01'])).toBe(workroomRowsWorkKey(['⠙ Waiting 12:00:02']));
    expect(workroomRowsWorkKey(['> fix the bug'])).not.toBe(workroomRowsWorkKey(['> fix the bugs']));
  });
});

describe('program-reported state through the headless screen (S09)', () => {
  test('ESC]7501;state=blocked:kind=permission ESC\\ is an exact needs-answer within one sweep, kept until answered', async () => {
    const rig = new Rig();
    await rig.run(6_000); // starting → idle
    rig.submit();
    await rig.run(2_000, 100, t => `working ${t}\r\n`);
    expect(rig.state.state).toBe('working');
    rig.write(`Allow edit to main.go? (y/n)${ESC}]7501;state=blocked:kind=permission${ST}`);
    await rig.run(1_000);
    expect(rig.state).toMatchObject({state: 'needs-answer', exact: true});
    // No question pattern on screen and no output: still waiting (a screen sample cannot end a program's wait).
    await rig.run(10_000);
    expect(rig.state.state).toBe('needs-answer');
    rig.keys();
    expect(rig.state.state).toBe('working');
    expect(rig.screen.programSignals().report).toEqual({state: 'blocked', kind: 'permission'});
  });

  test('done and error reports end the turn exactly; an error carries its line as the reason', async () => {
    const rig = new Rig();
    await rig.run(6_000);
    rig.submit();
    await rig.run(2_000, 100, t => `step ${t}\r\n`);
    rig.write(`${ESC}]7501;state=done${BEL}`);
    await rig.run(1_000);
    expect(rig.state).toMatchObject({state: 'turn-finished', exact: true});
    expect(rig.state.reason).toBeUndefined();
    rig.submit();
    await rig.run(2_000, 100, t => `again ${t}\r\n`);
    rig.write(`${ESC}]7501;state=error:msg=${b64('quota exceeded')}${ST}`);
    await rig.run(1_000);
    expect(rig.state).toMatchObject({state: 'turn-finished', exact: true, reason: {kind: 'other', text: 'quota exceeded'}});
  });

  test('a done report at start-up or while idle finishes nothing', async () => {
    const rig = new Rig();
    rig.write(`ready${ESC}]7501;state=done${ST}`);
    await rig.run(6_000);
    expect(rig.states.map(s => s.state)).not.toContain('turn-finished');
  });

  test('working reported (or an OSC 9;4 progress bar) holds off the quiet rule; done after it is exact', async () => {
    const rig = new Rig();
    await rig.run(6_000);
    rig.submit();
    rig.write(`${ESC}]9;4;3${BEL}running tests`);
    await rig.run(20_000); // silent for 20 s: without the report this would be a guessed turn end after 3 s
    expect(rig.state.state).toBe('working');
    rig.write(`${ESC}]9;4;0${BEL}${ESC}]7501;state=done${ST}`);
    await rig.run(1_000);
    expect(rig.state).toMatchObject({state: 'turn-finished', exact: true});
    expect(rig.states.filter(s => s.state === 'turn-finished').length).toBe(1);
  });

  test('a ring (BEL, OSC 9 message, OSC 777 notify) followed by quiet is a guessed end sooner, never an exact one', async () => {
    for (const ring of [BEL, `${ESC}]9;Gemini finished${BEL}`, `${ESC}]777;notify;Qwen;done${ST}`]) {
      const rig = new Rig();
      await rig.run(6_000);
      rig.submit();
      await rig.run(2_000, 100, t => `answer ${t}\r\n`);
      rig.write(`done.${ring}`);
      const at = rig.now;
      await rig.run(2_000);
      expect(rig.state, JSON.stringify(ring)).toMatchObject({state: 'turn-finished', exact: false});
      expect(rig.states.at(-1)!.at - at).toBeLessThan(3_000);
    }
  });

  test('with no program signals the sampler behaves as before (Claude/Codex path)', async () => {
    const rig = new Rig({program: false});
    await rig.run(6_000);
    rig.submit();
    rig.write(`${ESC}]7501;state=blocked:kind=permission${ST}`);
    await rig.run(2_000);
    expect(rig.state.state).toBe('working');
    await rig.run(3_000);
    expect(rig.state).toMatchObject({state: 'turn-finished', exact: false});
  });
});

describe('work filter for generic CLIs (S09)', () => {
  const spinner = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
  const frame = (t: number) => `\r${spinner[Math.floor(t / 100) % spinner.length]} Ready ${new Date(Date.UTC(2026, 0, 1, 9, 0, Math.floor(t / 1000))).toISOString().slice(11, 19)}`;

  test('a braille spinner and a 1 Hz clock for 10 s never read as working', async () => {
    const rig = new Rig({workFilter: true});
    await rig.run(6_000);
    expect(rig.state.state).toBe('idle');
    await rig.run(10_000, 100, frame);
    expect(rig.states.map(s => s.state)).not.toContain('working');
  });

  test('the same stream without the filter does (the filter is what keeps it idle)', async () => {
    const rig = new Rig({workFilter: false});
    await rig.run(6_000);
    await rig.run(10_000, 100, frame);
    expect(rig.states.map(s => s.state)).toContain('working');
  });

  test('real text output still reads as working with the filter', async () => {
    const rig = new Rig({workFilter: true});
    await rig.run(6_000);
    await rig.run(6_000, 200, t => `compiling module ${t}\r\n`);
    expect(rig.state.state).toBe('working');
  });
});
