import { automaticErrorClass, VOICE_FAILURE_AREAS, type AutomaticErrorEvent, type LiveActivityStage } from './automaticErrorReport';
import { AutomaticErrorReports } from './automaticErrorReports';
import { BUILD_INFO } from './buildInfo';
import { sendDiagnosticBundle } from './diagnosticLogBundle';
import { portalInstallationId, portalVocLogEndpoint } from './portalDiagnostics';

export const PORTAL_AUTOMATIC_REPORT_KEY = 'agentstoz.automaticErrorReport';
export const PORTAL_LIVE_ACTIVITY_KEY = 'agentstoz.automaticLiveActivity';

let reports: AutomaticErrorReports | undefined;
let activityReports: AutomaticErrorReports | undefined;
let installed = false;

function reserveVoiceReport(reserve: () => void, key=PORTAL_AUTOMATIC_REPORT_KEY) {
  if (navigator.locks?.request) {
    void navigator.locks.request(key, reserve).catch(() => undefined);
  } else {
    reserve();
  }
}

function createPortalReports(key:string, liveActivity?:true): AutomaticErrorReports {
  const nativeIos = (window as Window & {agentstozNativeDiagnosticLogs?: boolean}).agentstozNativeDiagnosticLogs === true;
  const bundledIos = nativeIos && window.location.protocol === 'agentstoz-app:' && window.location.hostname === 'portal';
  return new AutomaticErrorReports({
    read: () => window.localStorage.getItem(key),
    write: content => window.localStorage.setItem(key, content),
    liveActivity,
    shared: true,
    reserveDeferred: reserve=>reserveVoiceReport(reserve,key),
    platform: nativeIos ? 'ios' : 'web',
    configured: () => portalVocLogEndpoint() !== null && (window.isSecureContext || bundledIos) && typeof globalThis.crypto?.getRandomValues === 'function',
    send: (bundle, signal) => sendDiagnosticBundle({
      bundle, signal, note: '', endpoint: portalVocLogEndpoint(), installationId: portalInstallationId(),
    }),
  });
}
const portalReports=()=>reports??=createPortalReports(PORTAL_AUTOMATIC_REPORT_KEY);
const portalActivityReports=()=>activityReports??=createPortalReports(PORTAL_LIVE_ACTIVITY_KEY,true);

export function portalLiveActivityStatus() {
  return portalActivityReports().status();
}

export async function setPortalLiveActivityConsent(enabled:boolean) {
  const change=()=>portalActivityReports().setConsent(enabled);
  return navigator.locks?.request?navigator.locks.request(PORTAL_LIVE_ACTIVITY_KEY,change):change();
}

export function reportPortalLiveActivity(stage:LiveActivityStage) {
  reserveVoiceReport(()=>{
    try{portalActivityReports().report({source:'live-activity',stage,build:BUILD_INFO.buildNumber});}
    catch{/* Diagnostics do not alter Live state. */}
  },PORTAL_LIVE_ACTIVITY_KEY);
}

export function portalAutomaticReportStatus() {
  return portalReports().status();
}

export async function setPortalAutomaticReportConsent(enabled: boolean) {
  const consent = () => portalReports().setConsent(enabled);
  return navigator.locks?.request ? navigator.locks.request(PORTAL_AUTOMATIC_REPORT_KEY, consent) : consent();
}

export function reportPortalAutomaticError(
  source: AutomaticErrorEvent['source'], error: unknown, location: Pick<AutomaticErrorEvent, 'line' | 'column' | 'area'>,
) {
  const reporter = portalReports();
  if (!reporter.status().enabled) return;
  const event = {source, errorClass: automaticErrorClass(error), build: BUILD_INFO.buildNumber, ...location};
  const reserve = () => {
    try { reporter.report(event); } catch { /* Storage refusal must leave the original error alone. */ }
  };
  if (source === 'operation-failed' && VOICE_FAILURE_AREAS.some(area => area === location.area)) {
    reserveVoiceReport(reserve);
  } else if (navigator.locks?.request) {
    void navigator.locks.request(PORTAL_AUTOMATIC_REPORT_KEY, {ifAvailable: true}, lock => {
      if (lock) reserve();
    }).catch(() => undefined);
  } else {
    reserve();
  }
}

export function installPortalAutomaticErrorCapture() {
  if (installed) return;
  installed = true;
  window.addEventListener('error', event => {
    if (event instanceof ErrorEvent) reportPortalAutomaticError('window-error', event.error, {line: event.lineno, column: event.colno});
  });
  window.addEventListener('unhandledrejection', event => {
    reportPortalAutomaticError('unhandled-rejection', event.reason, {line: 0, column: 0});
  });
  window.addEventListener('storage', event => {
    if (event.key === null || event.key === PORTAL_AUTOMATIC_REPORT_KEY) reports?.observeSharedStorageChange(event.newValue);
    if (event.key === null || event.key === PORTAL_LIVE_ACTIVITY_KEY) activityReports?.observeSharedStorageChange(event.newValue);
  });
}
