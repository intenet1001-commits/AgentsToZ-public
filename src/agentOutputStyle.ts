import {AGENT_PLANNING_POLICY} from './agentPlanningPolicy';
import {USER_PROFILE_ADVICE_POLICY} from './userProfileAdvicePolicy';
import { memoryAgentVersionMarker } from './projectMemoryVersion';
import { MODEL_EFFORT_ADVICE_POLICY } from './modelEffortAdvicePolicy';
import { PROJECT_TESTER_AUTO_SETUP_POLICY } from './projectTesterAutoSetupPolicy';
import { WORKTREE_LIFECYCLE_POLICY } from './worktreeLifecyclePolicy';
import { PROMPT_CLARITY_HEADING, promptClarityPolicy } from './promptClarityPolicy';

export const AGENTSTOZ_OUTPUT_STYLE_START = '<!-- AgentsToZ shared-output-style:start -->';
export const AGENTSTOZ_OUTPUT_STYLE_END = '<!-- AgentsToZ shared-output-style:end -->';

/**
 * One product-owned response contract shared by every supported agent surface.
 * Keep this text product-neutral: it is injected into Claude, Codex,
 * Antigravity, and Hermes instruction files verbatim.
 */
export const SHARED_OUTPUT_STYLE_PROMPT = `# Shared output style

- For every user request, first restate it under the label \`English translation:\` as one concise line of natural American English, worded the way a native US speaker would write it. Translate a request in another language faithfully, and rewrite a request already in English into native American English with the same meaning: fix grammar and awkward phrasing, but add or drop nothing.
- Then proceed with the requested work.
- Write the actual response in the user's language unless the user asks for another language.
- Do not translate code, file paths, URLs, proper nouns, or quoted text unless needed for clarity.`;

/**
 * What one copy of the block carries. Project instruction files get the translation and the integration
 * (the default, byte-identical to the block before the 2026-12-10 prompt-clarity switch, so
 * CURRENT_PROJECT_MEMORY_VERSION did not move). A person's own global files carry only what that person
 * agreed to (src/agentInstructionsConsent.ts): the 「English translation first」 output style is the owner's
 * personal habit and has its own switch, apart from the AgentsToZ integration (planning, effort advice and tester
 * policy here; the /agentstoz skill and @/# rules in agentstozInvocationInstaller). 「프롬프트 자동 교정」
 * (promptClarity) is global-only and personal: it never goes into a project file shared through Git.
 */
export interface SharedOutputStyleSections {
  englishTranslation: boolean;
  integration: boolean;
  promptClarity: boolean;
}
/** The project-file default. Despite the name it leaves promptClarity out — see above. */
export const ALL_SHARED_OUTPUT_STYLE_SECTIONS: SharedOutputStyleSections = { englishTranslation: true, integration: true, promptClarity: false };
export const NO_SHARED_OUTPUT_STYLE_SECTIONS: SharedOutputStyleSections = { englishTranslation: false, integration: false, promptClarity: false };

/** An empty string when no section is wanted: then the block is removed, never written empty. */
export function sharedOutputStyleBlock(sections: SharedOutputStyleSections = ALL_SHARED_OUTPUT_STYLE_SECTIONS): string {
  const parts = [
    ...(sections.englishTranslation ? [SHARED_OUTPUT_STYLE_PROMPT] : []),
    ...(sections.promptClarity ? [promptClarityPolicy()] : []),
    ...(sections.integration ? [AGENT_PLANNING_POLICY, MODEL_EFFORT_ADVICE_POLICY.trimEnd(), USER_PROFILE_ADVICE_POLICY, PROJECT_TESTER_AUTO_SETUP_POLICY, WORKTREE_LIFECYCLE_POLICY] : []),
  ];
  if (parts.length === 0) return '';
  return `${AGENTSTOZ_OUTPUT_STYLE_START}
${memoryAgentVersionMarker()}
${parts.join('\n\n')}
${AGENTSTOZ_OUTPUT_STYLE_END}`;
}

export function withSharedOutputStyle(existing: string, sections: SharedOutputStyleSections = ALL_SHARED_OUTPUT_STYLE_SECTIONS): string {
  const block = sharedOutputStyleBlock(sections);
  if (!block) return cutManagedBlock(existing, AGENTSTOZ_OUTPUT_STYLE_START, AGENTSTOZ_OUTPUT_STYLE_END);
  const markerPattern = new RegExp(
    `${escapeRegExp(AGENTSTOZ_OUTPUT_STYLE_START)}[\\s\\S]*?${escapeRegExp(AGENTSTOZ_OUTPUT_STYLE_END)}`,
  );
  const withoutManagedBlock = existing.replace(markerPattern, '').replace(/^\s*\n/, '');
  const frontmatter = withoutManagedBlock.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/)?.[0];
  if (frontmatter) {
    const rest = withoutManagedBlock.slice(frontmatter.length).replace(/^\s*\n/, '');
    return `${frontmatter.trimEnd()}\n\n${block}${rest.trim() ? `\n\n${rest}` : '\n'}`;
  }
  return `${block}${withoutManagedBlock.trim() ? `\n\n${withoutManagedBlock.trimStart()}` : '\n'}`;
}

/** Whether the file carries exactly the wanted copy; with no section wanted, whether it carries none. */
export function hasCurrentSharedOutputStyle(
  content: string | null | undefined,
  sections: SharedOutputStyleSections = ALL_SHARED_OUTPUT_STYLE_SECTIONS,
): boolean {
  const block = sharedOutputStyleBlock(sections);
  if (!block) return !sharedOutputStyleSectionsIn(content);
  if (!content) return false;
  return content.includes(block);
}

/** Which sections the file's managed block holds (any version), or null without one. */
export function sharedOutputStyleSectionsIn(content: string | null | undefined): SharedOutputStyleSections | null {
  if (!content) return null;
  const from = content.indexOf(AGENTSTOZ_OUTPUT_STYLE_START);
  const to = from < 0 ? -1 : content.indexOf(AGENTSTOZ_OUTPUT_STYLE_END, from);
  if (to < 0) return null;
  const block = content.slice(from, to);
  return {
    englishTranslation: block.includes('English translation:'),
    integration: block.includes('## Task-aware model and reasoning advice') || block.includes('## Project test sets used by every agent'),
    promptClarity: block.includes(PROMPT_CLARITY_HEADING),
  };
}

/**
 * Cut every complete `start…end` block out of a file, with the line end and the blank-line separator its
 * installer put beside it. Every other byte stays exactly as it was: the text before and after, a
 * frontmatter, the person's own blank lines elsewhere and line endings. A start without an end is left
 * alone — where our text would stop cannot be told.
 */
export function cutManagedBlock(text: string, start: string, end: string): string {
  let result = text;
  for (;;) {
    const from = result.indexOf(start);
    const to = from < 0 ? -1 : result.indexOf(end, from + start.length);
    if (to < 0) return result;
    let before = result.slice(0, from);
    let after = result.slice(to + end.length).replace(/^\r?\n/, '');
    // Installers put the block on its own paragraph: at the top, below a frontmatter, or after the text.
    if (before === '' || /\n\r?\n$/.test(before)) after = after.replace(/^(?:\r?\n)+/, '');
    if (after === '') before = before.replace(/(?:\r?\n){2,}$/, separator => separator.startsWith('\r\n') ? '\r\n' : '\n');
    result = before + after;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
