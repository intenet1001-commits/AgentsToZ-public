import {expect, test} from 'bun:test';
import * as i18n from '../src/i18n';

// Every language block in src/i18n.ts: the same keys as Korean in every language, and the same
// placeholder slots per key. Blocks are discovered, so a new exported block or `…Copy(lang)` accessor is
// covered without editing this file. tests/app-language.test.ts and tests/feature-copy-language.test.ts
// check `{name}` fields for some blocks; this one covers all of them and every slot syntax.

const LANGS = i18n.APP_LANGUAGES.map(l => l.id) as readonly string[];

/**
 * Known gaps as `block|lang|path|kind`. A ratchet: fix a gap and delete its line; never add one — translate
 * the key instead (no guessed translations: ask for the wording). Empty at introduction (2026-12-21).
 */
const KNOWN_GAPS: readonly string[] = [];

/** `{name}`, `{{name}}`, `${name}`, `%s`/`%d`/`%1$s` — any of them is a value the caller fills in. */
const SLOT = /\{\{\s*[\w.]+\s*\}\}|\$\{[\w.]+\}|\{[\w.]+\}|%(?:\d+\$)?[sdif@]/g;
const slots = (text: string) => (text.match(SLOT) ?? []).map(s => s.replace(/\s+/g, '')).sort();

type Block = Record<string, unknown>;
function languageBlocks(): Record<string, Block> {
  const out: Record<string, Block> = {};
  const seen = new Set<unknown>();
  const langKeys = [...LANGS].sort().join();
  for (const [name, value] of Object.entries(i18n)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join() === langKeys) {
      out[name] = value as Block;
      seen.add((value as Block).ko);
    }
  }
  // Accessors over unexported blocks (`workspaceToolsCopy(lang)` …); skip ones that only return an exported block.
  for (const [name, value] of Object.entries(i18n)) {
    if (typeof value !== 'function' || value.length !== 1 || !/(Copy|Text)$/.test(name)) continue;
    const block = Object.fromEntries(LANGS.map(lang => [lang, (value as (lang: string) => unknown)(lang)]));
    if (typeof block.ko !== 'object' || seen.has(block.ko)) continue;
    out[`${name}()`] = block;
  }
  return out;
}

type Leaf = {path: string; value: unknown};
const leaves = (value: unknown, path = ''): Leaf[] =>
  value !== null && typeof value === 'object'
    ? Object.keys(value).sort().flatMap(key => leaves((value as Block)[key], path ? `${path}.${key}` : key))
    : [{path, value}];

function gaps(blocks: Record<string, Block>): string[] {
  const out: string[] = [];
  for (const [name, block] of Object.entries(blocks)) {
    const korean = new Map(leaves(block.ko).map(l => [l.path, l.value]));
    for (const lang of LANGS) {
      const own = new Map(leaves(block[lang]).map(l => [l.path, l.value]));
      for (const path of own.keys()) if (!korean.has(path)) out.push(`${name}|${lang}|${path}|extra key`);
      for (const [path, ko] of korean) {
        if (!own.has(path)) { out.push(`${name}|${lang}|${path}|missing key`); continue; }
        const text = own.get(path);
        if (typeof text !== typeof ko) { out.push(`${name}|${lang}|${path}|type ${typeof text} vs ko ${typeof ko}`); continue; }
        if (typeof text !== 'string') continue;
        if (!text.trim()) out.push(`${name}|${lang}|${path}|empty`);
        const mine = slots(text).join(' '), theirs = slots(ko as string).join(' ');
        if (mine !== theirs) out.push(`${name}|${lang}|${path}|slots [${mine}] vs ko [${theirs}]`);
      }
    }
  }
  return out.sort();
}

const blocks = languageBlocks();
const current = gaps(blocks);

test('every i18n language block is discovered, including the main catalog and accessor-only blocks', () => {
  expect(LANGS).toEqual(['ko', 'en', 'ja', 'zh-CN', 'es', 'fr', 'de']);
  expect(Object.keys(blocks)).toEqual(expect.arrayContaining(['translations', 'workroomTeamMessages', 'deviceSyncTranslations', 'workspaceToolsCopy()', 'appSettingsCopy()', 'windowsScreenHostCopy()', 'handsAllowCopy()']));
  expect(Object.keys(blocks).length).toBeGreaterThanOrEqual(16);
});

test('every Korean key exists in every language and back, with the same placeholder slots (ratchet)', () => {
  const unexpected = current.filter(gap => !KNOWN_GAPS.includes(gap));
  if (unexpected.length) throw new Error(`New i18n parity gaps (translate them; do not add them to KNOWN_GAPS):\n${unexpected.map(g => `  - ${g}`).join('\n')}`);
});

test('the known-gap list only shrinks: a fixed gap must leave KNOWN_GAPS', () => {
  const fixed = KNOWN_GAPS.filter(gap => !current.includes(gap));
  expect({fixedButStillListed: fixed}).toEqual({fixedButStillListed: []});
});

test('the slot reader treats every placeholder syntax as a slot', () => {
  expect(slots('{name} {{ count }} ${x} %s %1$d 100% done')).toEqual(['$' + '{x}', '%1$d', '%s', '{name}', '{{count}}'].sort());
  expect(gaps({demo: Object.fromEntries(LANGS.map(lang => [lang, lang === 'ja' ? {a: '{n}件', c: 'x'} : {a: '{n}개', b: 'b'}]))}))
    .toEqual(['demo|ja|b|missing key', 'demo|ja|c|extra key']);
  expect(gaps({demo: Object.fromEntries(LANGS.map(lang => [lang, {a: lang === 'fr' ? '{count} fichiers' : '{n}'}]))}))
    .toEqual(['demo|fr|a|slots [{count}] vs ko [{n}]']);
});
