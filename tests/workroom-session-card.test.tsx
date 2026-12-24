import {expect, test} from 'bun:test';
import React from 'react';
import {readFileSync} from 'node:fs';
import {renderToStaticMarkup} from 'react-dom/server';
import {APP_LANGUAGES} from '../src/i18n';
import {parseSessionRefs} from '../src/sessionCard';
import {WorkroomSessionCardMenuItems} from '../src/WorkroomSessionCardMenu';
import {isWorkroomSessionCardOperation, normalizeWorkroomSessionCard, normalizeWorkroomSessionCardRequest, workroomSessionCard} from '../src/workroomSessionCard';
import {workroomSessionCardCopy} from '../src/workroomSessionCardCopy';

const CLAUDE = 'eb6d8eff-3f61-4fdf-9894-5d6703734b44', NUMBER = 'atzs_' + '0123456789abcdef'.repeat(2), ROOM = 'wr_session_0001';
const facts = {sessionId: ROOM, agent: 'claude', cwd: '/Users/me/product_2026/X', home: '/Users/me', conversationId: CLAUDE, sessionNumber: NUMBER,
  device: '1호', project: {id: 'p1', name: 'X'}, branch: 'feat/y'};
const panel = readFileSync(new URL('../src/AiTerminalPanel.tsx', import.meta.url), 'utf8');
const api = readFileSync(new URL('../api-server.ts', import.meta.url), 'utf8');

test('the host formats a Workroom card with formatSessionCard, and another AI reads every ID back', () => {
  const card = workroomSessionCard(facts);
  expect(card.cardText.split('\n')[0]).toBe(card.cardLine);
  expect(card.cardText).toContain('[아젠투지 세션 카드 v1] 1호 · claude · 대화 claude:' + CLAUDE);
  expect(card.cardText).toContain(`세션 번호 ${NUMBER}`);
  expect(card.cardText).not.toContain('메시지함');
  expect(card.cardText).toContain(`워크룸 세션 ${ROOM}`);
  expect(card.cardText).toContain('~/product_2026/X (feat/y)');
  expect(parseSessionRefs(card.cardText).map(ref => ref.kind).sort()).toEqual(['claude', 'session-number']);
  expect(card).toMatchObject({sessionNumber: NUMBER, conversationId: CLAUDE});
  // Nothing is invented: a generic CLI has no conversation ID, an unknown number is left out.
  const bare = workroomSessionCard({...facts, agent: 'aider', conversationId: 'x-123456', sessionNumber: null, device: null, project: null, branch: null});
  expect(bare).toMatchObject({sessionNumber: null, conversationId: null});
  expect(bare.cardText).toContain('AI: 확인 못 함');
});

test('the local request and the screen read stay strict', () => {
  expect(isWorkroomSessionCardOperation({operation: 'session-card', sessionId: ROOM})).toBe(true);
  expect(normalizeWorkroomSessionCardRequest({operation: 'session-card', sessionId: ROOM})).toEqual({operation: 'session-card', sessionId: ROOM});
  expect(() => normalizeWorkroomSessionCardRequest({operation: 'session-card', sessionId: ROOM, cwd: '/'})).toThrow();
  expect(() => normalizeWorkroomSessionCardRequest({operation: 'session-card', sessionId: '../x'})).toThrow();
  expect(normalizeWorkroomSessionCard({sessionCard: {...workroomSessionCard(facts), sessionNumber: 'atzs_bad'}})).toMatchObject({sessionNumber: null, conversationId: CLAUDE});
  expect(normalizeWorkroomSessionCard({sessionCard: {cardText: ''}})).toBeNull();
  expect(normalizeWorkroomSessionCard(null)).toBeNull();
});

const render = (card: ReturnType<typeof workroomSessionCard> | null | undefined, lang: 'ko' | 'en' = 'ko') =>
  renderToStaticMarkup(<WorkroomSessionCardMenuItems sessionId={ROOM} lang={lang} onNotice={() => {}} initial={card}/>);

test('the menu offers only the IDs the host knows', () => {
  const full = render(workroomSessionCard(facts));
  expect(full).toContain('data-testid="workroom-session-card-copy"');
  expect(full).toContain('>세션 카드 복사<');
  expect(full).toContain('data-testid="workroom-session-number-copy"');
  expect(full).toContain('>세션 번호 복사<');
  expect(full).toContain('data-testid="workroom-conversation-id-copy"');
  expect(full).toContain('>AI 대화 ID 복사<');
  const codex = render(workroomSessionCard({...facts, agent: 'codex', conversationId: null, sessionNumber: null}), 'en');
  expect(codex).toContain('>Copy session card<');
  expect(codex).not.toContain('workroom-session-number-copy');
  expect(codex).not.toContain('workroom-conversation-id-copy');
  // While the card is read, and when the host could not make one, nothing can be copied yet.
  expect(render(undefined)).toMatch(/data-testid="workroom-session-card-copy" disabled=""/);
  expect(render(null)).toContain(workroomSessionCardCopy.ko.unavailable);
});

test('every app language has every label', () => {
  const keys = Object.keys(workroomSessionCardCopy.ko).sort();
  for (const {id} of APP_LANGUAGES) {
    expect(Object.keys(workroomSessionCardCopy[id]).sort()).toEqual(keys);
    for (const value of Object.values(workroomSessionCardCopy[id])) expect(value.trim().length).toBeGreaterThan(0);
    expect(workroomSessionCardCopy[id].copied).toContain('{what}');
  }
});

test('wiring: both Workroom headers carry the menu, and the card comes from a local operation, not the terminal summary', () => {
  expect(panel.match(/<WorkroomSessionCardMenuItems sessionId=\{activeSession\.id\}/g)).toHaveLength(2);
  expect(panel).toContain('testId="workroom-session-card-menu"');
  expect(api).toContain('if(isWorkroomSessionCardOperation(body)){const r=normalizeWorkroomSessionCardRequest(body);');
  expect(api).toMatch(/async function localWorkroomSessionCard\(sessionId:string\)\{[\s\S]*?return workroomSessionCard\(/);
});
