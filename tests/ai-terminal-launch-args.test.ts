import {describe, expect, test} from 'bun:test';
import {aiTerminalLaunchArgs, startupUpdateCheckOff} from '../src/aiTerminalLaunchArgs';

/**
 * 2026-12-11, cross-device P0 ①: every OPS worker is unattended — nobody on the receiving Mac answers its screen — so Codex's
 * startup update menu would hold the receiver's whole OPS queue. Only the effort helper had it off before.
 */
const OFF = ['-c', 'check_for_update_on_startup=false'];
const has = (args: string[]) => args.some((arg, i) => arg === OFF[0] && args[i + 1] === OFF[1]);
const codex = (opsWorker: Parameters<typeof aiTerminalLaunchArgs>[9], bypass = false) =>
  aiTerminalLaunchArgs('codex', 'session_1', '작업', bypass, null, null, false, null, null, opsWorker);

describe('the Codex startup update check is off for every unattended worker', () => {
  test.each([true, 'ceo', 'question', 'effort-helper'] as const)('OPS worker %p turns it off', opsWorker => {
    const args = codex(opsWorker);
    expect(has(args)).toBe(true);
    // Before the permission flags and the prompt, beside the other config overrides.
    expect(args.indexOf('check_for_update_on_startup=false')).toBeLessThan(args.indexOf('--ask-for-approval'));
    expect(args.slice(-2)).toEqual(['--', '작업']);
  });

  test('a person\'s own Workroom and a team member keep the person\'s setting', () => {
    expect(has(codex(false))).toBe(false);
    expect(has(codex('team-member'))).toBe(false);
    expect(codex(false)).toEqual(aiTerminalLaunchArgs('codex', 'session_1', '작업'));
  });

  test('a bypass launch stays byte-identical (an OPS worker never starts as one)', () => {
    expect(codex(true, true)).toEqual(aiTerminalLaunchArgs('codex', 'session_1', '작업', true));
    expect(startupUpdateCheckOff(true, true)).toBe(false);
    expect(startupUpdateCheckOff('effort-helper', true)).toBe(true);
  });

  test('the question worker keeps its read-only sandbox with the check off', () => {
    const args = codex('question');
    expect(args.slice(args.indexOf('--ask-for-approval'), args.indexOf('--ask-for-approval') + 4)).toEqual(['--ask-for-approval', 'never', '--sandbox', 'read-only']);
  });

  test('other CLIs get no Codex config key', () => {
    for (const agent of ['claude', 'hermes', 'agy'] as const)
      expect(aiTerminalLaunchArgs(agent, 'session_1', '작업', false, null, null, false, null, null, true).join(' ')).not.toContain('check_for_update_on_startup');
  });
});
