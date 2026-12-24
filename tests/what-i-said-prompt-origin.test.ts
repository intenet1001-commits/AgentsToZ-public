import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  WhatISaidPromptOriginRegistry,
  isAgentsToZMachinePrompt,
  whatISaidPromptFingerprint,
} from '../src/whatISaidPromptOriginRegistry';
import { effortHelperJobInstruction } from '../src/computerUseEffortHelper';

const roots: string[] = [];
const apiSource = readFileSync(new URL('../api-server.ts', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const panelSource = readFileSync(new URL('../src/WhatISaidPanel.tsx', import.meta.url), 'utf8');
const storeSource = readFileSync(new URL('../src/whatISaidStore.ts', import.meta.url), 'utf8');
const rustSource = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
const migration = readFileSync(
  new URL('../supabase/migrations/20260902010000_what_i_said_memory_sync_and_search.sql', import.meta.url),
  'utf8',
);

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('What-I-said explicit prompt origin', () => {
  test('prompts AgentsToZ writes itself are 아젠투지 전달, never 직접 입력 (2026-12-12 device check)', () => {
    const root = mkdtempSync(join(tmpdir(), 'agentstoz-prompt-origin-'));
    roots.push(root);
    const registry = new WhatISaidPromptOriginRegistry(root);
    const helper = effortHelperJobInstruction(`ej_${'a'.repeat(32)}`);
    // No registry evidence at all, delivered as an ordinary user message: still AgentsToZ's own text.
    expect(registry.classify(helper, '2026-12-12T03:23:00Z', 'user-message')).toBe('agentstoz');
    expect(registry.classify(`  [AgentsToZ 팀 작전 · 팀원 m1]\n일`, '2026-12-12T03:23:00Z', 'user-message')).toBe('agentstoz');
    expect(isAgentsToZMachinePrompt('[AgentsToZ AI 대직 · ShadowLoop]\n문의')).toBe(true);
    // A person mentioning the mark mid-sentence, or an unknown mark, is not AgentsToZ's text.
    expect(isAgentsToZMachinePrompt('이거 [AgentsToZ 에포트 도우미] 왜 떠?')).toBe(false);
    expect(isAgentsToZMachinePrompt('[AgentsToZ 아무거나] 해줘')).toBe(false);
    expect(registry.classify('[AgentsToZ 아무거나] 해줘', '2026-12-12T03:23:00Z', 'user-message')).toBe('unknown');
  });

  test('stores only a fingerprint and requires delivery evidence for general user messages', () => {
    const root = mkdtempSync(join(tmpdir(), 'agentstoz-prompt-origin-'));
    roots.push(root);
    const registry = new WhatISaidPromptOriginRegistry(root);
    const prompt = '코드를 확인하고 테스트해줘';

    // No evidence-era boundary yet: historical input cannot honestly be called human.
    expect(registry.classify(prompt, '2026-09-02T09:00:00Z')).toBe('unknown');
    registry.register(prompt, '2026-09-02T10:00:00Z');

    expect(registry.classify(`  ${prompt}\n`, '2026-09-02T10:01:00Z')).toBe('agentstoz');
    expect(registry.classify('출처를 모르는 새 요청', '2026-09-02T10:01:00Z')).toBe('unknown');
    expect(registry.classify('일반 사용자 메시지', '2026-09-02T10:01:00Z', 'user-message')).toBe('human');
    expect(registry.classify('예약 실행 지시', '2026-09-02T10:01:00Z', 'automated')).toBe('unknown');
    expect(registry.classify('과거 요청', '2026-09-01T10:00:00Z')).toBe('unknown');

    const stored = readFileSync(registry.filePath, 'utf8');
    expect(stored).toContain(whatISaidPromptFingerprint(prompt));
    expect(stored).not.toContain(prompt);
  });

  test('keeps repeated copy evidence and does not infer app provenance outside its submit window', () => {
    const root = mkdtempSync(join(tmpdir(), 'agentstoz-prompt-origin-repeat-'));
    roots.push(root);
    const prompt = '/remember_session /project';
    const registry = new WhatISaidPromptOriginRegistry(root);
    registry.register(prompt, '2026-09-02T10:00:00Z');
    registry.register(prompt, '2026-09-02T14:00:00Z');

    expect(registry.classify(prompt, '2026-09-02T10:01:00Z')).toBe('agentstoz');
    expect(registry.classify(prompt, '2026-09-02T14:01:00Z')).toBe('agentstoz');
    expect(registry.classify(prompt, '2026-09-02T12:00:00Z')).toBe('unknown');

    const reloaded = new WhatISaidPromptOriginRegistry(root);
    expect(reloaded.classify(prompt, '2026-09-02T10:01:00Z')).toBe('agentstoz');
  });

  test('threads explicit origin through copy, collection, local/remote storage, and filtering', () => {
    expect(appSource).toContain("copyAgentsToZPrompt(buildGitMergeSyncPrompt({");
    expect(apiSource).toContain("'/api/what-i-said/prompt-origin/register'");
    expect(apiSource).toContain('p_prompt_origin: input.origin');
    expect(rustSource).toContain('("POST", "/api/what-i-said/prompt-origin/register")');
    expect(storeSource).toContain("prompt_origin IN ('human', 'agentstoz', 'unknown')");
    expect(migration).toContain("prompt_origin in ('human', 'agentstoz', 'unknown')");
    expect(panelSource).toContain('data-testid="what-i-said-prompt-origin"');
    expect(panelSource).toContain("origin: originFilter === 'all' ? undefined : originFilter");
  });
});
