import {confirm as nativeConfirm} from '@tauri-apps/plugin-dialog';
import {readAppLanguage, type Lang} from './i18n';

let pending = false;

/** Button words for a confirmation. `ok` should be the verb of the action (「다시 시작」, 「지우기」), not 「확인」. */
export interface ConfirmActionOptions {
  ok?: string;
  cancel?: string;
  /** A destructive or authority-widening action: the native dialog shows its caution icon. */
  danger?: boolean;
}

/** Defaults in the app language, used when a caller gives no verb (Q2, 2026-12-12: the dialog said 「Cancel / OK」). */
export const CONFIRM_ACTION_DEFAULT_LABELS: Record<Lang, {ok: string; cancel: string}> = {
  ko: {ok: '확인', cancel: '취소'},
  en: {ok: 'OK', cancel: 'Cancel'},
  ja: {ok: 'OK', cancel: 'キャンセル'},
  'zh-CN': {ok: '确定', cancel: '取消'},
  es: {ok: 'Aceptar', cancel: 'Cancelar'},
  fr: {ok: 'OK', cancel: 'Annuler'},
  de: {ok: 'OK', cancel: 'Abbrechen'},
};

/** The command never ran (ACL denial in a window without `dialog:allow-confirm`, or no dialog plugin), so no dialog was shown. */
function nativeConfirmUnavailable(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /^(?:dialog\.confirm not allowed(?:\.| on (?:window|origin) )|command not allowed on any window\/webview\/URL context$|plugin dialog not found$)/i.test(text);
}

/** Browser confirm is synchronous; Tauri's dialog plugin returns a promise at runtime.
 * Only an explicit affirmative reply authorizes an action. Concurrent requests are declined,
 * so a second click cannot queue another native prompt while the first one is unanswered.
 *
 * In the app the dialog plugin's own command is called so its buttons carry words (`okLabel`/`cancelLabel`);
 * the plain `window.confirm` the plugin installs can only say 「OK / Cancel」. A window whose capability lacks the
 * confirm permission (bots, rooms, threads, browser, voice) falls back to `window.confirm` exactly as before.
 */
export async function confirmAction(message: string, options: ConfirmActionOptions = {}): Promise<boolean> {
  if (pending || typeof window === 'undefined') return false;
  pending = true;
  try {
    if ('__TAURI_INTERNALS__' in window) {
      const labels = CONFIRM_ACTION_DEFAULT_LABELS[readAppLanguage()] ?? CONFIRM_ACTION_DEFAULT_LABELS.ko;
      try {
        return (await nativeConfirm(message, {
          okLabel: options.ok?.trim() || labels.ok,
          cancelLabel: options.cancel?.trim() || labels.cancel,
          ...(options.danger ? {kind: 'warning' as const} : {}),
        })) === true;
      } catch (error) {
        if (!nativeConfirmUnavailable(error)) return false;
      }
    }
    return (await window.confirm(message)) === true;
  } catch {
    return false;
  } finally {
    pending = false;
  }
}
