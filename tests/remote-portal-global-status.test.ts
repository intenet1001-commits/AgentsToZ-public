/**
 * The phone portal's shared status belongs to every tab, not only to 원격 작업 (phone audit 2026-11-08, finding 1).
 *
 * Home is the default tab (src/workspaceNavigation.ts), but the offline banner, the error alert, the login retry, the
 * notice (the only place a VOC's 「보관했습니다」 is said), 「화면 새로 불러오기」, the disconnect settings and the build
 * stamp were all descendants of `<div hidden={workspaceTab!=='workroom'} className="workspace-host-content">`, so on Home,
 * 북마크 and 기록 none of them could be seen. This reads the TSX with the TypeScript parser and checks the tree, not the text.
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import ts from 'typescript';

const PORTAL = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal-main.tsx'), 'utf8');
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
const hasClass = (node: Jsx, name: string) => (attr(node, 'className') ?? '').split(/\s+/).includes(name);

const all = elements(file);
const hostContent = all.filter(node => hasClass(node, 'workspace-host-content'));
const insideHost = new Set(hostContent.flatMap(node => elements(node)));

// What every tab must be able to show: [what it is, how it is found].
const SHARED: Array<[string, (node: Jsx) => boolean]> = [
  ['phone offline banner', node => attr(node, 'data-testid') === 'remote-phone-offline'],
  ['local save lag banner', node => attr(node, 'data-testid') === 'remote-local-save-lag'],
  ['error alert', node => hasClass(node, 'remote-alert')],
  ['login retry', node => hasClass(node, 'portal-login-recovery')],
  ['notice', node => hasClass(node, 'remote-notice')],
  ['reload', node => attr(node, 'data-testid') === 'remote-reload-app'],
  ['connection settings', node => tag(node) === 'RemoteConnectionSettings'],
  ['build stamp', node => attr(node, 'data-testid') === 'remote-build-stamp'],
];

test('the workroom-only container exists once (the check below is about it)', () => {
  expect(hostContent).toHaveLength(1);
  expect(attr(hostContent[0]!, 'hidden')).toContain("workspaceTab!=='workroom'");
});

for (const [name, match] of SHARED) {
  test(`the ${name} is drawn on every tab, not inside the workroom-only container`, () => {
    const found = all.filter(match);
    expect(found.length).toBeGreaterThan(0);
    for (const node of found) expect(insideHost.has(node)).toBe(false);
  });
}

test('the banners and the notice come before the tab contents, right after the bottom tab bar', () => {
  const nav = PORTAL.indexOf('<nav className="workspace-navigation"');
  const home = PORTAL.indexOf("{workspaceTab === 'home' && <section");
  for (const marker of ['data-testid="remote-phone-offline"', 'className="remote-alert"', 'className="remote-notice"']) {
    const at = PORTAL.indexOf(marker);
    expect(at).toBeGreaterThan(nav);
    expect(at).toBeLessThan(home);
  }
});
