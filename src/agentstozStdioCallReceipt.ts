import {recordAgentsToZCallReceipt} from './agentstozCallReceipts';

/**
 * The stdio server's call receipt: one per `tools/call` answer, under the connection's label (src/hermesBotClient.ts).
 * The one-shot `call --client` path records the same way (src/agentstozUseCallCommand.ts). Display only.
 */
const TOOL = /^[a-z][a-z0-9_]{0,100}$/;

export function stdioCallReceipt(request: {method?: unknown; params?: unknown}, response: Record<string, unknown> | null): {tool: string; ok: boolean} | null {
  if (request.method !== 'tools/call' || !request.params || typeof request.params !== 'object') return null;
  const tool = (request.params as {name?: unknown}).name;
  if (typeof tool !== 'string' || !TOOL.test(tool)) return null;
  if (!response || response.error) return {tool, ok: false};
  const result = response.result as {isError?: unknown} | undefined;
  return {tool, ok: !!result && typeof result === 'object' && result.isError !== true};
}

/** Never throws: a receipt that cannot be written changes nothing about the answer. */
export function recordStdioCallReceipt(appDataDir: () => string, client: string | null, request: {method?: unknown; params?: unknown},
  response: Record<string, unknown> | null, now: () => Date = () => new Date()): void {
  if (!client) return;
  const receipt = stdioCallReceipt(request, response);
  if (!receipt) return;
  try { recordAgentsToZCallReceipt(appDataDir(), client, {at: now().toISOString(), ...receipt}); } catch { /* display only */ }
}
