/**
 * Hermes' dashboard backend publishes this compact receipt through
 * HERMES_DESKTOP_READY_FILE. It is a backend port announcement, not proof that
 * the renderer selected a particular conversation.
 */
export function hermesDashboardReadyPort(receipt: unknown): number | null {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return null;
  const port = Number((receipt as Record<string, unknown>).port);
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null;
}

export type HermesDesktopLaunchVerdict = 'verified' | 'running-unconfirmed' | 'failed';

/**
 * Wait for a project-scoped Hermes Desktop to come up.
 *
 * 'verified': Hermes wrote the {port} receipt and that backend answers.
 * 'running-unconfirmed': the Desktop process that owns this project's
 * user-data directory stayed alive, but no receipt came. Hermes Desktop builds
 * that attach to the already-running Hermes gateway ("Hermes gateway is ready")
 * never spawn a `hermes serve` of their own, so nothing writes the receipt —
 * the app opened the right project and the old check still called it a failure
 * (live test 2026-12-01). That is reported as launchVerified:false, not as an
 * error, and never as verified.
 * 'failed': neither the launcher nor a project receiver is alive.
 */
export async function waitForHermesDesktopLaunch(input: {
  receiptPort(): number | null;
  receiverPid(): number | null;
  childAlive(): boolean;
  pidAlive(pid: number): boolean;
  backendAnswers(port: number): Promise<boolean>;
  now(): number;
  sleep(ms: number): Promise<void>;
  timeoutMs?: number;
  /** How long the receiver must stay alive, without a receipt, before 'running-unconfirmed'. */
  settleMs?: number;
}): Promise<HermesDesktopLaunchVerdict> {
  const timeoutMs = input.timeoutMs ?? 30_000;
  const settleMs = Math.min(input.settleMs ?? 20_000, timeoutMs);
  const start = input.now();
  let receiverSince: number | null = null;
  let lastReceiver: number | null = null;
  for (;;) {
    const now = input.now();
    const receiver = input.receiverPid();
    const receiverAlive = receiver !== null && input.pidAlive(receiver);
    if (!receiverAlive || receiver !== lastReceiver) receiverSince = receiverAlive ? now : null;
    lastReceiver = receiverAlive ? receiver : null;
    if (!receiverAlive && !input.childAlive()) return 'failed';
    const port = input.receiptPort();
    if (port !== null && receiverAlive) {
      try { if (await input.backendAnswers(port)) return 'verified'; } catch { /* keep waiting */ }
    }
    if (receiverSince !== null && now - receiverSince >= settleMs) return 'running-unconfirmed';
    if (now - start >= timeoutMs) return receiverAlive ? 'running-unconfirmed' : 'failed';
    await input.sleep(250);
  }
}
