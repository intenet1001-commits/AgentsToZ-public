/** Shared by the local API (`diagnosticLogs.server.ts`) and the 「개발자에게 로그 보내기」 dialog. */

export interface DiagnosticSection { name: string; chars: number; truncated: boolean }

export type DiagnosticDelivery =
  | { status: 'sent'; id: string; remaining?: number; dailyLimit?: number; duplicate?: boolean }
  | { status: 'rate_limited'; dailyLimit: number }
  | { status: 'disabled' }
  | { status: 'blocked'; scope: 'voc' | 'app' }
  | { status: 'unconfigured' }
  | { status: 'expired' }
  /** The receiver answered with an error: nothing was stored. */
  | { status: 'failed'; error: string }
  /** No answer: it may or may not have been stored. Sending the same prepared id again stores it at most once. */
  | { status: 'unknown'; error: string };
