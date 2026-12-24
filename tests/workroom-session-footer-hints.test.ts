import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {workroomMemoryAlertShown, workroomMemorySettingsHint, workroomSaveBlockedHint} from '../src/workroomSessionStatus';

const base = {needsCheck: false, sendUnknown: false, waiting: false, error: false, busy: false, initialized: true, unavailable: false};

test('a failed save is called a failure, an unconfirmed one is not', () => {
  expect(workroomSaveBlockedHint({...base, needsCheck: true, saveState: 'failed'})).toContain('실패했습니다');
  expect(workroomSaveBlockedHint({...base, needsCheck: true, saveState: 'unconfirmed'})).toContain('확인하지 못했습니다');
  expect(workroomSaveBlockedHint({...base, sendUnknown: true})).toContain('결과를 모릅니다');
  expect(workroomSaveBlockedHint({...base, waiting: true})).toContain('기다리는 중');
  expect(workroomSaveBlockedHint({...base, initialized: false})).toContain('준비되지 않았습니다');
  expect(workroomSaveBlockedHint(base)).toBe('');
});

test('a phone is not pointed at a 「메인 창」', () => {
  expect(workroomMemorySettingsHint(true)).not.toContain('메인 창');
  expect(workroomMemorySettingsHint(false)).toContain('메인 창');
});

test('an error or a save to check is shown in the footer while the memory popover is closed', () => {
  const closed = {popoverOpen: false, dialogOpen: false, error: false, needsCheck: false, sendUnknown: false};
  expect(workroomMemoryAlertShown(closed)).toBe(false);
  for (const key of ['error', 'needsCheck', 'sendUnknown'] as const) {
    expect(workroomMemoryAlertShown({...closed, [key]: true})).toBe(true);
    // The open popover or the exit dialog already shows the same text.
    expect(workroomMemoryAlertShown({...closed, [key]: true, popoverOpen: true})).toBe(false);
    expect(workroomMemoryAlertShown({...closed, [key]: true, dialogOpen: true})).toBe(false);
  }
  const footer = readFileSync(new URL('../src/WorkroomSessionFooter.tsx', import.meta.url), 'utf8');
  expect(footer).toContain('{memoryAlert&&<div className="workroom-memory-alert" data-testid="workroom-memory-alert">');
  expect(readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8')).toContain('usageReadable={!remote} phone={!!remote}');
});
