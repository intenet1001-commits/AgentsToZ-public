import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {WORKROOM_ENTRY_SESSION_WAIT_MS,workroomEntrySessionLoading} from '../src/aiTerminalEntry';

// Desk review 3921 ⑤a/⑤b: a Workroom window opened on a session that had already started showed the launcher, with a
// live 「작업 시작」, for ~1 s until its first session list answered. The browser e2e is
// tests/workroom-popout-entry-loading.e2e.mjs; this pins the rule and its wiring.
describe('a window opened on an already started session',()=>{
  test('waits while the entry session is selected and not yet listed',()=>{
    expect(workroomEntrySessionLoading({awaiting:'s1',selected:'s1',listed:false,failed:false})).toBe(true);
  });
  test('stops waiting once the session is in the list, another is selected, the list dropped it, or the list failed',()=>{
    expect(workroomEntrySessionLoading({awaiting:'s1',selected:'s1',listed:true,failed:false})).toBe(false);
    expect(workroomEntrySessionLoading({awaiting:'s1',selected:'s2',listed:false,failed:false})).toBe(false);
    expect(workroomEntrySessionLoading({awaiting:'s1',selected:'',listed:false,failed:false})).toBe(false);
    expect(workroomEntrySessionLoading({awaiting:'s1',selected:'s1',listed:false,failed:true})).toBe(false);
  });
  test('a window opened without a session never waits',()=>{
    expect(workroomEntrySessionLoading({awaiting:'',selected:'',listed:false,failed:false})).toBe(false);
  });
  test('the wait is bounded',()=>{
    expect(WORKROOM_ENTRY_SESSION_WAIT_MS).toBeGreaterThan(2_000);
    expect(WORKROOM_ENTRY_SESSION_WAIT_MS).toBeLessThanOrEqual(10_000);
  });
  test('the panel swaps its launcher for the placeholder and holds 작업 시작 while waiting (desktop window only)',()=>{
    const panel=readFileSync(new URL('../src/AiTerminalPanel.tsx',import.meta.url),'utf8');
    expect(panel).toContain('if(popout&&!remote)setAwaitingEntrySession(entry.sessionId??\'\');');
    expect(panel).toContain('const canLaunch=canStart&&!entryLoading&&');
    expect(panel).toContain('{!fullscreen&&!entryLoading&&<header className="ai-terminal-head">');
    expect(panel).toContain('{!fullscreen&&entryLoading&&<p className="ai-terminal-hint ai-terminal-session-view-loading" role="status" data-testid="workroom-entry-session-loading">세션을 불러오는 중…</p>}');
  });
});
