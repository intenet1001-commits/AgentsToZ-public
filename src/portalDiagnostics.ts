import { commonMemoryUuid } from './commonMemoryCrypto';
import { DEFAULT_REMOTE_CONTROLLER_ORIGIN } from './defaultRemoteControllerOrigin';
import { buildDiagnosticBundle, vocLogEndpoint, type DiagnosticBundle, type DiagnosticSource } from './diagnosticLogBundle';

/**
 * The phone side of 「개발자에게 로그 보내기」 (2026-11-22). The portal keeps its own recent errors in memory, the iOS
 * app adds its own log lines through `agentstozDiagnosticLogs` (`mobile/ios/App/LANWorkroomView.swift`), and the bundle
 * is redacted and sent by the same code as the Mac (`diagnosticLogBundle.ts`) — straight to the developer's receiver,
 * not through the paired Mac, so a phone that cannot reach its Mac can still report.
 */

declare const __AGENTSTOZ_VOC_ENDPOINT__: string | undefined;
declare const __AGENTSTOZ_VOC_FALLBACK_DISABLED__: boolean | undefined;

type NativeVocWindow = {
  location: Pick<Location, 'origin'>;
  agentstozNativeDiagnosticLogs?: boolean;
  agentstozNativeDeveloperVocEndpoint?: unknown;
};

export function resolvePortalVocLogEndpoint(builtIn: string | undefined, fallbackDisabled: boolean, target?: NativeVocWindow): string | null {
  const configured = vocLogEndpoint(builtIn);
  if (configured || fallbackDisabled) return configured;
  if (target?.location.origin !== DEFAULT_REMOTE_CONTROLLER_ORIGIN || target.agentstozNativeDiagnosticLogs !== true) return null;
  return typeof target.agentstozNativeDeveloperVocEndpoint === 'string'
    ? vocLogEndpoint(target.agentstozNativeDeveloperVocEndpoint) : null;
}

/** The build's receiver wins. The official iOS web workspace can use its signed bundle's public receiver. */
export function portalVocLogEndpoint(): string | null {
  return resolvePortalVocLogEndpoint(
    typeof __AGENTSTOZ_VOC_ENDPOINT__ === 'string' ? __AGENTSTOZ_VOC_ENDPOINT__ : undefined,
    typeof __AGENTSTOZ_VOC_FALLBACK_DISABLED__ !== 'undefined' && __AGENTSTOZ_VOC_FALLBACK_DISABLED__ === true,
    typeof window === 'undefined' ? undefined : window as NativeVocWindow,
  );
}

const MAX_LINES = 200;
const MAX_LINE_CHARS = 600;
const lines: string[] = [];
let installed = false;

const stamp = () => new Date().toISOString().slice(11, 23);

const describe = (value: unknown): string => {
  if (value instanceof Error) return `${value.name}: ${value.message}${value.stack ? `\n${value.stack.split('\n').slice(1, 6).join('\n')}` : ''}`;
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value); } catch { return String(value); }
};

export function recordPortalDiagnostic(kind: string, ...values: unknown[]): void {
  const text = values.map(describe).join(' ').replace(/\s+\n/g, '\n').slice(0, MAX_LINE_CHARS);
  lines.push(`${stamp()} ${kind} ${text}`);
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
}

export function portalDiagnosticText(): string | null {
  return lines.length ? lines.join('\n') : null;
}

export function resetPortalDiagnosticsForTests(): void { lines.length = 0; installed = false; }

/** Uncaught errors, rejected promises and console errors/warnings, kept in memory only. Safe to call twice. */
export function installPortalDiagnosticCapture(win: Window & typeof globalThis = window): void {
  if (installed) return;
  installed = true;
  win.addEventListener('error', event => recordPortalDiagnostic('error', event.error ?? event.message));
  win.addEventListener('unhandledrejection', event => recordPortalDiagnostic('rejection', event.reason));
  for (const level of ['error', 'warn'] as const) {
    const original = win.console[level].bind(win.console);
    win.console[level] = (...args: unknown[]) => {
      try { recordPortalDiagnostic(level, ...args); } catch { /* never break logging */ }
      original(...args);
    };
  }
}

interface NativeDiagnostics { appVersion: string; osVersion: string; log: string }

type DiagnosticsWindow = Window & {
  agentstozNativeDiagnosticLogs?: boolean;
  webkit?: { messageHandlers?: { agentstozDiagnosticLogs?: { postMessage(body: unknown): Promise<unknown> } } };
};

/** The iOS app's own recent log lines; null in a browser or an app version without the bridge. */
export async function nativeDiagnostics(win: DiagnosticsWindow = window as DiagnosticsWindow): Promise<NativeDiagnostics | null> {
  const bridge = win.agentstozNativeDiagnosticLogs === true ? win.webkit?.messageHandlers?.agentstozDiagnosticLogs : undefined;
  if (!bridge) return null;
  const reply = await bridge.postMessage({ type: 'collect' }) as Partial<NativeDiagnostics> | null;
  if (!reply || typeof reply.log !== 'string') return null;
  return {
    appVersion: typeof reply.appVersion === 'string' ? reply.appVersion : '',
    osVersion: typeof reply.osVersion === 'string' ? reply.osVersion : '',
    log: reply.log,
  };
}

const INSTALLATION_KEY = 'agentstoz.diagnosticInstallationId';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** A random id for this browser storage; the receiver keeps only its hash, for the daily limit. */
export function portalInstallationId(storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeLocalStorage()): string {
  try {
    const existing = storage?.getItem(INSTALLATION_KEY);
    if (existing && UUID.test(existing)) return existing;
  } catch { /* storage refused */ }
  const fresh = commonMemoryUuid();
  try { storage?.setItem(INSTALLATION_KEY, fresh); } catch { /* a fresh id per visit still works */ }
  return fresh;
}

function safeLocalStorage(): Storage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

export async function preparePortalDiagnosticBundle(input: {
  portalVersion: string;
  context: string;
  win?: DiagnosticsWindow;
}): Promise<DiagnosticBundle> {
  const native = await nativeDiagnostics(input.win).catch(error => ({ appVersion: '', osVersion: '', log: `(앱 로그를 읽지 못함: ${describe(error)})` }));
  const nav = (input.win ?? window).navigator;
  const sources: DiagnosticSource[] = [
    {
      name: '기기·버전', maxChars: 4_000,
      read: () => [
        native ? `앱: ${native.appVersion || '?'}` : null,
        `포털: ${input.portalVersion}`,
        native ? `OS: ${native.osVersion || '?'}` : null,
        `브라우저: ${nav.userAgent}`,
        input.context ? `화면: ${input.context}` : null,
      ].filter(Boolean).join('\n'),
    },
    { name: '화면 오류(이번 실행)', maxChars: 60_000, read: () => portalDiagnosticText() ?? '(기록된 오류 없음)' },
  ];
  if (native) sources.push({ name: '앱 로그(최근 30분)', maxChars: 200_000, read: () => native.log });
  return buildDiagnosticBundle({
    platform: native ? 'ios' : 'web',
    appVersion: native?.appVersion ? `${native.appVersion} · ${input.portalVersion}` : input.portalVersion,
    osVersion: native?.osVersion || 'web',
    sources,
    maxChars: 260_000,
  });
}
