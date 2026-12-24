import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  INTERNET_APPROVAL_PRESET_KEY,
  describeInternetApprovalPrefill,
  parseInternetApprovalPreset,
  prefillFromPreset,
  readInternetApprovalPreset,
  rememberInternetApproval,
} from '../src/internetApprovalPreset';
import { ALL_WORKROOM_TARGETS } from '../src/workroomApprovalScope';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

const options = [{ value: ALL_WORKROOM_TARGETS, label: '현재 목록의 모든 프로젝트' }, { value: 'port:a', label: 'A 프로젝트' }];

// 2026-11-01: every new phone meant ticking the workroom grant, its scope, each feature and the Codex box one by
// one. The person asked for it to be one step next time — pre-selected from their own last approval.
describe('Mac approval of a phone: pre-select the last approved permissions', () => {
  test('external session access is not remembered for another phone or project', () => {
    const storage = memoryStorage();
    rememberInternetApproval({workroom:true, scope:'target:a', workspaceScopes:['voice.use','external-sessions.read'], historyScopes:[]}, storage);
    expect(readInternetApprovalPreset(storage)?.workspaceScopes).toEqual(['voice.use']);
    expect(storage.data.get(INTERNET_APPROVAL_PRESET_KEY)).not.toContain('external-sessions.read');
  });
  test('project automation needs a new choice on every phone, including when restoring a stored preset', () => {
    const storage = memoryStorage({[INTERNET_APPROVAL_PRESET_KEY]:JSON.stringify({
      workroom:true, scope:'port:a', workspaceScopes:['voice.use','automation.manage'], historyScopes:[], task:false,
    })});
    const restored=readInternetApprovalPreset(storage);
    expect(prefillFromPreset(restored,options,true)?.workspaceScopes).toEqual(['voice.use']);
    rememberInternetApproval({workspaceScopes:['automation.manage','voice.use']},storage);
    expect(storage.data.get(INTERNET_APPROVAL_PRESET_KEY)).not.toContain('automation.manage');
    expect(readInternetApprovalPreset(storage)?.workspaceScopes).toEqual(['voice.use']);
  });
  test('the stored value is read strictly: unknown scopes are dropped, a set with no grant is nothing', () => {
    expect(parseInternetApprovalPreset(null)).toBeNull();
    expect(parseInternetApprovalPreset('{not json')).toBeNull();
    expect(parseInternetApprovalPreset(JSON.stringify({ workroom: false, conversation: false, task: false }))).toBeNull();
    const parsed = parseInternetApprovalPreset(JSON.stringify({
      workroom: true, scope: 'port:a', workspaceScopes: ['voice.use', 'admin.everything', 'voice.use'],
      historyScopes: ['nope'], conversation: 'yes', task: true,
    }));
    expect(parsed).toEqual({ workroom: true, scope: 'port:a', workspaceScopes: ['voice.use'], historyScopes: [], task: true });
  });

  test('an approval writes the whole set; a later save on an approved phone updates only its own fields', () => {
    const storage = memoryStorage();
    rememberInternetApproval({ workroom: true, scope: ALL_WORKROOM_TARGETS, workspaceScopes: ['voice.use', 'meta-memory.manage'], historyScopes: [] }, storage);
    rememberInternetApproval({ task: false }, storage);
    expect(readInternetApprovalPreset(storage)).toEqual({
      workroom: true, scope: ALL_WORKROOM_TARGETS, workspaceScopes: ['voice.use', 'meta-memory.manage'], historyScopes: [], task: false,
    });
    // An approval without the workroom forgets the workroom half instead of keeping a stale grant.
    rememberInternetApproval({ task: true, workroom: false, workspaceScopes: [], historyScopes: [] }, storage);
    expect(readInternetApprovalPreset(storage)).toEqual({ workroom: false, scope: ALL_WORKROOM_TARGETS, workspaceScopes: [], historyScopes: [], task: true });
    // Nothing granted at all: the key is removed rather than kept as an empty preset.
    rememberInternetApproval({ task: false }, storage);
    expect(storage.data.has(INTERNET_APPROVAL_PRESET_KEY)).toBe(false);
  });

  test('a remembered scope this Mac no longer offers is left blank, never replaced by another target', () => {
    const preset = { workroom: true, scope: 'port:gone', workspaceScopes: ['voice.use' as const], historyScopes: [], task: true };
    const prefill = prefillFromPreset(preset, options, false)!;
    expect(prefill.scope).toBe('');
    expect(prefill.scopeMissing).toBe(true);
    // The production gate for Codex task execution is closed in this build: never pre-select it.
    expect(prefill.task).toBe(false);
    expect(describeInternetApprovalPrefill(prefill, options)).toContain('워크룸(범위는 다시 선택)');
    expect(prefillFromPreset(null, options, true)).toBeNull();
  });

  test('the card says what was pre-selected and that nothing applies before the code and approval', () => {
    const prefill = prefillFromPreset({ workroom: true, scope: 'port:a', workspaceScopes: ['voice.use', 'records.read'], historyScopes: [], task: true }, options, true)!;
    const text = describeInternetApprovalPrefill(prefill, options);
    expect(text).toContain('워크룸(A 프로젝트)');
    expect(text).toContain('모바일 기능 2개');
    expect(text).toContain('Codex 작업');
    expect(text).not.toContain('지속형 Codex 대화');
    expect(text).toContain('코드를 확인하고 승인해야 적용됩니다');
  });

  test('the dialog pre-selects once per phone, shows the summary with a clear button, and remembers every save', () => {
    const dialog = readFileSync(new URL('../src/InternetQrRemoteControlDialog.tsx', import.meta.url), 'utf8');
    // Once per pending phone, without overwriting a box the person already changed.
    expect(dialog).toContain('prefillAppliedRef.current.has(session.sessionId)');
    expect(dialog).toContain("sessionId in current ? current");
    // Waits for the workroom targets so a remembered scope is not misread as gone.
    expect(dialog).toContain('preset.workroom && workroomOptions.length === 0 && !workroomOptionError');
    expect(dialog).toContain('data-testid="internet-approval-prefill"');
    expect(dialog).toContain('data-testid="clear-internet-approval-prefill"');
    // Remembered after a workroom grant succeeds, after an approval, and after a Codex scope change — each also mirrored to
    // the sidecar as a Screen-registered device's default scope (2026-12-07, owner decisions 2 and 3).
    expect(dialog).toContain('rememberAndMirrorInternetApproval({workroom:true,scope,workspaceScopes,historyScopes})');
    expect(dialog).toContain('rememberAndMirrorInternetApproval({task:grantTaskScope');
    // The conversation box is not offered any more (2026-11-09) and the preset has no field for it.
    expect(dialog).toContain('rememberAndMirrorInternetApproval({task:nextTaskScope})');
    expect(dialog).not.toContain('rememberAndMirrorInternetApproval({conversation');
    // No save bypasses the mirror.
    expect(dialog).not.toMatch(/\brememberInternetApproval\(/);
    // The wire field stays: a new phone is approved with the conversation scope off, never on.
    expect(dialog).toContain('const grantConversationScope = false;');
    // Approval itself is unchanged: the exact 6-digit code is still required first.
    expect(dialog).toContain('if (entered !== session.sasCode)');
  });

  // 2026-11-09: the preset lost its conversation field. A Mac that remembered an approval before that still holds it.
  test('a preset stored with the old conversation flag still parses, and the next save never writes it as true', () => {
    const old = JSON.stringify({ workroom: true, scope: 'port:a', workspaceScopes: ['voice.use'], historyScopes: [], conversation: true, task: false });
    const storage = memoryStorage({ [INTERNET_APPROVAL_PRESET_KEY]: old });
    const preset = readInternetApprovalPreset(storage)!;
    expect(preset).toEqual({ workroom: true, scope: 'port:a', workspaceScopes: ['voice.use'], historyScopes: [], task: false });
    expect('conversation' in preset).toBe(false);
    // The card names only what is pre-selected: the workroom half, not the dropped Codex conversation.
    const text = describeInternetApprovalPrefill(prefillFromPreset(preset, options, true)!, options);
    expect(text).toContain('워크룸(A 프로젝트)');
    expect(text).not.toContain('대화 ·');
    expect(text).not.toContain('지속형 Codex 대화');
    // An old preset whose only grant was the conversation is nothing to pre-select now.
    expect(parseInternetApprovalPreset(JSON.stringify({ workroom: false, conversation: true, task: false }))).toBeNull();
    // The next save rewrites the set without the old key.
    rememberInternetApproval({ task: false }, storage);
    const stored = JSON.parse(storage.data.get(INTERNET_APPROVAL_PRESET_KEY)!);
    expect(stored).toEqual({ workroom: true, scope: 'port:a', workspaceScopes: ['voice.use'], historyScopes: [], task: false });
    expect(stored.conversation).toBeUndefined();
    // Even a caller that still passes the old flag cannot store it.
    rememberInternetApproval({ conversation: true } as unknown as Parameters<typeof rememberInternetApproval>[0], storage);
    expect(storage.data.get(INTERNET_APPROVAL_PRESET_KEY)).not.toContain('conversation');
  });
});
