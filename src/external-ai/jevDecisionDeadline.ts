// A slow transport may take longer to unwind after abort. Its reservation and accounting stay with it.
export function decisionBeforeDeadline<T>(result: Promise<T | null>, deadline: AbortSignal): Promise<T | null> {
  if (deadline.aborted) return Promise.resolve(null);
  let abort!: () => void;
  const expired = new Promise<null>(resolve => {
    abort = () => resolve(null);
    deadline.addEventListener('abort', abort, {once:true});
  });
  return Promise.race([result, expired]).finally(() => deadline.removeEventListener('abort', abort));
}
