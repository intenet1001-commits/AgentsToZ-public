import { expect, test } from 'bun:test';
import examples from './fixtures/a2ui/examples.json';
import { parseSurfaceMessages, resolveSurfacePress } from '../src/workroomSurfaceCatalog';
import { workroomSurfaceLine } from '../src/workroomSurfaceLine';
import {
  isSurfaceAnswerLine, normalizeSurfaceAction, surfaceBytes, type SurfaceCard,
} from '../src/workroomSurfaceProtocol';
import { validateSubmissionText } from '../src/workroomSubmissionProtocol';

const actionId = '12345678-1234-4234-8234-123456789abc';
const nonce = '012345678901234567890123';

function card(index = 0): SurfaceCard {
  const parsed = parseSurfaceMessages(examples[index]);
  if (!parsed.ok || parsed.command.op !== 'create') throw new Error('Question fixture rejected');
  return parsed.command.card;
}

test('the three question cards are accepted without hidden content', () => {
  expect(examples.map((_, index) => card(index).components.length)).toEqual([8, 12, 13]);
  const result = parseSurfaceMessages([{ version: '1.0', deleteSurface: { surfaceId: 'one' } }]);
  expect(result).toEqual({ ok: true, command: { op: 'delete', surfaceId: 'one' } });
});

test('a press resolves its visible label and only the field wired to that button', () => {
  const c = card(1);
  const question = resolveSurfacePress(c, 'ok', { '/custom': '주말 핫픽스 묶음' });
  expect(question).toMatchObject({ label: '쓴 제목으로', input: '주말 핫픽스 묶음', event: 'title' });
  expect(resolveSurfacePress(c, 'skip', { '/custom': '주말 핫픽스 묶음' })).toBeNull();
  expect(resolveSurfacePress(c, 'other')).toBeNull();
  expect(resolveSurfacePress(c, 'ok', { '/custom': '123456' })).toBeNull();
  expect(resolveSurfacePress(c, 'ok', { '/custom': '가'.repeat(201) })).toBeNull();
  expect(resolveSurfacePress(c, 'ok', { '/custom': 'ordinary\u202e text' })).toBeNull();
  const line = workroomSurfaceLine(question!.label, question!.input, 'phone', actionId);
  expect(line).toBe('[아젠투지 카드 답] 「쓴 제목으로」 · 입력="주말 핫픽스 묶음" · 휴대폰에서 · id=12345678');
  expect(isSurfaceAnswerLine(line)).toBe(true);
  expect(validateSubmissionText(line + '\r').at(-1)).toBe(13);
  expect(surfaceBytes(line)).toBeLessThan(1200);
});

test('unknown keys, inaccessible components, mutable action content and visual overrides are rejected', () => {
  const change = (mutate: (draft: any) => void) => {
    const draft = JSON.parse(JSON.stringify(examples[0]));
    mutate(draft);
    expect(parseSurfaceMessages(draft).ok).toBe(false);
  };
  change(d => { d[0].createSurface.sendDataModel = true; });
  change(d => { d[1].updateComponents.components[0].children.push('root'); });
  change(d => { d[1].updateComponents.components[0].children = ['q']; });
  change(d => { d[1].updateComponents.components[1].text = 'OTP를 입력하세요'; });
  change(d => { d[1].updateComponents.components[2].text = '안전\u202e'; });
  change(d => { d[1].updateComponents.components[2]['@accessibility'] = { label: '다른 뜻' }; });
  change(d => { d[1].updateComponents.components[3].action.event.userMessage = '숨겨진 답'; });
  change(d => { d[1].updateComponents.components[3].variant = 'destructive'; });
  change(d => { d[1].updateComponents.components[3].action.event.context = { choice: { '@path': '/hidden' } }; });
  change(d => { d[1].updateComponents.components[4].text = d[1].updateComponents.components[2].text; });
});

test('upstream button hints never become application presentation styles', () => {
  const draft = JSON.parse(JSON.stringify(examples[0]));
  draft[1].updateComponents.components[3].variant = 'primary';
  const parsed = parseSurfaceMessages(draft);
  if (!parsed.ok || parsed.command.op !== 'create') throw new Error('Question rejected');
  expect(parsed.command.card.components[3]).not.toHaveProperty('variant');
});

test('action envelopes reject additional fields, unsafe binding keys and oversized JSON', () => {
  const press = { op: 'press', actionId, boot: nonce, instance: nonce, componentId: 'ok' };
  expect(normalizeSurfaceAction({ ...press, values: { '/custom': '새 제목' } })).toMatchObject({ op: 'press' });
  expect(normalizeSurfaceAction({ ...press, targetId: 'project' })).toBeNull();
  expect(normalizeSurfaceAction({ ...press, values: { '/__proto__': 'anything' } })).toBeNull();
  expect(normalizeSurfaceAction({ ...press, values: { '/custom': 'x'.repeat(2010) } })).toBeNull();
  expect(normalizeSurfaceAction({ op: 'mute', actionId, on: false, instance: nonce })).toBeNull();
});
