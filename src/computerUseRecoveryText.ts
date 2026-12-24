/**
 * What an AI tells the person when computer use waits on them (2026-11-07). The status said «request-access를 한 번 보내세요 …
 * 바로 허용됩니다» while an unreviewed result made request-access refuse, the refusal did not say where the review is, and
 * nothing said a remote desktop viewer is never a target — so the person was asked to clear a review that could not
 * have helped (the AI meant to drive Jump Desktop). One place for the words, so the status and the refusal agree.
 */
export const COMPUTER_USE_RECOVERY_REVIEW_PLACE='AgentsToZ 도구 및 설정 → 화면 공유·원격 접속 → 컴퓨터 유즈 → 「결과를 확인할 범위 작업」';

/**
 * 2026-11-18, the person's decision: 「애초에 컴퓨터유즈 동의를 받았으니 컴퓨터유즈가 작동을 했어야」. An unknown result no
 * longer waits for this review: the grant was the person's consent, and a fresh observe settles it (the AI looks at the
 * result instead). The review place stays for a person who wants to look, and for legacy v1 rows.
 */
export const COMPUTER_USE_RECOVERY_REFUSAL='결과를 모르는 이전 작업이 있어 이 입력은 보내지 않았습니다(아무것도 보내지 않았습니다). observe로 지금 화면을 다시 본 뒤 이어가세요. 그 작업이 이미 됐으면 반복하지 마세요.';

/** Mirrors COMPUTER_USE_REMOTE_DESKTOP_CLIENTS / ScopedProtectedTargets.remoteDesktopClients (RC-4). */
export const COMPUTER_USE_REMOTE_DESKTOP_NOTE='Jump Desktop과 AgentsToZ Viewer는 컴퓨터 유즈 허용 범위에서 쓸 수 있습니다. 화면 공유·TeamViewer·AnyDesk·Parsec·Microsoft Remote Desktop·RustDesk는 보호 대상입니다.';

const shownApp=(bundleId:string)=>bundleId.replace(/[^A-Za-z0-9.-]/g,'').slice(0,200);
/** An input refused at the ledger: an earlier unknown in this app (or anywhere, for unaimed input) that no observe has settled. */
export function computerUseRecoveryActionRefusal(bundleId?:string){
  return bundleId?`이 앱(${shownApp(bundleId)})에 결과를 모르는 이전 작업이 있어 보내지 않았습니다(아무것도 보내지 않았습니다). observe로 그 앱을 다시 보고 그 작업이 이미 됐는지 확인한 뒤 이어가세요.`:COMPUTER_USE_RECOVERY_REFUSAL;
}
/**
 * With an unknown receipt (the grant has stopped). The AI goes on itself: ask again (immediate under the standing
 * allowance), observe, and judge from the screen. Never the same request ID; a redo only when the screen shows it did not happen.
 */
export const COMPUTER_USE_UNKNOWN_RECEIPT_GUIDANCE='이 입력의 결과를 모릅니다. 같은 requestId로 다시 보내지 마세요. 이 허용은 멈췄으니 request-access를 다시 보내고(상시 허용이면 바로 허용됩니다) observe로 결과를 먼저 확인하세요. 이미 됐으면 반복하지 말고, 새 관찰에서 되지 않은 것이 분명할 때만 새 requestId로 한 번 다시 하세요. 화면으로 알 수 없으면 사람에게 물어보세요.';
/** A person touched the Mac during the input: wait for them before asking again. */
export const COMPUTER_USE_TAKEOVER_RECEIPT_GUIDANCE='입력 중에 사람이 이 Mac을 쓴 것이 감지돼 허용을 멈췄습니다. 같은 requestId로 다시 보내지 마세요. 약 30초 뒤 status로 확인하고, request-access와 observe로 결과를 먼저 확인한 뒤 이어가세요.';
/** Status while scoped unknowns wait for the next observe: where they were, and that the AI looks before doing them again. */
export function computerUseUnknownPendingGuidance(rows:readonly {scopeKind:string;bundleId:string|null;operation:string}[]){
  const where=[...new Set(rows.map(r=>r.scopeKind==='desktop'?'전체 Mac':shownApp(r.bundleId??'')).filter(Boolean))].slice(0,8).join(', ');
  return `결과를 모르는 이전 작업이 있습니다(${where}). 다음 observe가 이 기록을 정리하니, observe로 결과를 먼저 확인하고 이미 된 작업은 반복하지 마세요.`;
}
