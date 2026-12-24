import {createHash} from 'node:crypto';
import {basename, dirname, join, resolve} from 'node:path';

/**
 * Which Hermes bot (= Hermes profile) is on the other end of a stdio `agentstoz_use` connection, as a call-receipt label
 * (src/agentstozCallReceipts.ts). Design: docs/plans/hermes-bot-connect-2026-12-21/PLAN.md §3.
 *
 * Hermes gives every stdio MCP child `HERMES_HOME=<that profile's home>` and opens it with clientInfo `hermes-agent`
 * (its add/test probe says `hermes-probe`). The label comes from those two, so an entry that is already `args: []`
 * needs no rewrite. Display only: any process of this user can set the same variables. It is never an authority.
 */
export const HERMES_BOT_CLIENT_PREFIX = 'hermes-bot-';
export const HERMES_RUNTIME_CLIENT_NAME = 'hermes-agent';
/** hermes_constants.PROFILE_ID_RE: what `hermes -p <id>` accepts (names are case-folded). */
export const HERMES_PROFILE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const DIRECT_LABEL = /^[a-z0-9][a-z0-9-]{0,28}$/;

/**
 * `hermes-bot-<profile>`; a profile name the label rule cannot hold (an underscore, or longer than 29) becomes
 * `hermes-bot--<16 hex of sha256>`. A profile name never starts with «-», so the two forms never meet.
 */
export function hermesBotClientLabel(profile: string): string {
  if (!HERMES_PROFILE_ID.test(profile)) throw new Error('The Hermes profile name is not valid.');
  return DIRECT_LABEL.test(profile) ? `${HERMES_BOT_CLIENT_PREFIX}${profile}`
    : `${HERMES_BOT_CLIENT_PREFIX}-${createHash('sha256').update(profile).digest('hex').slice(0, 16)}`;
}

/** `~/.hermes` is the profile `default`; `~/.hermes/profiles/<id>` is `<id>`. Any other home names no bot of this Mac. */
export function hermesProfileFromHome(hermesHome: string | undefined, home: string): string | null {
  if (!hermesHome || hermesHome.includes('\0') || !home) return null;
  const root = resolve(home, '.hermes'), path = resolve(hermesHome);
  if (path === root) return 'default';
  const name = basename(path);
  return dirname(path) === join(root, 'profiles') && HERMES_PROFILE_ID.test(name) && name !== 'default' ? name : null;
}

/** The receipt label for a stdio connection, or null when the client is not a Hermes bot's runtime on this Mac. */
export function hermesStdioReceiptClient(clientName: unknown, env: Record<string, string | undefined>, home: string): string | null {
  if (clientName !== HERMES_RUNTIME_CLIENT_NAME) return null;
  const profile = hermesProfileFromHome(env.HERMES_HOME, home);
  return profile ? hermesBotClientLabel(profile) : null;
}
