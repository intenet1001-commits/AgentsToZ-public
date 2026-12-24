import {describe, expect, test} from 'bun:test';
import {readFileSync, statSync} from 'node:fs';
import {brotliDecompressSync} from 'node:zlib';
import {
 WORKROOM_HANGUL_FONT_BUDGET_BYTES, WORKROOM_HANGUL_FONT_FAMILY, WORKROOM_HANGUL_UNICODE_RANGE, WORKROOM_TERMINAL_BASE_FONT_STACK,
 workroomHangulFontFaceCss, workroomHangulSizeAdjustPercent, workroomTerminalFontStack,
} from '../src/workroomTerminalFontCore';

const asset = (name: string) => new URL(`../src/assets/workroom-hangul/${name}`, import.meta.url);

/** WOFF2 → the decompressed table stream (header 48 bytes, then the table directory, then one brotli stream). */
function woff2TableStream(bytes: Uint8Array): Buffer {
 const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
 expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('wOF2');
 const numTables = view.getUint16(12), compressed = view.getUint32(20);
 let offset = 48;
 const base128 = () => { let value = 0; for (let i = 0; i < 5; i++) { const b = bytes[offset++]!; value = value * 128 + (b & 0x7f); if (!(b & 0x80)) return value; } throw new Error('bad UIntBase128'); };
 for (let i = 0; i < numTables; i++) {
  const flags = bytes[offset++]!; const tagIndex = flags & 0x3f; const version = flags >> 6;
  if (tagIndex === 63) offset += 4;
  base128();
  const glyfOrLoca = tagIndex === 10 || tagIndex === 11;
  if (glyfOrLoca ? version === 0 : version !== 0) base128();
 }
 return brotliDecompressSync(bytes.slice(offset, offset + compressed));
}
const utf16be = (text: string) => Buffer.from(text.split('').flatMap(c => [0, c.charCodeAt(0)]));

describe('wr-font: Hangul on two terminal cells', () => {
 test('the Hangul glyph is sized to two Latin cells of the base stack, with a safe fallback', () => {
  expect(workroomHangulSizeAdjustPercent(0.6)).toBe(120);
  expect(workroomHangulSizeAdjustPercent(0.618)).toBe(123.6); // WebKit's ui-monospace at 13px (measured 8.036px)
  expect(workroomHangulSizeAdjustPercent(0.55)).toBe(110); // Consolas
  for (const odd of [NaN, 0, 0.2, 1.5, Infinity]) expect(workroomHangulSizeAdjustPercent(odd)).toBe(100);
 });

 test('the face never covers Latin, so the cell width (and the PTY size) cannot change when it loads', () => {
  const ranges = WORKROOM_HANGUL_UNICODE_RANGE.split(',').map(r => r.trim().replace(/^U\+/, '').split('-').map(h => Number.parseInt(h, 16)));
  for (const [from, to] of ranges) { expect(from!).toBeGreaterThanOrEqual(0x1100); expect(to!).toBeLessThanOrEqual(0xd7a3); }
  expect(ranges.some(([from, to]) => from! <= 0xc2e4 && 0xc2e4 <= to!)).toBe(true); // 실
  expect(workroomTerminalFontStack(false)).toBe(WORKROOM_TERMINAL_BASE_FONT_STACK);
  expect(workroomTerminalFontStack(true)).toBe(`"${WORKROOM_HANGUL_FONT_FAMILY}", ${WORKROOM_TERMINAL_BASE_FONT_STACK}`);
 });

 test('one @font-face: Hangul-only range, computed size-adjust, swap', () => {
  const css = workroomHangulFontFaceCss('/h.woff2', 123.6);
  expect(css.match(/@font-face/g)?.length).toBe(1);
  expect(css).toContain('url("/h.woff2") format("woff2")');
  expect(css).toContain('size-adjust:123.6%;');
  expect(css).toContain(`unicode-range:${WORKROOM_HANGUL_UNICODE_RANGE};`);
  expect(css).toContain('font-display:swap;');
  // One Regular weight only: a face that claims every weight (100 900) is never synthesized bold, so bold Hangul drew
  // exactly like regular Hangul next to bold Latin (TUI headings, emphasis).
  expect(css).toContain('font-weight:400;');
  expect(css).not.toMatch(/font-weight:\s*\d+\s+\d+/);
 });

 test('the range lists only what the shipped cmap has (compatibility jamo + syllables), never conjoining jamo', () => {
  expect(WORKROOM_HANGUL_UNICODE_RANGE).toBe('U+3130-318F, U+AC00-D7A3');
  expect(WORKROOM_HANGUL_UNICODE_RANGE).not.toContain('1100');
 });

 test('the reading view column-keeping blocks use the stack the size-adjust was computed from', () => {
  const css = readFileSync(new URL('../src/AiTerminalPanel.css', import.meta.url), 'utf8');
  const rule = css.match(/\.ai-terminal-readable\[data-layout="grid"\],\s*\.ai-terminal-panel \.ai-terminal-readable-block--code \{ font-family: ([^;]+);/);
  expect(rule?.[1]).toBe(workroomTerminalFontStack(true));
  expect(rule?.[1]).not.toContain('--at-mono');
 });

 test('font files stay inside the documented budget and carry the renamed (OFL) names only', () => {
  for (const [name, budget] of [['workroom-hangul.woff2', WORKROOM_HANGUL_FONT_BUDGET_BYTES]] as const) {
   const size = statSync(asset(name)).size;
   expect(size).toBeGreaterThan(100_000);
   expect(size).toBeLessThanOrEqual(budget);
   const tables = woff2TableStream(new Uint8Array(readFileSync(asset(name))));
   expect(tables.includes(utf16be(WORKROOM_HANGUL_FONT_FAMILY))).toBe(true);
   // "D2Coding" is the Reserved Font Name: a Modified Version (this subset) must not use it.
   expect(tables.includes(utf16be('D2Coding'))).toBe(false);
   expect(tables.includes(Buffer.from('D2Coding'))).toBe(false);
  }
  expect(readFileSync(asset('OFL.txt'), 'utf8')).toContain('SIL Open Font License');
 });

 test('both xterm surfaces start on the base stack and attach the Hangul face', () => {
  for (const file of ['AiTerminalPanel.tsx', 'WorkroomSharedShellPanel.tsx']) {
   const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
   expect(source).not.toContain("fontFamily:'ui-monospace");
   expect(source).toContain('fontFamily:WORKROOM_TERMINAL_BASE_FONT_STACK');
   expect(source).toContain('attachWorkroomHangulFont(');
  }
 });
});
