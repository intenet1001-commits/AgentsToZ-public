// WebKit can suspend an IndexedDB request without delivering success, error or blocked.
// A button press may check both stores once. Join an outstanding read so a silent store
// cannot build up more transactions on every press.
export function createRemoteVaultReader<T>(load: () => Promise<T[]>, timeoutMs = 8_000) {
  type Result = {entries: T[]; complete: boolean};
  let pending: Promise<Result> | undefined;
  return (): Promise<Result> => {
    if (pending) return pending;
    const unavailable: Result = {entries: [], complete: false};
    pending = new Promise<Result>(resolve => {
      const timeout = setTimeout(() => resolve(unavailable), timeoutMs);
      Promise.resolve().then(load)
        .then(entries => resolve({entries, complete: true}), () => resolve(unavailable))
        .finally(() => { clearTimeout(timeout); pending = undefined; });
    });
    return pending;
  };
}
