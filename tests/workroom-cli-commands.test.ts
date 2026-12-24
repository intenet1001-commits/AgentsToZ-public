import {describe, expect, test} from 'bun:test';
import {claudeRaiseProofFromScreen, cliInfoFromScreen, codexRaiseModelFromScreen, nativeModelFromScreen, isWorkroomPaletteCommand, slashCommandCandidates, slashCommandQuery, WORKROOM_MODEL_COMMANDS, WORKROOM_SLASH_COMMANDS} from '../src/workroomCliCommands';
import {UNFINISHED_WORK_SKILL_NAME} from '../src/unfinishedWorkSkill';

describe('Workroom model/effort from the CLI screen (VOC 2026-09-24, formats checked on live CLIs)', () => {
  test('Hermes native command acknowledgement wins over its stale launch footer', () => {
    expect(cliInfoFromScreen('hermes', [' ·  reasoning: low', ' ─ ready │ gpt 6 sol high │ 30.7k tok'])).toEqual({effort:'low'});
    expect(cliInfoFromScreen('hermes', ["✓ Reasoning effort set to 'medium' (session only)", ' ·  reasoning: high ┃'])).toEqual({effort:'high'});
    expect(cliInfoFromScreen('hermes', [' ❯ /reasoning low', ' ─ ready │ gpt 6 sol high'])).toEqual({});
    expect(cliInfoFromScreen('hermes', ['The answer mentions reasoning: low', 'reasoning: low'])).toEqual({});
  });
  test('Hermes classic recognizes the active model on either native status-bar glyph', () => {
    for(const marker of ['⚕','☤'])expect(cliInfoFromScreen('hermes', [` ${marker} gpt-5.2 │ ctx -- │ 4s`])).toEqual({model:'gpt-5.2'});
  });
  test('Codex native footer and status keep current effort observable without persisting configuration', () => {
    expect(cliInfoFromScreen('codex', ['GPT-6.1-Sol high · Context 99% left'])).toEqual({model:'GPT-6.1-Sol',effort:'high'});
    expect(cliInfoFromScreen('codex', ['  Model: GPT-6.1-Sol (reasoning medium, summaries auto)'])).toEqual({model:'GPT-6.1-Sol',effort:'medium'});
    expect(cliInfoFromScreen('codex', ['model: gpt-6.1-sol medium', 'GPT-6.1-Sol High · Context 99% left'])).toEqual({model:'GPT-6.1-Sol',effort:'high'});
  });
  test('Claude Code banner and footer', () => {
    expect(cliInfoFromScreen('claude', [
      '▝▜██████▀  Opus 5.5 (1M context) · Claude Max',
      '  테스트해보자[main]                          ◐ medium · /effort',
    ])).toEqual({model: 'Opus 5.5 (1M context)', effort: 'medium'});
    expect(cliInfoFromScreen('claude', ['  ⎿  Set model to Sonnet 5', '  ◑ high · /effort'])).toEqual({model: 'Sonnet 5', effort: 'high'});
    expect(cliInfoFromScreen('claude', ['▝▜██████▀  Sonnet 5.5 with medium effort · Claude Ultra', '❯ ']))
      .toEqual({model: 'Sonnet 5.5', effort: 'medium'});
    expect(cliInfoFromScreen('claude', ['           Claude Code v2.1.332',
      ' ▐▛███▛█   Sonnet 5.5 with medium effort','▝▜██████▀  Claude Ultra','❯ ']))
      .toEqual({model:'Sonnet 5.5',effort:'medium'});
    expect(cliInfoFromScreen('claude', ['    Sonnet 5.5 with medium effort','Claude Ultra'])).toEqual({});
    expect(cliInfoFromScreen('claude', ['  ⎿  Set model to Opus 5.5 for this session only','     with high effort','❯ ']))
      .toEqual({model:'Opus 5.5',effort:'high'});
    expect(cliInfoFromScreen('claude', ['  ⎿  Set model to Opus 5.5 for this session only',' The user requested high effort'])).toEqual({model:'Opus 5.5'});
    expect(cliInfoFromScreen('claude', ['⏺ Sonnet 5.5 with medium effort · Claude Ultra'])).toEqual({});
  });
  test('Codex header', () => {
    expect(cliInfoFromScreen('codex', ['│ model:       GPT-6-Astra xhigh   /model to change │']))
      .toEqual({model: 'GPT-6-Astra', effort: 'xhigh'});
  });
  test('a mid-session change wins over the start banner (live formats checked 2026-09-25)', () => {
    expect(cliInfoFromScreen('codex', [
      '│ model:       GPT-5.6-Sol low   /model to change │',
      '• Model changed to gpt-6-sol high',
    ])).toEqual({model: 'gpt-6-sol', effort: 'high'});
    expect(cliInfoFromScreen('claude', [
      '▝▜██████▀  Opus 5.5 (1M context) · Claude Max',
      '  ⎿  Set model to Sonnet 4.6 for this session only with high effort',
      '  테스트해보자[main]                          ● high · /effort',
    ])).toEqual({model: 'Sonnet 4.6', effort: 'high'});
    expect(cliInfoFromScreen('claude', ['  ⎿  Set model to Opus 5 with max effort'])).toEqual({model: 'Opus 5', effort: 'max'});
  });
  test('Claude 2.1.314 「◉ <level> · /effort」 gives its level word; the glyph alone gives nothing', () => {
    // Live start screen, 2026-10-30 (banner 「Opus 5.5 with xhigh effort」).
    expect(cliInfoFromScreen('claude', ['                                                 ◉ xhigh · /effort'])).toEqual({effort: 'xhigh'});
    expect(cliInfoFromScreen('claude', ['  ◉ · /effort'])).toEqual({});
    expect(cliInfoFromScreen('claude', ['  ◉ xhigh'])).toEqual({});
    expect(cliInfoFromScreen('claude', ['  ◉ turbo · /effort'])).toEqual({});
  });
  test('nothing is guessed when the screen does not say', () => {
    expect(cliInfoFromScreen('claude', ['I think Opus is great', 'medium effort'])).toEqual({});
    expect(cliInfoFromScreen('hermes', ['model: x high'])).toEqual({});
  });
  test('model/effort buttons open each CLI’s own picker', () => {
    expect(WORKROOM_MODEL_COMMANDS.claude.map(c => c.command)).toEqual(['/model', '/effort']);
    expect(WORKROOM_MODEL_COMMANDS.codex.map(c => c.command)).toEqual(['/model']);
    expect(WORKROOM_MODEL_COMMANDS.hermes.map(c => c.command)).toEqual(['/model', '/reasoning']);
  });
});

describe('slash commands in the Workroom composer', () => {
  test('opens only for a leading /token before the cursor', () => {
    expect(slashCommandQuery('/mo')).toBe('mo');
    expect(slashCommandQuery('$remember')).toBe('remember');
    expect(slashCommandQuery('  /')).toBe('');
    expect(slashCommandQuery('/model now')).toBeNull();
    expect(slashCommandQuery('fix /path')).toBeNull();
    expect(slashCommandQuery('/usr/bin')).toBeNull();
  });
  test('filters the active CLI’s commands', () => {
    expect(slashCommandCandidates('claude', '/eff').map(c => c.command)).toEqual(['/effort']);
    expect(slashCommandCandidates('codex', '/mo').map(c => c.command)).toEqual(['/model']);
    expect(slashCommandCandidates('codex', '$rem').map(c => c.command)).toEqual(['$remember-session']);
    expect(slashCommandCandidates('claude', '/rem').map(c => c.command)).toEqual(['/remember-session']);
    expect(slashCommandCandidates('codex', '/rem')).toEqual([]);
    expect(slashCommandCandidates('codex', 'hello')).toEqual([]);
  });
  // 2026-10-29: the unfinished-work skill gets the same explicit entry points as remember-session.
  test('the unfinished-work skill is one tap away in all supported CLIs, and /agent still means /agents', () => {
    expect(slashCommandCandidates('claude', '/agentstoz').map(c => c.command)).toEqual([`/${UNFINISHED_WORK_SKILL_NAME}`]);
    expect(slashCommandCandidates('codex', '$agentstoz').map(c => c.command)).toEqual([`$${UNFINISHED_WORK_SKILL_NAME}`]);
    expect(slashCommandCandidates('codex', '/agentstoz')).toEqual([]);
    expect(slashCommandCandidates('hermes', '/agentstoz').map(c => c.command)).toEqual([`/${UNFINISHED_WORK_SKILL_NAME}`]);
    expect(slashCommandCandidates('agy', '/agentstoz').map(c => c.command)).toEqual([`/${UNFINISHED_WORK_SKILL_NAME}`]);
    // Enter on a typed prefix runs the first match.
    expect(slashCommandCandidates('claude', '/agent').map(c => c.command)[0]).toBe('/agents');
    expect(slashCommandCandidates('codex', '$rem').map(c => c.command)).toEqual(['$remember-session']);
    for (const agent of ['claude', 'codex', 'hermes', 'agy'] as const) {
      for (const {command} of WORKROOM_SLASH_COMMANDS[agent]) expect(isWorkroomPaletteCommand(command, agent)).toBe(true);
    }
  });
});

import {readSlashFavorites, toggleSlashFavorite, isValidSlashCommand, DEFAULT_SLASH_FAVORITES} from '../src/workroomCliCommands';
describe('slash command favorites (per CLI, per device)', () => {
  const memory = () => { const m = new Map<string, string>(); return {getItem:(k:string)=>m.get(k)??null, setItem:(k:string,v:string)=>{m.set(k,v);}}; };
  test('defaults per CLI, toggling adds and removes, stored per device', () => {
    const s = memory();
    expect(readSlashFavorites(s, 'claude')).toEqual(DEFAULT_SLASH_FAVORITES.claude);
    toggleSlashFavorite(s, 'claude', '/cs-ceo:goal');
    expect(readSlashFavorites(s, 'claude')).toContain('/cs-ceo:goal');
    expect(readSlashFavorites(s, 'codex')).toEqual(DEFAULT_SLASH_FAVORITES.codex);
    toggleSlashFavorite(s, 'claude', '/cs-ceo:goal');
    expect(readSlashFavorites(s, 'claude')).not.toContain('/cs-ceo:goal');
  });
  test('only a single slash command is accepted and broken storage falls back', () => {
    for (const ok of ['/model', '/cs-ceo:goal', '/omh-status']) expect(isValidSlashCommand(ok)).toBe(true);
    for (const bad of ['model', '/model now', '/a\r', '/'+'x'.repeat(60), '/../x', '']) expect(isValidSlashCommand(bad)).toBe(false);
    const s = memory(); s.setItem('portmanager-workroom-slash-favorites', '{broken');
    expect(readSlashFavorites(s, 'codex')).toEqual(DEFAULT_SLASH_FAVORITES.codex);
    s.setItem('portmanager-workroom-slash-favorites', JSON.stringify({codex:['/ok','rm -rf','/fine\r']}));
    expect(readSlashFavorites(s, 'codex')).toEqual(['/ok']);
  });
});

describe('nativeModelFromScreen: only the CLI\'s own rows name the model a session keeps', () => {
  test('Claude: banner and an anchored ⎿ receipt count; quoted transcript text does not', () => {
    expect(nativeModelFromScreen('claude', ['▝▜██████▀  Sonnet 4.6 with high effort · Claude Ultra'])).toBe('Sonnet 4.6');
    expect(nativeModelFromScreen('claude', ['  ⎿  Set model to Opus 5.5 for this session only with high effort'])).toBe('Opus 5.5');
    expect(nativeModelFromScreen('claude', ['  ⎿  Set model to Opus 5.5 for this session only with high', '     effort'])).toBe('Opus 5.5');
    const quoted = ["    12 +      '⎿ Set model to Opus 5.5 for this session only with high effort',"];
    expect(nativeModelFromScreen('claude', quoted)).toBeUndefined();
    expect(cliInfoFromScreen('claude', quoted).model).toBeDefined(); // the on-screen read keeps its behaviour
    // An older banner still wins over a newer quoted row.
    expect(nativeModelFromScreen('claude', ['▝▜██████▀  Sonnet 4.6 · Claude Max', ...quoted])).toBe('Sonnet 4.6');
  });
  test('Claude 「더 올리기」 proof: only the start banner at the left edge and a receipt under the person’s /model', () => {
    const proof = (rows: string[]) => claudeRaiseProofFromScreen(rows);
    expect(proof(['▝▜██████▀  Opus 5.5 with high effort · Claude Max'])).toEqual({model: 'Opus 5.5', receipt: false});
    expect(proof(['▝▜██████▀  Opus 5.5 (1M context) · Claude Max'])).toEqual({model: 'Opus 5.5 (1M context)', receipt: false});
    expect(proof(['▝▜██████▀  Sonnet 5.5 · API Usage Billing'])).toEqual({model: 'Sonnet 5.5', receipt: false});
    expect(proof(['           Claude Code v2.1.332', ' ▐▛███▛█   Sonnet 5.5 with medium effort', '▝▜██████▀  Claude Ultra', '❯ '])).toEqual({model: 'Sonnet 5.5', receipt: false});
    expect(proof(['❯ /model', '  ⎿  Set model to Opus 5.5 for this session only with high effort'])).toEqual({model: 'Opus 5.5', receipt: true});
    expect(proof(['❯ /model sonnet', '', '  ⎿  Set model to Sonnet 5.5 for this session only with high', '     effort'])).toEqual({model: 'Sonnet 5.5', receipt: true});
    expect(proof(['> /model', '  ⎿  Kept model as Opus 5.5'])).toEqual({model: 'Opus 5.5', receipt: true});
    // The newest proof wins: a receipt under the banner, a banner drawn again under an old receipt.
    expect(proof(['▝▜██████▀  Opus 5.5 · Claude Max', '❯ /model', '  ⎿  Set model to Haiku 5.5'])).toEqual({model: 'Haiku 5.5', receipt: true});
    // Rows of the conversation: indented, boxed, bulleted, or a receipt that is not under the person's own /model.
    for (const rows of [
      ['  Opus 5.5 · Claude Max'], ['│ Opus 5.5 · Claude Max'], ['  Sonnet 5.5 with xhigh effort · Claude Pro 로 표시됩니다'], ["  Opus 5.5 · Claude's most capable model"],
      ['⏺ Opus 5.5 with medium effort · Claude Ultra'], ['   ▝▜██████▀  Opus 5.5 with high effort · Claude Max'], ['  ⎿  ▝▜██████▀  Opus 5.5 · Claude Max'],
      ['  ⎿  Set model to Opus 5.5 for this session only with high effort'], ['⏺ Bash(cat notes.txt)', '  ⎿  Set model to Opus 5.5 for this session only with high effort'],
      ['  ❯ /model', '  ⎿  Set model to Opus 5.5'], ['⏺ ❯ /model', '  ⎿  Set model to Opus 5.5'], ['❯ /model', '       ⎿  Set model to Opus 5.5'],
      ['❯ /models are listed below', '  ⎿  Set model to Opus 5.5'], ['    Sonnet 5.5 with medium effort', 'Claude Ultra'],
    ]) expect(proof(rows)).toBeUndefined();
    // A look-alike below the banner does not replace the banner's own answer (the service compares the two readers).
    expect(proof(['▝▜██████▀  Haiku 5.5 · Claude Max', '  Opus 5.5 · Claude Max'])).toEqual({model: 'Haiku 5.5', receipt: false});
    expect(nativeModelFromScreen('claude', ['▝▜██████▀  Haiku 5.5 · Claude Max', '  Opus 5.5 · Claude Max'])).toBe('Opus 5.5');
  });
  test('Codex: footer, status and a row-start 「Model changed to」 count; prose does not', () => {
    expect(nativeModelFromScreen('codex', ['• Model changed to gpt-6-sol high'])).toBe('gpt-6-sol');
    expect(nativeModelFromScreen('codex', ['  gpt-6.1-sol high · 100% context left'])).toBe('gpt-6.1-sol');
    expect(nativeModelFromScreen('codex', ['• The log said Model changed to gpt-6.2-astra high'])).toBeUndefined();
    expect(nativeModelFromScreen('codex', ['  set model: gpt-6.2-astra high in config'])).toBeUndefined();
  });
  test('Codex 「더 올리기」 proof: only the status line below the composer, or a row at the left edge (review 2026-12-12)', () => {
    const live = ['• Ran tests', '› Ask Codex to do anything', '', '  gpt-6.1-sol high · 100% context left'];
    expect(codexRaiseModelFromScreen(live)).toBe('gpt-6.1-sol');
    expect(codexRaiseModelFromScreen(['gpt-5.6 medium', '› '])).toBe('gpt-5.6');
    // A conversation row above the composer, indented like Codex's answers, proves nothing — the looser reader takes it.
    expect(codexRaiseModelFromScreen(['  gpt-5.6 medium', '› '])).toBeUndefined();
    expect(nativeModelFromScreen('codex', ['  gpt-5.6 medium', '› '])).toBe('gpt-5.6');
    // No composer on screen: indented rows are not read at all.
    expect(codexRaiseModelFromScreen(['• answer', '  gpt-5.6 xhigh'])).toBeUndefined();
    // Receipts and status cards an answer can also draw are not read; the status line still is.
    expect(codexRaiseModelFromScreen(['• Model changed to gpt-6-sol high', '› '])).toBeUndefined();
    expect(codexRaiseModelFromScreen(['  Model: gpt-6-sol (reasoning high, summaries auto)', '› '])).toBeUndefined();
    // Newest status row wins over an older one, and over an indented look-alike.
    expect(codexRaiseModelFromScreen(['gpt-5.6 medium', '  gpt-6.2-astra xhigh', '› ', '', '  gpt-6.1-sol high · 98% context left'])).toBe('gpt-6.1-sol');
    // Third pass: below the composer only the status line counts — the last non-blank row, a few rows under the 「›」 row, with
    // only blank rows or the draft's own indented rows between. A draft of a few rows and blank rows under it are fine.
    expect(codexRaiseModelFromScreen(['› which model ran?', '• The last run used', '  gpt-5.6 medium', '', '› ', '', '  gpt-5.6-mini medium · 100% context left'])).toBe('gpt-5.6-mini');
    expect(codexRaiseModelFromScreen(['› which model ran?', '• The last run used', '  gpt-5.6 medium', '', '› '])).toBeUndefined();
    expect(codexRaiseModelFromScreen(['› first line of a draft', '  second line', '', '  gpt-6.1-sol high · 100% context left', '', ''])).toBe('gpt-6.1-sol');
    // No composer on screen (transcript view): the last 「›」 row is a past request and the rows under it are the answer.
    for (const rows of [
      ['› which model ran?', '• The last run used', '  gpt-5.6 medium', '• and nothing else'],
      ['› which model ran?', '• The last run used', '  gpt-5.6 medium'],
      ['› which model ran?', '', '• The last run used', '  gpt-5.6 medium', ''],
      ['› ', '', '  gpt-6.1-sol high · 100% context left', '  and a row under it'],
      ['› ', '', '', '', '', '  gpt-5.6 medium'],
    ]) expect(codexRaiseModelFromScreen(rows)).toBeUndefined();
  });
});
