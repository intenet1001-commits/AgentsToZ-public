/**
 * K-2a (docs/design/agentstoz-unified-upgrade-2026-11-04/DESIGN.md K): the conflict and failure reviews hand the work to
 * any installed AI, not only Codex and Claude. They were limited because a Hermes first request went out as `chat -q`,
 * Hermes's one-shot mode, which closed the session after one answer; K-1 (tests/hermes-first-request.test.ts) now starts
 * Hermes interactive and types the request once.
 *
 * With Hermes offered, its 「Hermes · Claude」/「Hermes · Codex」 choices (src/hermesVariants.ts) appear in the same menu, so
 * the chosen variant must reach the start: dropping it would silently run the default Hermes model instead.
 * Source pins, like tests/dock-notices-sessions.test.ts: the launch itself is covered by the project conflict E2E.
 */
import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';

const read=(path:string)=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const app=read('src/App.tsx'),panel=read('src/ProjectMemoryPanel.tsx');

test('no conflict or failure review limits the AI choice to Codex and Claude',()=>{
  for(const source of [app,panel])expect(source).not.toMatch(/agents=\{\[\s*'codex',\s*'claude'\s*\]\}/);
  for(const testId of ['memory-conflict-terminal-launcher','memory-error-terminal-launcher'])expect(panel).toContain(`testId="${testId}"`);
  expect(app).toContain('testId="worktree-conflict-terminal-launcher"');
});

test('the Hermes variant chosen in the menu reaches the Workroom start on every review',()=>{
  expect(panel).toContain('onRunConflictReview?: (agent: AiTerminalAgent, prompt: string, variant?: HermesVariant) => Promise<unknown>;');
  expect(panel).toContain('onOpen={(agent, variant) => onRunConflictReview(agent, projectMemoryConflictTerminalPrompt(folderPath, memoryConflict), variant)}');
  expect(panel).toMatch(/onOpen=\{\(agent,\s*variant\)=>onRunConflictReview\(agent,\[[\s\S]*?\]\.join\('\\n'\),variant\)\}/);
  expect(app).toContain('onRunConflictReview={(agent, prompt, variant) => openProjectTerminal(sel, agent, undefined, prompt, false, variant)}');
  expect(app).toMatch(/testId="worktree-conflict-terminal-launcher"[\s\S]{0,200}onOpen=\{\(agent,variant\)=>openProjectTerminal\(portItem,agent,wt,\[[\s\S]*?\]\.join\('\\n'\),false,variant\)\}/);
});
