export const AUTOMATIC_ERROR_REPORT_PATH = '/api/agent-runtime/automatic-error-report';
export const AUTOMATIC_ERROR_CONSENT_VERSION = 1;
export const LIVE_ACTIVITY_CONSENT_VERSION = 1;
export const LIVE_ACTIVITY_STAGES = ['call-opened', 'instruction-accepted', 'instruction-running', 'result-completed'] as const;
export type LiveActivityStage = typeof LIVE_ACTIVITY_STAGES[number];
export type LiveActivityEvent = {source:'live-activity';stage:LiveActivityStage;build:number};

export function parseLiveActivityEvent(raw:unknown):LiveActivityEvent|null {
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  const event=raw as LiveActivityEvent;
  if(Object.keys(event).length!==3||!Object.keys(event).every(key=>['source','stage','build'].includes(key))
    ||event.source!=='live-activity'||!LIVE_ACTIVITY_STAGES.includes(event.stage)
    ||!Number.isSafeInteger(event.build)||event.build<0||event.build>10_000_000)return null;
  return {source:'live-activity',stage:event.stage,build:event.build};
}

const sources = ['react-render', 'window-error', 'unhandled-rejection', 'operation-failed', 'sidecar-error'] as const;
export const VOICE_FAILURE_AREAS = ['voice-connection', 'voice-delivery', 'voice-option', 'voice-result', 'voice-configuration'] as const;
export type VoiceFailureArea = typeof VOICE_FAILURE_AREAS[number];
const areas = ['agent-launch', 'worktree', 'navigation', 'relay-connection', 'remote-task', 'remote-operation', ...VOICE_FAILURE_AREAS] as const;
export type AutomaticErrorArea = typeof areas[number];

const classes = ['Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'URIError', 'EvalError', 'other'] as const;

export type AutomaticErrorEvent = {
  source: typeof sources[number];
  errorClass: typeof classes[number];
  build: number;
  line: number;
  column: number;
  area?: AutomaticErrorArea;
};

export function automaticErrorClass(error: unknown): AutomaticErrorEvent['errorClass'] {
  try {
    const name = error instanceof Error ? error.name : null;
    return classes.find(value => value === name) ?? 'other';
  } catch { return 'other'; }
}

export function parseAutomaticErrorEvent(raw: unknown): AutomaticErrorEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const event = raw as AutomaticErrorEvent;
  if (!Object.keys(event).every(key => ['source', 'errorClass', 'build', 'line', 'column', 'area'].includes(key)) ||
      !sources.includes(event.source) || !classes.includes(event.errorClass)) return null;
  if ('area' in event && (event.source !== 'operation-failed' || (!event.area || !areas.includes(event.area)))) return null;
  if (![event.build, event.line, event.column].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 10_000_000)) return null;
  return {source: event.source, errorClass: event.errorClass, build: event.build, line: event.line, column: event.column, ...(event.area ? {area: event.area} : {})};
}
