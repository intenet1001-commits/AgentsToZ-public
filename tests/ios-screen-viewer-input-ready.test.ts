/**
 * TestFlight 3921 (iPhone 13): during the Face ID step, before any Mac frame, the viewer toolbar drew 터치/트랙패드, 암호 입력, 키보드 and
 * 스크롤 in full white though a tap did nothing (the input paths guard on `viewer`). They are now dimmed and disabled until a viewer
 * exists and authentication has finished; 접기, 조작법 and 닫기 stay usable.
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const viewer = readFileSync(join(import.meta.dir, '../mobile/ios/App/ScreenViewerView.swift'), 'utf8');
const toolbar = viewer.split('private func toolbarActions(showLabels: Bool) -> some View {')[1]!.split('showingControlsGuide = true')[0]!;

test('the model says when input can reach the Mac', () => {
  expect(viewer).toContain('var inputReady: Bool { viewer != nil && !ended && (connectionPhase == .firstFrame || connectionPhase == .displaying) }');
});

test('the input buttons share one disabled, dimmed group; collapse stays outside it', () => {
  const group = toolbar.split('Group {')[1]!.split('.disabled(!model.inputReady)')[0]!;
  for (const label of ['입력 방식: ', '"암호 입력"', '"텍스트 입력 · 키보드"', '"스크롤 버튼 열기"']) expect(group).toContain(label);
  expect(group).not.toContain('도구 막대 접기');
  expect(toolbar).toContain('.disabled(!model.inputReady)\n            .opacity(model.inputReady ? 1 : 0.4)');
  expect(group).toContain('.disabled(model.waitingForRemoteUnlock)');
});

// Build 4048 (iPhone 13): the same dead controls outside the toolbar group. 「조작법」 stays usable before a connection and
// after one ends, and its 「텍스트 입력 열기」 opened the text bar there; neither ending path closed an open panel; the
// special keys and the scroll arrows drew as live and ended in `viewer?.input(event)` with no viewer.
const section = (start: string, end: string) => viewer.slice(viewer.indexOf(start), viewer.indexOf(end, viewer.indexOf(start) + start.length));

test('the guide opens the text panel only while input can reach the Mac, and says why otherwise', () => {
  const guide = section('    private var controlsGuide: some View {', '    private func show(_ next: Panel) {');
  const open = guide.slice(guide.indexOf('Button("텍스트 입력 열기"'));
  expect(open).toContain('.disabled(!model.inputReady)');
  expect(open).toContain('if !model.inputReady {');
  expect(open).toContain('"연결이 끝나 지금은 Mac에 입력할 수 없습니다."');
  expect(open).toContain('"Mac에 연결된 뒤에 열 수 있습니다."');
});

test('no panel opens without a viewer, whichever control asks', () => {
  const show = section('    private func show(_ next: Panel) {', '    private func closePanels() {');
  const guard = show.indexOf('guard model.inputReady else { return closePanels() }');
  expect(guard).toBeGreaterThan(-1);
  expect(guard).toBeLessThan(show.indexOf('panel = panel == next ? .none : next'));
  // The guide's button goes through the same door.
  expect(viewer).toContain('if keyboardAfterGuide { keyboardAfterGuide = false; show(.keyboard) }');
});

test('an open panel closes when the session ends, and a typed password does not outlive it', () => {
  expect(viewer).toContain('.onChange(of: model.inputReady) { _, ready in if !ready { closePanels() } }');
  const close = section('    private func closePanels() {', '    private var scrollPad: some View {');
  for (const step of ['if panel == .password { secret.clear() }', 'panel = .none', 'textIsComposing = false', 'textFocused = false', 'latched = []']) {
    expect(close).toContain(step);
  }
  // The composed text is the person's draft: closing the panel never clears it.
  expect(close).not.toContain('text = ""');
});

test('the scroll arrows and the special keys are disabled while nothing can be sent; 닫기 stays', () => {
  const pad = section('    private var scrollPad: some View {', '    private var keyboardBar: some View {');
  for (const label of ['"위로"', '"왼쪽"', '"오른쪽"', '"아래로"']) {
    const line = pad.split('\n').find(row => row.includes(`Button(${label}`))!;
    expect(line).toContain('model.send(.scroll(');
    expect(line.trimEnd().endsWith('.disabled(!model.inputReady)')).toBe(true);
  }
  expect(pad).toContain('Button("닫기") { panel = .none }\n');
  const keys = section('ForEach(SpecialKey.all, id: \\.label) { key in', '    private var showsUnlockCard: Bool {');
  expect(keys).toContain('.disabled(!model.inputReady || textIsComposing || model.textReturnWaiting || model.textReturnUncertain)');
});
