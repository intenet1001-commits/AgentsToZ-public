import type {SensitiveKind} from '../workroomBrowserSensitive';

/**
 * Know-how for one site, written for the AZ browser's rules. A learning holds addresses and behaviour only — never an
 * element selector: this browser's selectors are references into one observation and mean nothing on the next one.
 *
 * `gate` lists control names an agent is likely to meet and how THIS build's safety gate classifies each one
 * (null: not paused). tests/az-browser-guide.test.ts runs every row through the real gate, so a note cannot claim a
 * pause that would not happen. Whether the site still uses that exact name is not something a test here can know; the
 * rendered note says so.
 */
export interface AzBrowserLearning {
  /** Lowercase id used in topic="site:<id>" and as the installed file name. */
  id: string;
  name: string;
  /** Origins the note is about. Each is a separate handoff: a grant covers exactly one. */
  origins: readonly string[];
  summary: string;
  /** What was checked, how, and when. Shown at the top of the note. */
  checked: string;
  /** Markdown body sections, in order. */
  sections: ReadonlyArray<{title: string; lines: readonly string[]}>;
  gate: ReadonlyArray<{name: string; kind: SensitiveKind | null}>;
}

export function renderAzBrowserLearning(site: AzBrowserLearning): string {
  const gate = site.gate.length
    ? `## Safety gate on this site\n\nHow this build's gate classifies control names you may meet here (checked by a test against the real gate). The names themselves are what the site showed when this note was written and are not re-verified: read the actual name from your observation.\n\n${site.gate.map(row => `- "${row.name}": ${row.kind ? `paused as ${row.kind} (needs-confirmation, waits for Allow)` : 'NOT paused by the gate — ask the person first if they did not request exactly this'}`).join('\n')}\n`
    : '';
  const body = site.sections.map(section => `## ${section.title}\n\n${section.lines.map(line => `- ${line}`).join('\n')}\n`).join('\n');
  return `# ${site.name} in the AZ browser\n\nOrigins: ${site.origins.join(', ')} (one handoff covers one origin)\n\nChecked: ${site.checked}\n\n${body}\n${gate}`;
}
