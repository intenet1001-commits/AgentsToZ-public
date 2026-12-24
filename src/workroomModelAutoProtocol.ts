/** Browser-safe half of src/workroomModelAutoSetting.ts: the request path and the mode. */
export const MODEL_AUTO_PATH = '/api/agent-runtime/model-auto';
export type ModelAutoMode = 'on' | 'off';
export const MODEL_AUTO_CHANGED = 'agentstoz:model-auto-changed';

export function normalizeModelAutoView(value: unknown): ModelAutoMode | null {
  const mode = value && typeof value === 'object' ? (value as {mode?: unknown}).mode : undefined;
  return mode === 'on' || mode === 'off' ? mode : null;
}
