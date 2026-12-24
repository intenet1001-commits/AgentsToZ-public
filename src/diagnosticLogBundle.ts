import { commonMemoryDigest, commonMemoryUuid } from './commonMemoryCrypto';
import { redactDiagnosticText } from './diagnosticLogRedaction';
import type { DiagnosticDelivery, DiagnosticSection } from './diagnosticLogsContract';

export type { DiagnosticDelivery, DiagnosticSection } from './diagnosticLogsContract';

/**
 * 「개발자에게 로그 보내기」의 기기 공통 부분 (2026-11-22): 가린 묶음을 만들고 `submit-voc-log`로 보낸다.
 * Mac의 로컬 API(`diagnosticLogs.server.ts`)와 휴대폰 포털(`RemoteDeveloperLog.tsx`)이 같은 코드를 쓴다 —
 * Node 모듈을 가져오지 않는다.
 */

export const DIAGNOSTIC_LOG_MAX_CHARS = 400_000;
export const DIAGNOSTIC_NOTE_MAX_CHARS = 2_000;

export type DiagnosticPlatform = 'mac' | 'windows' | 'ios' | 'web';


export interface DiagnosticBundle {
  id: string;
  createdAt: string;
  platform: DiagnosticPlatform;
  appVersion: string;
  osVersion: string;
  sections: DiagnosticSection[];
  content: string;
  sha256: string;
}

export interface DiagnosticSource {
  name: string;
  /** Raw text, newest last. Returning null leaves the section out. */
  read: () => Promise<string | null> | string | null;
  /** The newest characters kept from this source. */
  maxChars: number;
}

/** The newest `maxChars` of `text`, starting at a line boundary when one is near. */
export function newestChars(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  let cut = text.slice(text.length - maxChars);
  const newline = cut.indexOf('\n');
  if (newline >= 0 && newline < 2_000) cut = cut.slice(newline + 1);
  return { text: cut, truncated: true };
}

export async function buildDiagnosticBundle(input: {
  platform: DiagnosticPlatform;
  appVersion: string;
  osVersion: string;
  sources: DiagnosticSource[];
  home?: string | null;
  id?: string;
  now?: Date;
  maxChars?: number;
}): Promise<DiagnosticBundle> {
  const limit = input.maxChars ?? DIAGNOSTIC_LOG_MAX_CHARS;
  const sections: DiagnosticSection[] = [];
  const parts: string[] = [];
  let used = 0;
  for (const source of input.sources) {
    let raw: string | null;
    try { raw = await source.read(); } catch (error) {
      raw = `(읽지 못함: ${error instanceof Error ? error.message : String(error)})`;
    }
    if (raw === null) continue;
    const redacted = redactDiagnosticText(raw, input.home ?? null);
    const room = Math.max(0, Math.min(source.maxChars, limit - used));
    if (room < 200) break;
    const kept = newestChars(redacted, room);
    const header = `===== ${source.name}${kept.truncated ? ' (최근 부분만)' : ''} =====\n`;
    parts.push(header + kept.text.replace(/\s+$/, '') + '\n');
    used += header.length + kept.text.length + 1;
    sections.push({ name: source.name, chars: kept.text.length, truncated: kept.truncated });
  }
  const content = parts.join('\n') || '(보낼 로그가 없습니다)\n';
  return {
    id: input.id ?? commonMemoryUuid(),
    createdAt: (input.now ?? new Date()).toISOString(),
    platform: input.platform,
    appVersion: redactDiagnosticText(input.appVersion.slice(0, 100), input.home ?? null),
    osVersion: input.osVersion.slice(0, 100),
    sections,
    content,
    sha256: await commonMemoryDigest(content),
  };
}

// ---- the receiver ----

/** `submit-voc-log` next to a configured `https://<ref>.supabase.co/functions/v1/submit-voc`; null otherwise. */
export function vocLogEndpoint(vocEndpoint: string | null | undefined): string | null {
  const match = /^https:\/\/([a-z0-9-]+)\.supabase\.co\/functions\/v1\/submit-voc\/?$/i.exec((vocEndpoint ?? '').trim());
  return match ? `https://${match[1]!.toLowerCase()}.supabase.co/functions/v1/submit-voc-log` : null;
}

export async function sendDiagnosticBundle(input: {
  bundle: DiagnosticBundle;
  note: string;
  endpoint: string | null;
  installationId: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<DiagnosticDelivery> {
  if (!input.endpoint) return { status: 'unconfigured' };
  const { bundle } = input;
  const note = redactDiagnosticText(input.note.trim().slice(0, DIAGNOSTIC_NOTE_MAX_CHARS));
  let response: Response;
  try {
    response = await (input.fetchImpl ?? fetch)(input.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Client-Info': 'AgentsToZ_byCS' },
      body: JSON.stringify({
        installationId: input.installationId,
        record: {
          id: bundle.id, platform: bundle.platform, appVersion: bundle.appVersion, osVersion: bundle.osVersion,
          note, sections: bundle.sections, content: bundle.content, sha256: bundle.sha256,
        },
      }),
      signal: input.signal
        ? AbortSignal.any([input.signal, AbortSignal.timeout(input.timeoutMs ?? 30_000)])
        : AbortSignal.timeout(input.timeoutMs ?? 30_000),
    });
  } catch (error) {
    return { status: 'unknown', error: shortError(error) };
  }
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  const dailyLimit = Math.max(1, Math.min(100, Number(body.dailyLimit) || 10));
  if (response.status === 429 || body.reason === 'rate_limited') return { status: 'rate_limited', dailyLimit };
  if (body.reason === 'disabled') return { status: 'disabled' };
  if (body.reason === 'voc_blocked' || body.reason === 'app_blocked') {
    return { status: 'blocked', scope: body.reason === 'app_blocked' ? 'app' : 'voc' };
  }
  if (response.ok && body.accepted === true) {
    return {
      status: 'sent', id: bundle.id, duplicate: body.duplicate === true || undefined,
      ...(Number.isFinite(Number(body.remaining)) ? { remaining: Number(body.remaining), dailyLimit } : {}),
    };
  }
  // A gateway error may come after the receiver stored the row; only the receiver's own refusals are certain.
  if (response.status >= 500 && typeof body.error !== 'string') return { status: 'unknown', error: `HTTP ${response.status}` };
  return { status: 'failed', error: typeof body.error === 'string' ? body.error.slice(0, 80) : `HTTP ${response.status}` };
}

const shortError = (value: unknown): string =>
  (value instanceof Error ? value.message : String(value)).replace(/\s+/g, ' ').trim().slice(0, 200) || 'unknown error';

/** What the person is told after 「보내기」. `keptOnDevice` is true where a local copy was saved (the Mac). */
export function developerLogDeliveryText(delivery: DiagnosticDelivery, keptOnDevice = true): { text: string; tone: 'ok' | 'warn' | 'error' } {
  switch (delivery.status) {
    case 'sent': return {
      tone: 'ok',
      text: delivery.duplicate ? '이미 받은 로그입니다. 개발자에게 한 번만 전달됐습니다.'
        : `개발자에게 보냈습니다.${delivery.remaining !== undefined ? ` 오늘 ${delivery.remaining}번 더 보낼 수 있습니다.` : ''}`,
    };
    case 'unknown': return { tone: 'warn', text: `응답을 받지 못했습니다(${delivery.error}). 전달됐을 수도 있습니다. 「다시 보내기」는 같은 로그를 보내며 두 번 저장되지 않습니다.` };
    case 'rate_limited': return { tone: 'error', text: `오늘 보낼 수 있는 횟수(${delivery.dailyLimit}번)를 다 썼습니다. 내일 다시 보내세요.` };
    case 'disabled': return { tone: 'error', text: '개발자가 지금은 로그를 받지 않습니다.' };
    case 'blocked': return { tone: 'error', text: '이 기기에서는 보낼 수 없습니다.' };
    case 'unconfigured': return { tone: 'error', text: `이 빌드에는 개발자 수신함이 설정되어 있지 않습니다.${keptOnDevice ? ' 로그는 이 Mac에만 저장했습니다.' : ''}` };
    case 'expired': return { tone: 'error', text: '준비한 로그가 만료됐습니다. 「다시 모으기」를 누르세요.' };
    case 'failed': return { tone: 'error', text: `보내지 못했습니다(${delivery.error}). 저장되지 않았습니다.` };
  }
}
