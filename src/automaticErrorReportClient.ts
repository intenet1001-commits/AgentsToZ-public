import { AUTOMATIC_ERROR_REPORT_PATH, automaticErrorClass, type AutomaticErrorArea, type AutomaticErrorEvent } from './automaticErrorReport';
import { terminalLocalRequest } from './aiTerminalClient';
import { BUILD_INFO } from './buildInfo';
import { isTauri } from './lib/env';

let nextAttemptAt = 0;

export function reportAutomaticError(source: AutomaticErrorEvent['source'], error: unknown, line = 0, column = 0, area?: AutomaticErrorArea) {
  if (!isTauri() || BUILD_INFO.mode !== 'production') return;
  const now = Date.now();
  if (now < nextAttemptAt) return;
  nextAttemptAt = now + 5_000;
  void terminalLocalRequest(AUTOMATIC_ERROR_REPORT_PATH, {operation: 'report', event: {
    source, errorClass: automaticErrorClass(error), build: BUILD_INFO.buildNumber, line, column, ...(area ? {area} : {}),
  }}).catch(() => undefined);
}
