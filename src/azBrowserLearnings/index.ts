import {GITHUB_LEARNING} from './github';
import {GOOGLE_LEARNING} from './google';
import {LOCALHOST_LEARNING} from './localhost';
import {renderAzBrowserLearning, type AzBrowserLearning} from './types';

export type {AzBrowserLearning} from './types';

/**
 * Site notes for the AZ browser, one file per site in this folder.
 *
 * To add a site: copy an existing file, give it a new lowercase id ([a-z0-9-]), list it here, and bump
 * AZ_BROWSER_GUIDE_VERSION (src/azBrowserGuide.ts) and AZ_BROWSER_SKILL_VERSION (src/azBrowserSkill.ts).
 * Rules, enforced by tests/az-browser-guide.test.ts:
 *  - no element selectors (they live for one observation), only addresses and behaviour;
 *  - every operation or error code a note names must be one the tool has;
 *  - every `gate` row must match what the real safety gate does with that name;
 *  - `checked` says what was verified and how, and anything not tried in the AZ browser is marked UNVERIFIED.
 */
const SITES: readonly AzBrowserLearning[] = [GITHUB_LEARNING, GOOGLE_LEARNING, LOCALHOST_LEARNING];

export const AZ_BROWSER_LEARNINGS: ReadonlyArray<AzBrowserLearning & {text: string}> =
  SITES.map(site => ({...site, text: renderAzBrowserLearning(site)}));

export function azBrowserLearning(id: string) {
  return AZ_BROWSER_LEARNINGS.find(site => site.id === id) ?? null;
}
