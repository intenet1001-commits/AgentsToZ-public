export const EFFORT_APPS = [
  {bundleId:'com.openai.codex',label:'Codex'},
  {bundleId:'com.anthropic.claudefordesktop',label:'Claude'},
  {bundleId:'com.nousresearch.hermes',label:'Hermes'},
  {bundleId:'com.google.antigravity',label:'Antigravity'},
  {bundleId:'com.stablyai.orca',label:'Orca'},
  {bundleId:'sh.paseo.desktop',label:'Paseo'},
] as const;
export const EFFORT_PHASES=['planning','implementation','verification','handoff'] as const;

export const DESKTOP_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export type DesktopEffortLevel = typeof DESKTOP_EFFORT_LEVELS[number];
export type DesktopPickerSelection = {model: string; modelId: string; effort: DesktopEffortLevel; provider?: string};
export const DESKTOP_SELECTION_ACTIONS = [
  'open-picker', 'navigate-picker', 'select-model', 'select-effort', 'select-pair', 'dismiss-picker',
] as const;
export type DesktopSelectionAction = typeof DESKTOP_SELECTION_ACTIONS[number];
export const DESKTOP_SELECTION_HOLDS = ['unsupported-picker', 'option-unavailable', 'scope-unconfirmed'] as const;
