/**
 * Which inference providers this Mac's Hermes can use now — **by provider name and status word only** (사용자 규칙
 * 2026-10-25: 「판정은 provider 이름만 보고 비밀값은 읽지도 출력하지도 않습니다」).
 *
 * How: `hermes auth list` prints one header line per provider — `anthropic (2 credentials):` — followed by one indented
 * row per credential (hermes_cli/auth_commands.py auth_list_command, Hermes v1.0.7):
 *
 *     `  #<n>  <label:<20> <auth_type:<7> id=<id> priority=<p> <source><status> <marker>`
 *
 * The header gives the provider name. From a row only the **status words after the `priority=<p> <source>` column** are
 * classified (rule 2026-12-20, 「온보딩에서 헤르메스 코덱스·클로드 OAuth」): the part before the last ` priority=` —
 * label, auth type, id — is never parsed, stored, logged or returned; the label is printed before the id and priority
 * columns, so even a label that contains ` priority=` cannot move the column. Hermes's own status words
 * (`_format_exhausted_status`) are fixed:
 *
 * - (nothing) or `… (ready to retry)` → usable;
 * - `signed out …` (STATUS_DEAD: left rotation, sign in again) and `auth failed … (re-auth may be required)` → that row
 *   needs a sign-in;
 * - `rate-limited …` / `exhausted …` with time left → that row waits for its limit.
 *
 * A provider is `needs-sign-in` when **every** row needs a sign-in, `limited` when no row is usable and at least one is
 * waiting for a limit, otherwise `usable`. A row whose shape is not recognised, and a header with no readable row, count
 * as usable: an unknown format must never refuse a provider the person does have. Per-model cooldown lines
 * (`cooling down for <model>`) are skipped: they bench a row for one model only and Hermes's Codex resolver ignores them.
 * This mirrors Hermes's own runtime: with no singleton login and every pool row dead or cooling, Hermes Codex raises
 * 「No Codex credentials stored. Run `hermes auth add openai-codex --type oauth`」 (hermes_cli/auth_codex.py) even though
 * the header still says `openai-codex (2 credentials):` — the header alone cannot see that.
 *
 * `~/.hermes/auth.json` is never opened and no token, key, id or label leaves this module.
 * Why not an exit code: `hermes auth status <provider>` answers 0 for a provider it has never heard of (measured,
 * 2026-10-25), so it cannot tell the two apart.
 *
 * Browser-safe: no imports, no process. The host supplies the reader.
 */
export const HERMES_AUTH_PROVIDER_LINE = /^([a-z0-9][a-z0-9._-]{0,63})\s\(\d{1,4}\scredentials?\):$/;
const HERMES_AUTH_ROW_LINE = /^ {2}#\d{1,4}\s/;
/** What follows the last ` priority=` of a row: the number, the source token, then Hermes's status words. */
const HERMES_AUTH_ROW_TAIL = /^ priority=-?\d{1,6} \S+(.*)$/;

/** The provider names a `hermes auth list` output claims credentials for. Nothing else in that output is read. */
export function hermesAuthProviders(stdout: string): string[] {
  return [...hermesAuthProviderStates(stdout).keys()];
}

/** One provider's state on this Mac's Hermes, from status words only (see the module comment for the rule). */
export type HermesProviderState = 'usable' | 'needs-sign-in' | 'limited';
/** What one provider means for a launch: one of the states above, or no header for it at all. */
export type HermesProviderReadiness = HermesProviderState | 'missing';

type RowClass = 'usable' | 'sign-in' | 'limited';
/** One row's class from the status words after `priority=<p> <source>`. Never returns or keeps any of the row's text. */
export function hermesAuthRowClass(row: string): RowClass {
  const at = row.lastIndexOf(' priority=');
  if (at < 0) return 'usable';
  const tail = HERMES_AUTH_ROW_TAIL.exec(row.slice(at));
  if (!tail) return 'usable';
  const status = tail[1]!.replace(/←/g, '').trim();
  if (!status) return 'usable';
  if (status.startsWith('signed out') || status.startsWith('auth failed')) return 'sign-in';
  if (status.startsWith('rate-limited') || status.startsWith('exhausted')) return status.endsWith('(ready to retry)') ? 'usable' : 'limited';
  return 'usable';
}

/** Every provider header, in output order, with its state. A row is read only through hermesAuthRowClass. */
export function hermesAuthProviderStates(stdout: string): Map<string, HermesProviderState> {
  const rows = new Map<string, RowClass[]>();
  let current: string | null = null;
  for (const raw of stdout.split('\n', 4_000)) {
    const line = raw.replace(/\r$/, '');
    // Only a line that starts at column 0 is a header; a credential row is indented.
    const name = HERMES_AUTH_PROVIDER_LINE.exec(line)?.[1];
    if (name) {
      if (!rows.has(name)) { if (rows.size >= 64) break; rows.set(name, []); }
      current = name;
      continue;
    }
    if (current && HERMES_AUTH_ROW_LINE.test(line)) { rows.get(current)!.push(hermesAuthRowClass(line)); continue; }
    // A blank line or any other column-0 text ends the group; a model cooldown line (8 spaces) is skipped.
    if (!line.trim() || !/^\s/.test(line)) current = null;
  }
  const states = new Map<string, HermesProviderState>();
  for (const [name, classes] of rows) {
    states.set(name, !classes.length || classes.includes('usable') ? 'usable' : classes.includes('limited') ? 'limited' : 'needs-sign-in');
  }
  return states;
}

/** The provider names a launch may use now. */
export const hermesUsableProviders = (states: ReadonlyMap<string, HermesProviderState>): Set<string> =>
  new Set([...states].flatMap(([name, state]) => state === 'usable' ? [name] : []));

export const hermesProviderReadiness = (states: ReadonlyMap<string, HermesProviderState>, provider: string): HermesProviderReadiness =>
  states.get(provider) ?? 'missing';

/** Where a person signs Hermes in (src/HermesSignInPanel.tsx): every refusal points here. */
export const HERMES_SIGN_IN_WHERE = '「앱 설정 → 계정 → AI 로그인 계정 → Hermes 로그인」(또는 「내 기기와 연결」의 Hermes 로그인)';
/** The person-facing name of the two providers the Hermes variants use; any other provider keeps its id. */
const HERMES_PROVIDER_NAMES: Readonly<Record<string, string>> = {anthropic: 'Claude(anthropic)', 'openai-codex': 'Codex(openai-codex)'};
export const hermesProviderName = (provider: string) => HERMES_PROVIDER_NAMES[provider] ?? provider;

/** Why a launch on `provider` is refused before Hermes starts, in Korean, or null when it may start. */
export function hermesProviderRefusal(provider: string, readiness: HermesProviderReadiness): string | null {
  const name = hermesProviderName(provider);
  if (readiness === 'usable') return null;
  if (readiness === 'needs-sign-in') return `이 Mac의 Hermes ${name} 로그인이 모두 끊겼습니다(로그아웃·인증 실패). ${HERMES_SIGN_IN_WHERE}에서 다시 로그인한 뒤 시작하세요.`;
  if (readiness === 'limited') return `이 Mac의 Hermes ${name} 로그인이 모두 사용 한도에 걸려 기다리는 중입니다. 한도가 풀린 뒤 다시 시작하거나, ${HERMES_SIGN_IN_WHERE}에서 다른 계정을 추가하세요.`;
  return `이 Mac의 Hermes에 ${name} 로그인이 없습니다. ${HERMES_SIGN_IN_WHERE}에서 로그인한 뒤 시작하세요.`;
}

/** Runs `hermes auth list` and returns its stdout. Supplied by the host so this module starts no process itself. */
export type HermesAuthListReader = () => Promise<string>;

/**
 * The provider states, cached for a short window because each read is a CLI start. `null` = this Mac could not be
 * asked (no Hermes CLI, a timeout, an error): the caller must then treat every variant as offerable instead of
 * telling a person that a provider they do have is missing.
 */
export class HermesProviderCredentials {
  #states: ReadonlyMap<string, HermesProviderState> | null = null;
  #readAt = 0;
  #generation = 0;
  #inFlight: Promise<ReadonlyMap<string, HermesProviderState> | null> | null = null;
  constructor(readonly read: HermesAuthListReader, readonly ttlMs = 30_000, readonly now: () => number = Date.now) {}
  /** Each provider's state, or null when Hermes could not be asked. */
  states(): Promise<ReadonlyMap<string, HermesProviderState> | null> {
    if (this.#readAt && this.now() - this.#readAt < this.ttlMs) return Promise.resolve(this.#states);
    if (this.#inFlight) return this.#inFlight;
    const generation = this.#generation;
    // eslint-disable-next-line prefer-const -- read inside its own body, after the first await
    let run!: Promise<ReadonlyMap<string, HermesProviderState> | null>;
    run = (async () => {
      let states: ReadonlyMap<string, HermesProviderState> | null;
      // Always past one await before the bookkeeping below, even when a reader throws synchronously.
      try { states = hermesAuthProviderStates(await Promise.resolve().then(() => this.read())); }
      // Never cached as 「none」: an unanswerable CLI is not a provider list.
      catch { states = null; }
      // A sign-in finished while this read ran (invalidate): its answer may predate it, so it is not kept as fresh.
      if (generation === this.#generation) { this.#states = states; this.#readAt = this.now(); }
      if (this.#inFlight === run) this.#inFlight = null;
      return states;
    })();
    this.#inFlight = run;
    return run;
  }
  /** The providers a launch may use now (every credential signed out or waiting on a limit does not count). */
  async providers(): Promise<ReadonlySet<string> | null> {
    const states = await this.states();
    return states ? hermesUsableProviders(states) : null;
  }
  /** Forget the cached answer (a sign-in terminal opened or finished), so the next read asks Hermes again. */
  invalidate(): void { this.#generation++; this.#readAt = 0; this.#inFlight = null; }
  /**
   * The same list, but never waiting on the CLI longer than `waitMs` (wr-start-choice fix, 2026-12-01). A relay host
   * answers its phones one delivery at a time, so a background probe must not hold typed input behind a cold
   * `hermes auth list` (measured 0.8–2.2s, killed at 8s). Within the window the fresh answer wins; past it the last
   * known list is returned — `null` («could not ask»: every item offered) before the first read — and the read keeps
   * refreshing the cache in the background for the next probe.
   */
  providersWithin(waitMs: number): Promise<ReadonlySet<string> | null> {
    const fresh = this.providers();
    if (this.#readAt && this.now() - this.#readAt < this.ttlMs) return fresh;
    const stale = this.#states ? hermesUsableProviders(this.#states) : null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      fresh,
      new Promise<ReadonlySet<string> | null>(resolve => { timer = setTimeout(() => resolve(stale), Math.max(0, waitMs)); }),
    ]).finally(() => clearTimeout(timer));
  }
}
