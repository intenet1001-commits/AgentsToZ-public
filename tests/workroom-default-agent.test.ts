import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {WORKROOM_LAUNCH_CHOICES} from '../src/hermesVariants';
import {orderWorkroomLaunchChoices, parseWorkroomDefaultChoice, readWorkroomDefaultChoice, WORKROOM_DEFAULT_AGENT_KEY, writeWorkroomDefaultChoice} from '../src/workroomDefaultAgent';

const root = join(import.meta.dir, '..');
const memoryStorage = () => {
  const values = new Map<string, string>();
  return {values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), removeItem: (key: string) => void values.delete(key)};
};

test('only a launch the Workroom knows is a default; anything else reads as no setting', () => {
  for (const choice of ['codex', 'claude', 'hermes', 'hermes:claude', 'hermes:codex', 'agy']) expect(parseWorkroomDefaultChoice(choice)).toBe(choice);
  for (const bad of ['', 'gpt', 'hermes:gpt', 'codex ', null, 3, {}, 'x'.repeat(41)]) expect(parseWorkroomDefaultChoice(bad)).toBeNull();
});

test('the setting is saved, read back, cleared, and a stored value that is no longer a launch is ignored', () => {
  const storage = memoryStorage();
  expect(readWorkroomDefaultChoice(storage)).toBeNull();
  writeWorkroomDefaultChoice('claude', storage);
  expect(storage.values.get(WORKROOM_DEFAULT_AGENT_KEY)).toBe('claude');
  expect(readWorkroomDefaultChoice(storage)).toBe('claude');
  writeWorkroomDefaultChoice(null, storage);
  expect(readWorkroomDefaultChoice(storage)).toBeNull();
  expect(() => writeWorkroomDefaultChoice('gpt', storage)).toThrow();
  expect(storage.values.size).toBe(0);
  storage.values.set(WORKROOM_DEFAULT_AGENT_KEY, 'retired-ai');
  expect(readWorkroomDefaultChoice(storage)).toBeNull();
  // Storage that throws (private mode, a blocked webview) is simply no setting.
  expect(readWorkroomDefaultChoice({getItem: () => { throw new Error('blocked'); }})).toBeNull();
});

test('the default is listed first and the rest keep their order; no or an unknown default changes nothing', () => {
  expect(orderWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES, null)).toEqual([...WORKROOM_LAUNCH_CHOICES]);
  expect(orderWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES, 'gpt')).toEqual([...WORKROOM_LAUNCH_CHOICES]);
  const claudeFirst = orderWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES, 'claude');
  expect(claudeFirst[0]).toBe('claude');
  expect(claudeFirst.slice(1)).toEqual(WORKROOM_LAUNCH_CHOICES.filter(choice => choice !== 'claude'));
  expect(orderWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES, 'hermes:claude')[0]).toBe('hermes:claude');
  expect(claudeFirst).toHaveLength(WORKROOM_LAUNCH_CHOICES.length);
});

test('the Workroom opens with the default, lists it first, and the phone never reads this Mac’s setting', () => {
  const panel = readFileSync(join(root, 'src/AiTerminalPanel.tsx'), 'utf8');
  // A window with no pick of its own starts at the default (Codex only when there is none).
  expect(panel).toContain("const fallback=initialDefault?.agent??'codex';");
  expect(panel).toContain('const initialDefault=useMemo(()=>{if(remote)return null;');
  expect(panel).toContain('const defaultChoice=useWorkroomDefaultChoice(!remote);');
  expect(panel).toContain('orderWorkroomLaunchChoices(WORKROOM_LAUNCH_CHOICES,defaultChoice)');
  // The phone list is its own Mac's answer (wr-start-choice): never ordered by this Mac's default.
  expect(panel).toContain('remote?remoteLaunchChoiceItems(remoteChoicesHere?remoteLaunchChoices:null)');
  expect(panel).toContain('data-testid="workroom-default-agent"');
  for (const file of ['src/remoteControlMobilePage.ts', 'src/RemoteControlPortal.tsx']) {
    let source = '';
    try { source = readFileSync(join(root, file), 'utf8'); } catch { continue; }
    expect(source).not.toContain('workroomDefaultAgent');
  }
});

test('앱 설정 carries the one select that changes it (moved from 아젠투지 설정, 2026-11-13)', () => {
  const settings = readFileSync(join(root, 'src/AppearanceSettings.tsx'), 'utf8');
  expect(settings).toContain('<WorkroomDefaultAgentSetting buttonClass={select}/>');
  expect(readFileSync(join(root, 'src/ControlProfilePanel.tsx'), 'utf8')).not.toContain('<WorkroomDefaultAgentSetting');
  const row = readFileSync(join(root, 'src/WorkroomDefaultAgentSetting.tsx'), 'utf8');
  expect(row).toContain('aria-label="워크룸 새 세션 AI"');
  expect(row).toContain('writeWorkroomDefaultChoice(value)');
});
