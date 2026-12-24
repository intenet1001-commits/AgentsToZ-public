/**
 * The phone portal keeps its rarely changed controls in one folded 「설정」 at the bottom of every tab (2026-11-09).
 *
 * Before, language and theme sat in every tab's header beside the title and the VOC button, while 「화면 새로 불러오기」,
 * 「기기 연결 설정」 and the build stamp stood alone under the content. Each is still one tap away inside the group, and
 * none is lost. This reads the TSX with the TypeScript parser and checks the tree, not the text.
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import ts from 'typescript';

const PORTAL = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal-main.tsx'), 'utf8');
const CSS = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal.css'), 'utf8');
const file = ts.createSourceFile('remote-control-portal-main.tsx', PORTAL, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

type Jsx = ts.JsxElement | ts.JsxSelfClosingElement;
const opening = (node: Jsx) => ts.isJsxElement(node) ? node.openingElement : node;
function attr(node: Jsx, name: string): string | null {
  for (const property of opening(node).attributes.properties) {
    if (!ts.isJsxAttribute(property) || property.name.getText(file) !== name || !property.initializer) continue;
    if (ts.isStringLiteral(property.initializer)) return property.initializer.text;
    return property.initializer.getText(file);
  }
  return null;
}
function elements(root: ts.Node): Jsx[] {
  const found: Jsx[] = [];
  const visit = (node: ts.Node) => { if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) found.push(node); ts.forEachChild(node, visit); };
  visit(root);
  return found;
}
const tag = (node: Jsx) => opening(node).tagName.getText(file);
// `attr` returns null for a bare boolean attribute (`<details open>`), so presence is checked on its own.
const hasAttribute = (node: Jsx, name: string) => opening(node).attributes.properties
  .some(property => ts.isJsxAttribute(property) && property.name.getText(file) === name);
const hasClass = (node: Jsx, name: string) => (attr(node, 'className') ?? '').split(/\s+/).includes(name);

const all = elements(file);
const groups = all.filter(node => attr(node, 'data-testid') === 'remote-settings');
const group = groups[0];
const inGroup = new Set(group ? elements(group) : []);
const headers = all.filter(node => hasClass(node, 'remote-header'));
const inHeader = new Set(headers.flatMap(node => elements(node)));

// What the group holds, in the order it shows them: [what it is, how it is found].
const MEMBERS: Array<[string, (node: Jsx) => boolean]> = [
  ['language', node => tag(node) === 'AppLanguagePicker'],
  ['theme', node => tag(node) === 'WorkspaceThemePicker'],
  ['reload', node => attr(node, 'data-testid') === 'remote-reload-app'],
  ['connection settings', node => tag(node) === 'RemoteConnectionSettings'],
  ['build stamp', node => attr(node, 'data-testid') === 'remote-build-stamp'],
];

test('there is one 「설정」 group, a folded details inside the footer every tab draws', () => {
  expect(groups).toHaveLength(1);
  expect(tag(group!)).toBe('details');
  // Folded: no `open` in any form (`open`, `open={…}`, `open="…"`), and nothing spreads props that could carry one.
  expect(hasAttribute(group!, 'open')).toBe(false);
  expect(opening(group!).attributes.properties.some(ts.isJsxSpreadAttribute)).toBe(false);
  expect(hasClass(group!, 'workspace-settings')).toBe(true);
  const footers = all.filter(node => hasClass(node, 'workspace-footer'));
  expect(footers).toHaveLength(1);
  expect(elements(footers[0]!)).toContain(group!);
  const hostContent = all.filter(node => hasClass(node, 'workspace-host-content'));
  expect(hostContent).toHaveLength(1);
  expect(elements(hostContent[0]!)).not.toContain(group!);
  const summary = elements(group!).find(node => tag(node) === 'summary');
  expect(summary?.getText(file)).toContain("t(lang,'settings')");
});

for (const [name, match] of MEMBERS) {
  test(`the ${name} is drawn once, inside 「설정」 and not in the header`, () => {
    const found = all.filter(match);
    expect(found).toHaveLength(1);
    expect(inGroup.has(found[0]!)).toBe(true);
    expect(inHeader.has(found[0]!)).toBe(false);
  });
}

test('the group lists them in one order: display first, then the escape, the connections and the stamp', () => {
  const at = MEMBERS.map(([, match]) => all.find(match)!.getStart(file));
  expect([...at].sort((a, b) => a - b)).toEqual(at);
});

test('the header keeps only the title, the connection state and VOC', () => {
  expect(headers).toHaveLength(1);
  const tags = new Set([...inHeader].map(tag));
  expect(tags.has('AppLanguagePicker')).toBe(false);
  expect(tags.has('WorkspaceThemePicker')).toBe(false);
  expect([...inHeader].some(node => attr(node, 'data-testid') === 'remote-voc-open')).toBe(true);
});

test('the ended-connection panel names where the reload went', () => {
  expect(PORTAL).toContain('Mac 앱을 업데이트한 뒤라면 아래 「설정」에서 「화면 새로 불러오기」를 누르세요.');
});

test('the group is a 44px row; the theme menu opens upward at the page bottom; the language select is 16px on a phone', () => {
  expect(CSS).toMatch(/\.workspace-settings > summary \{[^}]*min-height: 44px/);
  expect(CSS).toMatch(/\.workspace-settings-row \{[^}]*min-height: 44px/);
  expect(CSS).toContain('.workspace-settings .workspace-theme > div { top: auto; bottom: 50px; }');
  expect(CSS).toContain('@media (max-width:640px), (pointer:coarse) { .workspace-settings .app-language-picker select { font-size:16px !important; } }');
});
