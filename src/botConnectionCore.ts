import {join} from 'node:path';
import {ControlProfileError} from './controlProfileContract';

/**
 * What every bot line in 「AI 연결 (MCP)」 does the same way (Grok Bot: src/grokBotConnection.ts, Hermes 봇:
 * src/hermesBotConnection.ts). The app never types into the other app: it copies one message and brings that app
 * forward, and the person pastes it. Copying or opening an app proves nothing about the connection — only a call
 * receipt does (src/agentstozCallReceipts.ts). Design: docs/plans/hermes-bot-connect-2026-12-21/PLAN.md §3.
 */

/**
 * pbcopy reads its input in the locale's encoding. An app opened from the Dock or Finder has no LANG/LC_* at all, so
 * pbcopy falls back to Mac Roman and every Korean character of the setup message reaches the bot as mojibake (seen
 * 2026-11-07). LC_ALL wins over any LANG or LC_CTYPE the process does carry, so the copy is UTF-8 however it started.
 */
export const CLIPBOARD_COPY_ARGV = ['/usr/bin/env', 'LC_ALL=en_US.UTF-8', '/usr/bin/pbcopy'] as const;

export type BotCommandRunner = (argv: string[], cwd: string, timeoutMs: number, stdin?: string) => Promise<{stdout: string; exitCode: number}>;
export type BotLaunchOutcome = {kind: 'exited'; exitCode: number | null} | {kind: 'timeout'} | {kind: 'spawn-error'};
export type BotCopyResult = {copied: true; launchVerified: boolean; message: string; warning?: string};

/** `/Applications/<name>` or `~/Applications/<name>` whose Info.plist names `bundleId`; another app under the same name is not it. */
export async function findMacApp(deps: {home: string; exists(path: string): boolean; run: BotCommandRunner}, appName: string, bundleId: string): Promise<string | null> {
  for (const dir of ['/Applications', join(deps.home, 'Applications')]) {
    const app = join(dir, appName), plist = join(app, 'Contents', 'Info.plist');
    if (!deps.exists(plist)) continue;
    try {
      const result = await deps.run(['/usr/bin/plutil', '-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist], '/', 5000);
      if (result.exitCode === 0 && result.stdout.trim() === bundleId) return app;
    } catch { /* not this one */ }
  }
  return null;
}

/**
 * Copies `message`, then `open -b <bundle id>`. A failed copy opens nothing (the person would paste something else).
 * `label`/`object` are the app's name as written in Korean sentences («Grok Bot» / «Grok Bot을»).
 */
export async function copyAndBringForward(deps: {run: BotCommandRunner; launch(argv: string[]): Promise<BotLaunchOutcome>}, input: {
  message: string; bundleId: string; label: string; object: string; next: string; copyFailedCode: string;
}): Promise<BotCopyResult> {
  let copied = false;
  try { copied = (await deps.run([...CLIPBOARD_COPY_ARGV], '/', 5000, input.message)).exitCode === 0; } catch { copied = false; }
  if (!copied) throw new ControlProfileError(input.copyFailedCode, `${input.label}에 붙여 넣을 글을 복사하지 못했습니다. ${input.object} 열지 않았습니다.`);
  const outcome = await deps.launch(['/usr/bin/open', '-b', input.bundleId]).catch((): BotLaunchOutcome => ({kind: 'spawn-error'}));
  if (outcome.kind === 'exited' && outcome.exitCode === 0) {
    return {copied: true, launchVerified: true, message: `연결 글을 복사하고 ${input.object} 열었습니다. ${input.next}`};
  }
  if (outcome.kind === 'timeout') {
    return {copied: true, launchVerified: false, message: `연결 글을 복사했습니다. ${input.next}`,
      warning: `${input.label} 실행 요청을 보냈지만 제때 확인하지 못했습니다. 앱이 열렸는지 확인하세요.`};
  }
  return {copied: true, launchVerified: false, message: `연결 글을 복사했습니다. ${input.next}`,
    warning: `${input.object} 열지 못했습니다. 직접 연 뒤 붙여 넣으세요.`};
}
