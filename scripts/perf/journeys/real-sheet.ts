#!/usr/bin/env bun
/**
 * Journey scoring (M6) — the real-device sheet (M6-DESIGN §4.1–4.2, J4).
 *
 *   bun scripts/perf/journeys/real-sheet.ts --sheet <csv> [--auto <journeys.json>] [--out <dir>] [--q1-answered]
 *
 * The owner records one CSV row per real run (hand + video) for AZ, Orca and Paseo, starting from
 * `real-sheet.template.csv`. This tool
 *   1. checks every cell: the column set, value formats, and content that must never be kept (URL query, token-like
 *      strings, e-mail addresses — `video_sha256` is the one column allowed to hold a long hex string);
 *   2. applies the timing rules: ②-notif and ④-* need the Mac left alone ≥ 4 minutes between `prompt_sent_at` and
 *      `event_at`; AZ cold starts (①-cold, ②-icon, ④-cold) need ≥ 11 minutes between `last_controller_touch_at` and
 *      `t0_at` (the host only goes dormant 10 minutes after the last controller); a row that breaks a rule is invalid,
 *      never re-scored. AZ ②-notif/④ with `screen_control=off` is `blocked`, neither PASS nor FAIL;
 *   3. merges the sheet into the automatic `journeys.json` (or scores the sheet alone) through `buildVerdicts`:
 *      AZ rows give the real columns (k/n, step max, worst time of the runs), Orca/Paseo rows replace the BASELINE
 *      estimates of competitors.json with measured values (confidence M), and real invariant violations
 *      (wrong session, duplicate send, lost draft, announced loss) join the automatic ones.
 *
 * Output goes to `--out` or, by default, a folder under `$TMPDIR/agentstoz-journeys/` — never the repo.
 * Nothing here reads or keeps video files; only their names and SHA-256.
 */
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {
  JOURNEY_SCORES_KIND, JOURNEY_SCORES_SCHEMA_VERSION, forbiddenContent, validateJourneyScores,
  type InvariantCounts, type JourneyScores, type VariantSummary,
} from './schema';
import {
  buildVerdicts, validateCompetitors, verdictLabel, type CompetitorsFile, type CompetitorValue, type RealVariantSummary, type VerdictRow,
} from './verdict';

const HERE = import.meta.dir;

// ───────────────────────── columns ─────────────────────────

/** MEASUREMENT-SCRIPTS 「기록」, then the M6 columns (§4.2), then the times and T0 the M6 rules need. */
export const REAL_SHEET_COLUMNS = [
  'product', 'app_version', 'journey', 'variant', 'path', 'device', 'os_version', 'run', 'start_state',
  'permission_mode', 'steps', 'passcode_steps', 't0_at', 't_first_visible_ms', 't_tappable_ms', 't_saved_ms', 't_end_ms',
  't_reflect_ms', 't_push_ms', 'success', 'failure_reason', 'wrong_session', 'duplicate_send', 'draft_lost',
  'screen_control', 'prompt_sent_at', 'event_at', 'last_controller_touch_at', 'host_cadence', 'reset_done',
  'timing_method', 'video_file', 'video_sha256', 'frame_t0', 'frame_end', 'observer', 'notes',
] as const;
export type RealColumn = typeof REAL_SHEET_COLUMNS[number];
export type RealRow = Record<RealColumn, string> & { line: number };

export const MAC_IDLE_MIN_MS = 4 * 60_000;
export const COLD_HYGIENE_MIN_MS = 11 * 60_000;
/** Variants whose event must come ≥ 4 minutes after the delayed prompt (the Mac is left alone). */
export const MAC_IDLE_VARIANTS: ReadonlySet<string> = new Set(['②-notif', '④-cold', '④-warm']);
/** AZ cold starts: the host must have been dormant (no controller for ≥ 11 minutes). */
export const COLD_VARIANTS: ReadonlySet<string> = new Set(['①-cold', '②-icon', '④-cold']);
/** AZ variants whose push only flows with Screen control on: off = blocked. */
export const SCREEN_CONTROL_VARIANTS: ReadonlySet<string> = new Set(['②-notif', '④-cold', '④-warm']);

// ───────────────────────── CSV ─────────────────────────

/** RFC 4180: comma separated, `"` quoted, `""` inside quotes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const body = text.replace(/^﻿/, '');
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (quoted) {
      if (ch === '"') {
        if (body[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && body[i + 1] === '\n') i += 1;
      row.push(cell); cell = '';
      rows.push(row); row = [];
    } else cell += ch;
  }
  if (quoted) throw new Error('CSV ends inside a quoted cell');
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => !(r.length === 1 && r[0] === ''));
}

const quote = (cell: string) => (/[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell);
export const toCsv = (rows: readonly (readonly string[])[]): string => rows.map(row => row.map(quote).join(',')).join('\n') + '\n';

// ───────────────────────── parsing ─────────────────────────

const ISO_AT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(?:Z|[+-](\d{2}):(\d{2}))$/;

/**
 * An ISO 8601 time with a zone, as epoch ms — or null when it is malformed or impossible (hour 25, minute 61, month 13,
 * 30 February, a zone past ±23:59). Date.parse alone lets some of these through or rolls them over (review R12).
 */
export function isoTime(value: string): number | null {
  const match = ISO_AT.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute, second, zoneHour, zoneMinute] = match.slice(1).map(part => (part === undefined ? 0 : Number(part))) as number[];
  const daysInMonth = new Date(Date.UTC(year!, month!, 0)).getUTCDate();
  if (month! < 1 || month! > 12 || day! < 1 || day! > daysInMonth || hour! > 23 || minute! > 59 || second! > 59 || zoneHour! > 23 || zoneMinute! > 59) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}
const COUNT = /^\d+$/;
const FRAME = /^(?:\d+(?:\.\d+)?|\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?)$/;
const ENUMS: Partial<Record<RealColumn, readonly string[]>> = {
  product: ['AZ', 'Orca', 'Paseo'],
  path: ['relay', 'lan', 'tailscale', 'local'],
  success: ['Y', 'N'],
  wrong_session: ['Y', 'N'],
  duplicate_send: ['Y', 'N'],
  draft_lost: ['Y', 'N', 'announced'],
  screen_control: ['on', 'off', ''],
  host_cadence: ['dormant', 'unknown', 'awake', ''],
  reset_done: ['Y', 'N'],
  timing_method: ['quicktime', 'camera', 'mac-clock-in-frame'],
};
const REQUIRED: readonly RealColumn[] = ['product', 'app_version', 'journey', 'variant', 'path', 'device', 'os_version', 'run', 'start_state', 'success', 'wrong_session', 'duplicate_send', 'draft_lost', 'reset_done', 'timing_method', 'observer'];
const MS_COLUMNS: readonly RealColumn[] = ['t_first_visible_ms', 't_tappable_ms', 't_saved_ms', 't_end_ms', 't_reflect_ms', 't_push_ms'];
const AT_COLUMNS: readonly RealColumn[] = ['t0_at', 'prompt_sent_at', 'event_at', 'last_controller_touch_at'];

export interface ParsedSheet { rows: RealRow[]; errors: string[] }

/** Structural check of the whole sheet. Any error means the sheet is not used at all. */
export function parseRealSheet(text: string, knownVariants: ReadonlySet<string>): ParsedSheet {
  const errors: string[] = [];
  let table: string[][];
  try { table = parseCsv(text); } catch (error) { return {rows: [], errors: [(error as Error).message]}; }
  const header = table[0] ?? [];
  const missing = REAL_SHEET_COLUMNS.filter(column => !header.includes(column));
  const unknown = header.filter(column => !(REAL_SHEET_COLUMNS as readonly string[]).includes(column));
  const duplicate = header.filter((column, index) => header.indexOf(column) !== index);
  if (missing.length) errors.push(`missing columns: ${missing.join(', ')}`);
  if (unknown.length) errors.push(`unknown columns: ${unknown.join(', ')}`);
  if (duplicate.length) errors.push(`duplicate columns: ${duplicate.join(', ')}`);
  if (errors.length) return {rows: [], errors};
  const rows: RealRow[] = [];
  table.slice(1).forEach((cells, index) => {
    const line = index + 2;
    if (cells.length !== header.length) { errors.push(`line ${line}: ${cells.length} cells, header has ${header.length}`); return; }
    const row = {line} as RealRow;
    header.forEach((column, at) => { row[column as RealColumn] = cells[at]!.trim(); });
    const bad = (column: RealColumn, why: string) => errors.push(`line ${line} ${column}: ${why}`);
    for (const column of REQUIRED) if (!row[column]) bad(column, 'required');
    for (const [column, allowed] of Object.entries(ENUMS) as [RealColumn, readonly string[]][]) {
      if (row[column] && !allowed.includes(row[column])) bad(column, `must be one of ${allowed.filter(Boolean).join('/')}`);
    }
    if (row.variant && !knownVariants.has(row.variant)) bad('variant', `unknown variant ${row.variant}`);
    if (row.run && (!COUNT.test(row.run) || Number(row.run) < 1)) bad('run', 'must be a positive integer');
    for (const column of ['steps', 'passcode_steps', ...MS_COLUMNS] as RealColumn[]) if (row[column] && !COUNT.test(row[column])) bad(column, 'must be a non-negative integer or empty');
    for (const column of AT_COLUMNS) if (row[column] && isoTime(row[column]) === null) bad(column, 'must be an ISO 8601 time with a zone (2026-12-06T09:30:00+09:00)');
    for (const column of ['frame_t0', 'frame_end'] as RealColumn[]) if (row[column] && !FRAME.test(row[column])) bad(column, 'must be a frame number or a timecode');
    if (row.video_sha256 && !/^[a-f0-9]{64}$/.test(row.video_sha256)) bad('video_sha256', 'must be 64 lowercase hex characters');
    if (row.video_file && /[\\/]/.test(row.video_file)) bad('video_file', 'a file name only, not a path');
    if (row.success === 'Y' && row.failure_reason) bad('failure_reason', 'a successful run has no failure reason');
    if (row.success === 'N' && !row.failure_reason) bad('failure_reason', 'required when success is N');
    if (row.success === 'Y' && !row.steps) bad('steps', 'required when success is Y');
    for (const column of REAL_SHEET_COLUMNS) {
      if (column === 'video_sha256' || !row[column]) continue;
      const found = forbiddenContent(row[column]);
      if (found) bad(column, `holds content that must not be kept (${found})`);
    }
    rows.push(row);
  });
  return {rows, errors};
}

// ───────────────────────── rules ─────────────────────────

export type RowStatus = 'ok' | 'invalid' | 'blocked';
export interface RowJudgement { status: RowStatus; reasons: string[] }

/** A malformed or impossible time counts as missing, which makes a row that needs it invalid. */
const at = (value: string): number | null => (value ? isoTime(value) : null);

/** The M6 timing and permission rules for one row (pure). Invalid rows are dropped from scoring, never re-scored. */
export function judgeRow(row: RealRow): RowJudgement {
  const reasons: string[] = [];
  let status: RowStatus = 'ok';
  const invalid = (why: string) => { status = 'invalid'; reasons.push(why); };
  if (row.reset_done !== 'Y') invalid('reset not done before the run');
  if (MAC_IDLE_VARIANTS.has(row.variant)) {
    const sent = at(row.prompt_sent_at);
    const event = at(row.event_at);
    if (sent === null || event === null) invalid('prompt_sent_at and event_at are required (Mac idle ≥ 4 min)');
    else if (event - sent < MAC_IDLE_MIN_MS) invalid(`event ${Math.round((event - sent) / 1000)} s after the prompt, needs ≥ ${MAC_IDLE_MIN_MS / 1000} s with the Mac left alone`);
  }
  if (row.product === 'AZ' && COLD_VARIANTS.has(row.variant)) {
    const touched = at(row.last_controller_touch_at);
    const t0 = at(row.t0_at);
    if (touched === null || t0 === null) invalid('t0_at and last_controller_touch_at are required (cold start hygiene)');
    else if (t0 - touched < COLD_HYGIENE_MIN_MS) invalid(`last controller ${Math.round((t0 - touched) / 1000)} s before T0, needs ≥ ${COLD_HYGIENE_MIN_MS / 1000} s`);
    if (row.host_cadence === 'awake') invalid('host was awake at T0');
  }
  if (status === 'ok' && row.product === 'AZ' && SCREEN_CONTROL_VARIANTS.has(row.variant)) {
    if (row.screen_control !== 'on') { status = 'blocked'; reasons.push(`screen control ${row.screen_control || 'not recorded'}: AZ push does not flow`); }
  }
  return {status, reasons};
}

// ───────────────────────── summaries ─────────────────────────

/** A competitor's real value replaces its BASELINE estimate only from this many valid runs. */
export const COMPETITOR_MIN_REAL_RUNS = 3;
const ZERO_INVARIANTS = (): InvariantCounts => ({wrongSession: 0, sendCount: 0, resendAfterUnknown: 0, draftLost: 0, lossAnnounced: 0, unexpectedDialog: 0, resizeWhileViewing: 0, pageErrors: 0, unmocked: 0});
const maxOf = (values: (number | null)[]): number | null => { const v = values.filter((x): x is number => x !== null); return v.length ? Math.max(...v) : null; };
const countOf = (values: (number | null)[]): number => values.filter(x => x !== null).length;
const num = (value: string): number | null => (value === '' ? null : Number(value));

export interface RealSummary {
  az: Record<string, RealVariantSummary>;
  measured: Record<string, { orca?: CompetitorValue; paseo?: CompetitorValue }>;
  invariants: Record<string, InvariantCounts>;
  blocked: Record<string, string>;
  journeys: Record<string, string>;
  /** Why a measurement was not used (a competitor with fewer than three valid runs). */
  notes: string[];
  rows: { line: number; product: string; variant: string; status: RowStatus; reasons: string[] }[];
}

export function summarizeReal(rows: readonly RealRow[]): RealSummary {
  const summary: RealSummary = {az: {}, measured: {}, invariants: {}, blocked: {}, journeys: {}, notes: [], rows: []};
  const groups = new Map<string, { row: RealRow; judgement: RowJudgement }[]>();
  for (const row of rows) {
    const judgement = judgeRow(row);
    summary.rows.push({line: row.line, product: row.product, variant: row.variant, status: judgement.status, reasons: judgement.reasons});
    summary.journeys[row.variant] ??= row.journey;
    const key = `${row.product}\u0000${row.variant}`;
    groups.set(key, [...(groups.get(key) ?? []), {row, judgement}]);
  }
  for (const [key, entries] of groups) {
    const [product, variant] = key.split('\u0000') as [string, string];
    const valid = entries.filter(entry => entry.judgement.status === 'ok').map(entry => entry.row);
    const success = valid.filter(row => row.success === 'Y');
    if (product === 'AZ') {
      const invariants = summary.invariants[variant] ??= ZERO_INVARIANTS();
      // Every AZ row, whatever its status: invalidating a row for timing or reset reasons afterwards must not erase a
      // wrong session, a duplicate send or a lost draft that really happened on the device (review R9).
      for (const {row} of entries) {
        if (row.wrong_session === 'Y') invariants.wrongSession += 1;
        // A message that went twice on a real device is the resend the harness exists to forbid.
        if (row.duplicate_send === 'Y') invariants.sendCount += 1;
        if (row.draft_lost === 'Y') invariants.draftLost += 1;
        if (row.draft_lost === 'announced') invariants.lossAnnounced += 1;
      }
      if (!valid.length && entries.some(entry => entry.judgement.status === 'blocked')) {
        summary.blocked[variant] = entries.find(entry => entry.judgement.status === 'blocked')!.judgement.reasons[0]!;
        continue;
      }
      summary.az[variant] = {
        k: success.length,
        n: valid.length,
        stepsMax: maxOf(success.map(row => num(row.steps))),
        // Time maxima over every valid row: a slow run that then failed is still the worst case (review R6).
        timeMax3: maxOf(valid.map(row => num(row.t_end_ms))),
        firstVisibleMax: maxOf(valid.map(row => num(row.t_first_visible_ms))),
        firstVisibleN: countOf(valid.map(row => num(row.t_first_visible_ms))),
        reflectMax: maxOf(valid.map(row => num(row.t_reflect_ms))),
        reflectN: countOf(valid.map(row => num(row.t_reflect_ms))),
      };
      continue;
    }
    if (!valid.length) continue;
    // §4.4 asks for three runs per product; fewer leave the BASELINE estimate in place (review R13).
    if (valid.length < COMPETITOR_MIN_REAL_RUNS) {
      summary.notes.push(`${product} ${variant}: ${valid.length} valid real run${valid.length === 1 ? '' : 's'} < ${COMPETITOR_MIN_REAL_RUNS}; BASELINE estimate kept`);
      continue;
    }
    const side = product === 'Orca' ? 'orca' : 'paseo';
    const unsupported = valid.every(row => row.success === 'N' && row.failure_reason === 'unsupported');
    const steps = success.map(row => num(row.steps)).filter((v): v is number => v !== null);
    const time = maxOf(success.map(row => num(row.t_end_ms)));
    const measured = summary.measured[variant] ??= {};
    if (unsupported) {
      measured[side] = {supported: false, steps: null, timeMs: {max3: null}, confidence: 'M', startState: valid[0]!.start_state, source: `real sheet (${valid.length} runs)`};
    } else if (steps.length && time !== null) {
      // Strict for AZ: a competitor's measured value is its best run.
      measured[side] = {supported: true, steps: {min: Math.min(...steps), max: Math.max(...steps)}, timeMs: {max3: time}, confidence: 'M', startState: valid[0]!.start_state, source: `real sheet (${success.length}/${valid.length} runs)`};
    }
  }
  return summary;
}

// ───────────────────────── merge ─────────────────────────

function stubVariant(id: string, journey: string): VariantSummary {
  return {
    id, journey, surface: /^[⑤⑥⑦]|^⑧[ab]/.test(id) ? 'desktop' : 'phone', engine: 'real', viewport: '', path: null, fake: 'none',
    cadence: 'immediate', reference: false, blockedBy: null, runs: 0, valid: 0, replaced: 0, success: 0, inconclusive: false,
    steps: null, timeMs: {n: 0}, tFirstVisibleMs: {n: 0}, tSavedMs: {n: 0}, tReflectMs: {n: 0}, failures: {}, invariants: ZERO_INVARIANTS(),
  };
}

export interface MergeResult { variants: VariantSummary[]; competitors: CompetitorsFile; verdicts: VerdictRow[]; notes: string[] }

export function mergeReal(auto: JourneyScores | null, competitors: CompetitorsFile, real: RealSummary, options: { q1Answered: boolean }): MergeResult {
  const notes: string[] = [];
  const byId = new Map<string, VariantSummary>((auto?.variants ?? []).map(variant => [variant.id, structuredClone(variant)]));
  for (const id of new Set([...Object.keys(real.az), ...Object.keys(real.blocked), ...Object.keys(real.invariants)])) {
    if (!byId.has(id)) byId.set(id, stubVariant(id, real.journeys[id] ?? id));
  }
  for (const [id, variant] of byId) {
    const extra = real.invariants[id];
    if (extra) for (const key of Object.keys(extra) as (keyof InvariantCounts)[]) variant.invariants[key] += extra[key];
    if (real.blocked[id] && !real.az[id]) {
      variant.blockedBy = real.blocked[id]!;
    } else if (variant.blockedBy && real.az[id]?.n) {
      notes.push(`${id}: automatic path blocked (${variant.blockedBy}); scored from the real sheet only`);
      variant.blockedBy = null;
    }
  }
  const merged: CompetitorsFile = structuredClone(competitors);
  for (const [id, measured] of Object.entries(real.measured)) {
    const entry = merged.variants[id] ??= {};
    if (measured.orca) entry.orca = measured.orca;
    if (measured.paseo) entry.paseo = measured.paseo;
  }
  notes.push(...real.notes);
  const variants = [...byId.values()];
  const env = auto?.environment as { noisy?: { set?: boolean }; stepsOnly?: boolean } | undefined;
  if (auto && !auto.valid) notes.push(`automatic set invalid — no criterion passes: ${auto.invalidReasons.join(' | ') || 'no reason recorded'}`);
  const verdicts = buildVerdicts(variants, merged, real.az, {
    setValid: auto ? auto.valid : true,
    q1Answered: options.q1Answered, noisy: Boolean(env?.noisy?.set) || Boolean(env?.stepsOnly) || !auto,
    compat: {oldMac: null, oldPhone: null}, external: {verify: null, testerQuick: null, personas: null, webProfile: null},
  });
  return {variants, competitors: merged, verdicts, notes};
}

export function renderRealMarkdown(merge: MergeResult, real: RealSummary, header: { date: string; auto: string | null; autoValid?: { valid: boolean; reasons: readonly string[] } | null; sheet: string }): string {
  const lines = [`# 여정 채점 (실기 합침) — ${header.date}`, '', `- 실기 표: ${header.sheet} · 자동 세트: ${header.auto ?? '없음(실기만)'}`];
  if (header.autoValid) {
    lines.push(header.autoValid.valid
      ? '- 자동 세트 유효'
      : `- **자동 세트 무효** — 어느 기준도 PASS가 되지 않는다: ${header.autoValid.reasons.join(' | ') || '사유 없음'}`);
  }
  const dropped = real.rows.filter(row => row.status !== 'ok');
  if (dropped.length) {
    lines.push(`- 채점에서 뺀 줄 ${dropped.length}개:`);
    for (const row of dropped) lines.push(`  - ${row.line}행 ${row.product} ${row.variant}: ${row.status === 'blocked' ? 'blocked' : '무효'} — ${row.reasons.join('; ')}`);
  }
  for (const note of merge.notes) lines.push(`- ${note}`);
  lines.push('', '| 변형 | AZ 자동 최대 | AZ 실기 최대 (k/n) | Orca | Paseo | 편의 | 안정성 | 속도 | 안전 |', '|---|---|---|---|---|---|---|---|---|');
  for (const row of merge.verdicts) {
    const variant = merge.variants.find(v => v.id === row.variant)!;
    const realRow = real.az[row.variant];
    const side = (value: number | 'unsupported' | null, confidence?: string) => value === null ? '—' : value === 'unsupported' ? '미지원' : `${value}${confidence && confidence !== 'M' ? ` (${confidence})` : ' (실측)'}`;
    const entry = merge.competitors.variants[row.variant];
    lines.push(`| ${row.variant} | ${variant.steps?.max ?? '—'} | ${realRow ? `${realRow.stepsMax ?? '—'} (${realRow.k}/${realRow.n})` : '—'} | ${side(row.convenience.orca, entry?.orca?.confidence)} | ${side(row.convenience.paseo, entry?.paseo?.confidence)} | ${verdictLabel(row.convenience)} | ${verdictLabel(row.stability)} | ${row.speed ? verdictLabel(row.speed) : '—'} | ${verdictLabel(row.safety)} |`);
  }
  lines.push('', '- `보류`·`blocked`·`미측정`·`잠정`·`소유자 판단 필요`는 PASS가 아니다.');
  return `${lines.join('\n')}\n`;
}

// ───────────────────────── command ─────────────────────────

export interface RealSheetArgs { sheet: string; auto: string | null; outDir: string; q1Answered: boolean }

export function parseRealArgs(argv: readonly string[], stamp: string, tmp = tmpdir()): RealSheetArgs {
  let sheet: string | null = null;
  let auto: string | null = null;
  let outDir = join(tmp, 'agentstoz-journeys', `real-${stamp}`);
  let q1Answered = false;
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]!;
    const value = () => { const next = argv[i + 1]; if (next === undefined || next.startsWith('--')) throw new Error(`${flag} needs a value`); i += 1; return next; };
    if (flag === '--sheet') sheet = resolve(value());
    else if (flag === '--auto') auto = resolve(value());
    else if (flag === '--out') outDir = resolve(value());
    else if (flag === '--q1-answered') q1Answered = true;
    else throw new Error(`unknown argument: ${flag}`);
  }
  if (!sheet) throw new Error('--sheet <csv> is required');
  return {sheet, auto, outDir, q1Answered};
}

function main(): number {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const args = parseRealArgs(process.argv.slice(2), stamp);
  const competitors = JSON.parse(readFileSync(join(HERE, 'competitors.json'), 'utf8')) as CompetitorsFile;
  const competitorErrors = validateCompetitors(competitors);
  if (competitorErrors.length) { console.error(`competitors.json: ${competitorErrors.join('; ')}`); return 1; }
  const parsed = parseRealSheet(readFileSync(args.sheet, 'utf8'), new Set(Object.keys(competitors.variants)));
  if (parsed.errors.length) { console.error(`the sheet is not used:\n- ${parsed.errors.join('\n- ')}`); return 1; }
  let auto: JourneyScores | null = null;
  if (args.auto) {
    if (!existsSync(args.auto)) { console.error(`no such journeys.json: ${args.auto}`); return 1; }
    auto = JSON.parse(readFileSync(args.auto, 'utf8')) as JourneyScores;
    const errors = validateJourneyScores(auto);
    if (errors.length) { console.error(`journeys.json is invalid: ${errors.join('; ')}`); return 1; }
  }
  const real = summarizeReal(parsed.rows);
  const merge = mergeReal(auto, competitors, real, {q1Answered: args.q1Answered});
  const invalidReasons = [...(auto?.invalidReasons ?? [])];
  const scores: JourneyScores = {
    schemaVersion: JOURNEY_SCORES_SCHEMA_VERSION, kind: JOURNEY_SCORES_KIND, valid: auto ? auto.valid : true, invalidReasons,
    environment: {...(auto?.environment ?? {}), real: {sheetRows: parsed.rows.length, rows: real.rows, notes: merge.notes, q1Answered: args.q1Answered}},
    variants: merge.variants, verdicts: merge.verdicts,
  };
  const errors = validateJourneyScores(scores);
  if (errors.length) { console.error(`merged result is invalid: ${errors.join('; ')}`); return 1; }
  mkdirSync(args.outDir, {recursive: true});
  writeFileSync(join(args.outDir, 'journeys-real.json'), `${JSON.stringify(scores, null, 2)}\n`);
  writeFileSync(join(args.outDir, 'journeys-real.md'), renderRealMarkdown(merge, real, {date: new Date().toISOString().slice(0, 10), auto: args.auto ? basename(dirname(args.auto)) + '/' + basename(args.auto) : null, autoValid: auto ? {valid: auto.valid, reasons: auto.invalidReasons} : null, sheet: basename(args.sheet)}));
  console.log(`${parsed.rows.length} rows (${real.rows.filter(row => row.status !== 'ok').length} not scored)\noutput: ${args.outDir}`);
  return 0;
}

if (import.meta.main) {
  try { process.exit(main()); } catch (error) { console.error(error instanceof Error ? error.message : error); process.exit(1); }
}
