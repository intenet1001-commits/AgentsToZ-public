import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {containsHighConfidenceWhatISaidSecret} from '../whatISaidRedaction';
import {withOwnedPortalFileLock} from '../portalFileLock';
import {externalAiError} from './errors';
import {externalAiSend} from './egress';
import {checkServiceDir, ensureServiceDir, externalAiFileIo, externalAiServiceDir, readPrivate} from './fsPrivate';
import {EXTERNAL_AI_SERVICES} from './protocol';
import type {ExternalAiRuntime, ExternalAiServiceAdapter} from './runtime';
import {nextUtcMonthStart} from './usage';
import type {TavilyRequest} from './tavilyProtocol';

const SERVICE = 'tavily';
const spec = EXTERNAL_AI_SERVICES[SERVICE];
const MAX_RECEIPTS = 256;
const RECEIPT_AGE = 24 * 60 * 60 * 1000;
const RESULT_CACHE_SIZE = 16;
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function usageBalance(value: unknown): number | null {
  const usage = record(value);
  const key = record(usage.key);
  const account = record(usage.account);
  if (!integer(account.plan_usage) || !integer(account.plan_limit) || !integer(key.usage) ||
    !(key.limit === null || integer(key.limit))) return null;
  const remainingKey = key.limit === null ? Infinity : key.limit - key.usage;
  return Math.max(0, Math.min(remainingKey, account.plan_limit - account.plan_usage));
}

export function createTavilyConnectionAdapter(send = externalAiSend): ExternalAiServiceAdapter {
  return {
    credentialSetupAvailable: true,
    async checkKey(key, signal) {
      const response = await send({service: SERVICE, host: spec.hosts[0]!, path: '/usage', method: 'GET',
        operation: 'check', key, signal, deadlineMs: 9000, maxBytes: 8192, beforeFetch: () => !signal.aborted});
      if (!response.ok) return 'unknown';
      if (response.status === 401 || response.status === 403) return 'rejected';
      return response.status === 200 && usageBalance(response.json) !== null ? 'ready' : 'unknown';
    },
  };
}

type Result = {url: string; title: string; excerpt: string};
const clean = (text: unknown, length: number) => typeof text === 'string' && !containsHighConfidenceWhatISaidSecret(text)
  ? text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, length) : '';

function publicResults(value: unknown): Result[] | null {
  const rows = record(value).results;
  if (!Array.isArray(rows)) return null;
  const results: Result[] = [];
  for (const candidate of rows.slice(0, 8)) {
    const row = record(candidate);
    if (typeof row.url !== 'string' || row.url.length > 1024 || containsHighConfidenceWhatISaidSecret(row.url)) continue;
    try {
      const url = new URL(row.url);
      if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.') ||
          /^[\d.]+$/.test(url.hostname) || /\.(?:localhost|local|internal|test)$/.test(url.hostname)) continue;
      url.search = '';
      url.hash = '';
      results.push({url: url.href, title: clean(row.title, 200), excerpt: clean(row.content, 650)});
    } catch { /* A result is data only. URLs are never fetched here. */ }
    if (results.length === 5) break;
  }
  return results;
}

type Outcome = 'pending' | 'ok' | 'refused' | 'limited' | 'rate' | 'key-rejected' | 'unconfirmed';
const OUTCOMES = new Set<Outcome>(['pending', 'ok', 'refused', 'limited', 'rate', 'key-rejected', 'unconfirmed']);
type Receipt = {idHash: string; inputHash: string; at: number; state: Outcome};
type Search = Extract<TavilyRequest, {operation: 'search'}>;

export class TavilySearch {
  #results = new Map<string, Result[]>();
  #searching = new Set<string>();
  #cooldownUntil = 0;

  constructor(private readonly appData: string, private readonly runtime: ExternalAiRuntime,
    private readonly send = externalAiSend) {}

  private file() { return join(externalAiServiceDir(this.appData, SERVICE), 'search-receipts.json'); }

  private receipts(): Receipt[] {
    if (checkServiceDir(this.appData, SERVICE) === 'missing') return [];
    const raw = readPrivate(this.file());
    if (raw === null) return [];
    if (Buffer.byteLength(raw) > 65_536) throw externalAiError('EXT_AI_REQUEST_INVALID');
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows) || rows.length > MAX_RECEIPTS || rows.some(item => {
      const row = record(item);
      return Object.keys(row).sort().join(',') !== 'at,idHash,inputHash,state' ||
        typeof row.idHash !== 'string' || !/^[a-f0-9]{64}$/.test(row.idHash) ||
        typeof row.inputHash !== 'string' || !/^[a-f0-9]{64}$/.test(row.inputHash) ||
        !integer(row.at) || !OUTCOMES.has(row.state as Outcome);
    })) throw externalAiError('EXT_AI_REQUEST_INVALID');
    return rows;
  }

  private async change<T>(edit: (rows: Receipt[]) => T): Promise<T> {
    const dir = ensureServiceDir(this.appData, SERVICE);
    const file = this.file();
    return withOwnedPortalFileLock(file + '.lock', () => {
      const rows = this.receipts();
      const value = edit(rows);
      externalAiFileIo.write(dir, file, JSON.stringify(rows));
      return value;
    }, {label: 'Tavily search receipt', deadOwnerRecoveryClass: 'manual', canRecoverDeadOwner: () => false});
  }

  private reply(idHash: string, receipt: Receipt | undefined) {
    if (!receipt) return {state: 'not-found' as const};
    const results = this.#results.get(idHash);
    const state = receipt.state === 'ok' && !results ? 'result-expired'
      : receipt.state === 'pending' && !this.#searching.has(idHash) ? 'unconfirmed' : receipt.state;
    return {state, ...(results ? {results, evidence: 'untrusted-public-web' as const} : {})};
  }

  async handle(request: TavilyRequest, permitted: () => boolean) {
    if (!permitted()) throw externalAiError('EXT_AI_REMOTE_REFUSED', 403);
    if (request.operation === 'status') return {state: this.runtime.state(SERVICE)};
    const idHash = sha(request.requestId);
    if (request.operation === 'receipt') return this.reply(idHash, this.receipts().find(row => row.idHash === idHash));

    const query = request.query;
    if (containsHighConfidenceWhatISaidSecret(query) ||
        /(?:[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b\d(?:[\s().+-]*\d){8,}\b|https?:\/\/|(?:^|\s)[~]?\/(?:Users|home|private|Volumes|tmp)\/|\b[A-Za-z]:\\)/i.test(query)) {
      throw externalAiError('EXT_AI_REQUEST_INVALID');
    }
    const inputHash = sha(query);
    const existing = this.receipts().find(row => row.idHash === idHash);
    if (existing) {
      if (existing.inputHash !== inputHash) throw externalAiError('EXT_AI_REQUEST_INVALID');
      return this.reply(idHash, existing);
    }

    if (this.#searching.has(idHash)) return {state: 'pending' as const};
    // Keep each balance check and search together so concurrent calls cannot spend the same local credit.
    if (this.#searching.size > 0) throw externalAiError('EXT_AI_BUSY');
    const run = this.runtime.begin(SERVICE);
    if (!run.ok) throw externalAiError(run.code);
    const {ticket} = run;
    let sent = false;
    let reserved = false;
    this.#searching.add(idHash);
    try {
      const prior = await this.change(rows => {
        const old = rows.find(row => row.idHash === idHash);
        if (old) return old;
        const now = this.runtime.now();
        for (let index = rows.length - 1; index >= 0; index--) {
          if (now - rows[index]!.at > RECEIPT_AGE && !this.#searching.has(rows[index]!.idHash)) rows.splice(index, 1);
        }
        if (rows.length >= MAX_RECEIPTS) throw externalAiError('EXT_AI_CAP');
        rows.push({idHash, inputHash, at: now, state: 'pending'});
        return undefined;
      });
      if (prior) {
        if (prior.inputHash !== inputHash) throw externalAiError('EXT_AI_REQUEST_INVALID');
        return this.reply(idHash, prior);
      }
      reserved = true;
      const {state, results} = await this.search(request, () => permitted() && ticket.stillOn(), ticket.signal, value => { sent = value; });
      const receipt = await this.change(rows => {
        const row = rows.find(candidate => candidate.idHash === idHash)!;
        row.state = state;
        return row;
      });
      if (results) {
        if (this.#results.size >= RESULT_CACHE_SIZE) this.#results.delete(this.#results.keys().next().value!);
        this.#results.set(idHash, results);
      }
      return this.reply(idHash, receipt);
    } catch (error) {
      if (!reserved) throw error;
      return {state: 'unconfirmed' as const};
    } finally {
      this.#searching.delete(idHash);
      ticket.settle(sent);
    }
  }

  private async search(request: Search, active: () => boolean, signal: AbortSignal,
    onSent: (value: boolean) => void): Promise<{state: Outcome; results?: Result[]}> {
    const now = this.runtime.now();
    if (now < this.#cooldownUntil) return {state: 'rate'};
    const keyring = this.runtime.keyrings[SERVICE];
    const usage = this.runtime.usage[SERVICE];
    const snapshot = keyring.listSync();
    const beforeFetch = () => active() && keyring.listSync().revision === snapshot.revision;
    const refusal = async (keyId: string, status: number, retryAfter: number | null): Promise<Outcome | null> => {
      if (status === 401 || status === 403) {
        await usage.markKey(keyId, 'rejected');
        return 'key-rejected';
      }
      if (status === 429) {
        this.#cooldownUntil = this.runtime.now() + (retryAfter || 60) * 1000;
        return 'rate';
      }
      if (status === 432 || status === 433) {
        await usage.markKey(keyId, status === 432 ? 'exhausted' : 'paygo-limit', nextUtcMonthStart(now));
        return 'limited';
      }
      return status === 200 ? null : 'unconfirmed';
    };

    // Keys are used in the owner's order (T1, design 4-8): the first key that still has credit wins. A key that is
    // exhausted, over its app cap, rejected or gone from the keychain is passed over for the next one, decided BEFORE the
    // query leaves the Mac, so moving on never resends a search. A rate limit (429) is account-wide and never moves on.
    // Network or unknown answers stop here: they are not proof that this key is spent.
    let skipped: Outcome | null = null;
    let chosen: {keyId: string; key: string} | null = null;
    for (const row of snapshot.keys) {
      if (row.phase !== 'active') continue;
      const keyState = usage.keyState(row.keyId);
      if (!['ready', 'exhausted', 'paygo-limit'].includes(keyState?.state ?? '')) continue;
      if (!active()) return {state: 'refused'};
      const cap = row.monthlyCap ?? spec.limits.defaultMonthlyCap ?? Infinity;
      if (usage.usedThisMonth(row.keyId, now).cost >= cap - spec.limits.reservePerKey ||
          keyState?.until && keyState.until > now) {
        skipped = 'limited';
        continue;
      }
      const credential = await keyring.read(row.keyId, signal);
      if (!credential.ok) {
        // A locked or held keychain affects every key the same way: stop instead of walking the list.
        if (credential.reason !== 'missing') return {state: 'refused'};
        await usage.markKey(row.keyId, 'missing');
        skipped ??= 'key-rejected';
        continue;
      }
      const usageResponse = await this.send({service: SERVICE, host: spec.hosts[0]!, path: '/usage', method: 'GET',
        operation: 'usage', key: credential.key, signal, beforeFetch, deadlineMs: 8500, maxBytes: 32_000});
      if (!usageResponse.ok) return {state: 'unconfirmed'};
      const denied = await refusal(row.keyId, usageResponse.status, usageResponse.retryAfterSeconds);
      if (denied === 'key-rejected') { skipped ??= denied; continue; }
      if (denied === 'limited') { skipped = denied; continue; }
      if (denied) return {state: denied};
      const remaining = usageBalance(usageResponse.json);
      if (remaining === null) return {state: 'unconfirmed'};
      if (remaining <= spec.limits.reservePerKey) {
        await usage.markKey(row.keyId, 'exhausted', nextUtcMonthStart(now));
        skipped = 'limited';
        continue;
      }
      chosen = {keyId: row.keyId, key: credential.key};
      break;
    }
    if (!chosen) return {state: skipped ?? 'refused'};
    const key = chosen;
    const send = (path: '/search', body: string) => this.send({service: SERVICE, host: spec.hosts[0]!,
      path, method: 'POST', operation: path.slice(1), key: key.key,
      body, signal, beforeFetch, deadlineMs: 8500, maxBytes: 32_000});

    if (!beforeFetch()) return {state: 'refused'};
    const response = await send('/search', JSON.stringify({query: request.query, search_depth: 'basic',
      auto_parameters: false, include_answer: false, include_raw_content: false, include_usage: true, max_results: 5}));
    const sent = response.ok || response.sent;
    onSent(sent);
    const reported = response.ok ? record(record(response.json).usage).credits : null;
    const cost = integer(reported) && reported <= 100 ? Math.max(1, reported)
      : !response.ok || response.status === 200 ? 1 : 0;
    if (sent) await usage.record({keyId: key.keyId, cost, sent: true, source: 'mcp', at: now});
    if (!response.ok) return {state: 'unconfirmed'};
    // A search refused after it was sent is not retried with another key: the next request starts from the next key.
    const denied = await refusal(key.keyId, response.status, response.retryAfterSeconds);
    if (denied) return {state: denied};
    if (!active()) return {state: 'unconfirmed'};
    const results = publicResults(response.json);
    return results ? {state: 'ok', results} : {state: 'unconfirmed'};
  }
}
