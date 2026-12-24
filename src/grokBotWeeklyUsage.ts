import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {readLocalMetadataFile} from './localMetadataFile';
import type {WeeklyUsage} from './weeklyUsage';

/**
 * Grok Bot's weekly allowance for 「주간 잔여」 (2026-11-14). Grok Bot (xAI · Anysphere desktop app, src/grokBotConnection.ts)
 * shows "Weekly usage" itself and keeps the last reading in its client cache: one small JSON file per key under
 * ~/Library/Application Support/Grok Bot/sand-client-persistence, named by the key in lowercase RFC 4648 base32 without
 * padding. The signed-in account is the `client-meta.account-slot` value, and the reading lives at
 * `account.<encodeURIComponent(account)>.weekly-usage.cache` — {schemaVersion:2, value:{kind:'present', selectedTeamId,
 * reading:{usage:{percentUsed, nextResetMs, readForTeamId, …}, readAtMs}}} (measured on 1호 and 3호, Grok Bot 1.0.3).
 *
 * It is a private cache with no public contract, so this only reads it, takes three numbers and treats any other shape
 * as unknown — never 0 or 100. It changes only when Grok Bot reads its usage again, which is why the figure carries
 * Grok Bot's own reading time and turns 「이전 값」 like the CLI ones. Nothing is written to Grok Bot's folders.
 */
export const GROK_BOT_PERSISTENCE_PATH = ['Library', 'Application Support', 'Grok Bot', 'sand-client-persistence'] as const;
const ACCOUNT_SLOT_KEY = 'sand.client.slice.client-meta.account-slot';
const MAX_BYTES = 4096;

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
/** The cache file name for one key: lowercase base32 of its UTF-8 bytes, no padding, then `.blob`. */
export function grokBotCacheFileName(key: string): string {
  let bits = 0, value = 0, out = '';
  for (const byte of new TextEncoder().encode(key)) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out + '.blob';
}
export function grokBotWeeklyUsageKey(account: string): string {
  return `sand.client.slice.account.${encodeURIComponent(account)}.weekly-usage.cache`;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The signed-in account from `client-meta.account-slot`, or null for any other shape. */
export function parseGrokBotAccountSlot(text: string): string | null {
  try {
    const v = JSON.parse(text);
    return plain(v) && v.schemaVersion === 1 && typeof v.value === 'string' && v.value.length > 0 && v.value.length <= 256 ? v.value : null;
  } catch { return null; }
}

/**
 * One weekly bucket from the cache, or null. A reading for another team than the one selected, a missing reset time or a
 * percentage that is not a number is unknown. Above 100% (on-demand use past the included limit) leaves 0% of the week.
 */
export function parseGrokBotWeeklyUsage(text: string): {remainingPercent: number; resetsAt: number; checkedAt: string} | null {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return null; }
  if (!plain(v) || v.schemaVersion !== 2 || !plain(v.value) || v.value.kind !== 'present') return null;
  const reading = v.value.reading;
  if (!plain(reading) || !plain(reading.usage) || !finite(reading.readAtMs) || reading.readAtMs <= 0) return null;
  const usage = reading.usage, selected = v.value.selectedTeamId ?? null, readFor = usage.readForTeamId ?? null;
  if (selected !== readFor || usage.hasNonZeroIncludedLimit !== true) return null;
  if (!finite(usage.percentUsed) || usage.percentUsed < 0 || !finite(usage.nextResetMs) || usage.nextResetMs <= 0) return null;
  const remainingPercent = Math.round(Math.max(0, 100 - usage.percentUsed) * 10) / 10;
  return {remainingPercent, resetsAt: usage.nextResetMs / 1000, checkedAt: new Date(reading.readAtMs).toISOString()};
}

const statOf = (path: string) => { try { return lstatSync(path); } catch { return null; } };
/** A small regular file of this user that nobody else can write, read without following links; otherwise null. */
function readOwnFile(path: string): string | null {
  const s = statOf(path);
  if (!s || !s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.uid !== process.getuid?.() || (s.mode & 0o022)) return null;
  return readLocalMetadataFile(path, MAX_BYTES);
}

/**
 * This Mac's Grok Bot row, or null when Grok Bot is not on this Mac at all (then the card shows no Grok column).
 * `connected` means a reading was found; a Grok Bot that has not shown its usage yet is 「확인 안 됨」.
 */
export function readGrokBotWeeklyUsage(home: string, options: {platform?: string; applications?: readonly string[]} = {}): WeeklyUsage | null {
  if ((options.platform ?? process.platform) !== 'darwin') return null;
  const dir = join(home, ...GROK_BOT_PERSISTENCE_PATH);
  const installed = (options.applications ?? ['/Applications', join(home, 'Applications')]).some(root => statOf(join(root, 'Grok Bot.app'))?.isDirectory());
  const folder = statOf(dir);
  if (!installed && !folder) return null;
  const unknown: WeeklyUsage = {provider: 'grok', buckets: [], checkedAt: null, source: 'unavailable', connected: false, canConnect: false};
  // Grok Bot's own folder: a real directory of this user that nobody else can write into.
  if (!folder || !folder.isDirectory() || folder.isSymbolicLink() || folder.uid !== process.getuid?.() || (folder.mode & 0o022)) return unknown;
  const slot = readOwnFile(join(dir, grokBotCacheFileName(ACCOUNT_SLOT_KEY)));
  const account = slot === null ? null : parseGrokBotAccountSlot(slot);
  if (!account) return unknown;
  const text = readOwnFile(join(dir, grokBotCacheFileName(grokBotWeeklyUsageKey(account))));
  const reading = text === null ? null : parseGrokBotWeeklyUsage(text);
  if (!reading) return unknown;
  return {provider: 'grok', buckets: [{label: '주간', remainingPercent: reading.remainingPercent, resetsAt: reading.resetsAt}],
    checkedAt: reading.checkedAt, source: 'app', connected: true, canConnect: false};
}
