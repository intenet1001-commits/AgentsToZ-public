/**
 * Test-only screen of an installed Hermes 0.20.5 classic CLI (`chat --cli`) with an empty composer, as the Workroom host
 * renders it (measured 2026-11-04, docs/design/agentstoz-unified-upgrade-2026-11-04/DESIGN.md K-1): a ⚕ status bar, then
 * `❯ ` between two rules, the cursor right after the marker, bracketed paste on.
 *
 * A Hermes first request is typed into this composer once it is shown (never `chat -q`, Hermes's one-shot mode), so a
 * fake `hermes` must keep its composer below its output, as the real CLI does: print what it prints, then
 * `draw_composer`; on every line it reads, `erase_composer` first, so its output starts on a clean row.
 */
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';

const RULE = '─'.repeat(60);
/** For in-process fakes (`terminal.data`): the whole screen, cursor in the composer. */
export const HERMES_FIXTURE_READY = `\x1b[?2004h\x1b[2J\x1b[H ⚕ fixture-model │ ctx -- │ 0s\r\n${RULE}\r\n❯ \r\n${RULE}\x1b[3;3H`;
/** For shell fakes: drawn below what the fake printed; the cursor is left right after `❯ `. */
export const HERMES_FIXTURE_COMPOSER = `\x1b[?2004h ⚕ fixture-model │ ctx -- │ 0s\r\n${RULE}\r\n❯ \r\n${RULE}\x1b[1A\r\x1b[2C`;

/**
 * Hermes 1.0.x moved its classic status bar BELOW the composer and separates its fields with 「·」 (installed 1.0.7,
 * `chat [-m … --provider …] --cli --reasoning high --yolo`, measured in a real PTY 2026-12-21): rule, `❯ <hint>`, rule,
 * then ` ☤ <model> · ctx -- · …`, the cursor right after the marker. For shell fakes: drawn below what the fake printed.
 */
export const HERMES_FIXTURE_COMPOSER_V1 = `\x1b[?2004h${RULE}\r\n❯ \r\n${RULE}\r\n ☤ fixture-model · ctx -- · [░░░░░░░░░░] -- · 0s\x1b[2A\r\x1b[2C`;

/** Writes the composer next to the fake CLIs; its bytes go out verbatim with `cat`, with no quoting to get wrong. */
export function writeHermesReadyScreen(dir: string, layout: 'status-above' | 'status-below' = 'status-above'): string {
  const file = join(dir, layout === 'status-below' ? 'hermes-composer-v1.screen' : 'hermes-composer.screen');
  writeFileSync(file, layout === 'status-below' ? HERMES_FIXTURE_COMPOSER_V1 : HERMES_FIXTURE_COMPOSER);
  return file;
}
/**
 * A fake `hermes` answers `hermes auth list` as a Mac signed in to both providers the 「Hermes · Claude/Codex」 variants use
 * (rows shaped as src/hermesProviderCredentials.ts reads them, no status words = usable), so the host's launch gate
 * (api-server.ts `hermesProviderGate`) lets those starts through. Empty for every other agent.
 */
export function hermesSignedInAuthListShell(agent: string): string {
  if (agent !== 'hermes') return '';
  const list = ['anthropic (1 credential):', '  #1  fixture              oauth   id=fixture priority=0 manual',
    'openai-codex (1 credential):', '  #1  fixture              oauth   id=fixture priority=0 manual'].join('\\n');
  return `if [ "$1" = auth ] && [ "$2" = list ]; then printf '${list}\\n'; exit 0; fi`;
}
/** Shell function definitions for a fake CLI: real only for `hermes`, no-ops for every other agent. */
export function hermesComposerShell(agent: string, file: string, layout: 'status-above' | 'status-below' = 'status-above'): string {
  // The cursor sits on the `❯` row: two rows below the status bar above it, one below the top rule when the bar is below.
  const up = layout === 'status-below' ? 1 : 2;
  return agent === 'hermes'
    ? `draw_composer() { cat '${file}'; }\nerase_composer() { printf '\\r\\033[${up}A\\033[J'; }`
    : 'draw_composer() { :; }\nerase_composer() { :; }';
}
