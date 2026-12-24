// The Windows Screen receiver's phone-alert relay (option_env! AGENTSTOZ_SCREEN_PUSH_URL in
// src-tauri/src/windows_screen_host.rs), decided the way build-macos.ts decides the Mac Screen's
// (parseScreenPushBuildOptions): --screen-push-url <URL>, else AGENTSTOZ_SCREEN_PUSH_URL. There is no default URL.
// A Windows build with --community-config is an installable receiver, so it needs the relay unless --no-screen-push
// says on purpose that its QR phones are left out. A build without the community stays closed and takes no relay.
import { screenPushEndpoint } from './screenPushEndpoint';

export const WINDOWS_COMMUNITY_BUILD_NEEDS_SCREEN_PUSH =
  'A Windows build with --community-config needs the screen-push relay for its QR phones: pass --screen-push-url <https URL> or set AGENTSTOZ_SCREEN_PUSH_URL, or pass --no-screen-push to build it without them';

export function windowsScreenPushEndpoint(args: readonly string[], communityBuild: boolean,
                                          env: Readonly<Record<string, string | undefined>>): string | null {
  let optedOut = 0, flagged: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--no-screen-push') { optedOut++; continue; }
    if (args[i] !== '--screen-push-url') continue;
    const value = args[++i];
    if (flagged !== undefined || !value || value.startsWith('--')) throw Error('Pass --screen-push-url once, followed by the https URL of the screen-push function');
    flagged = value;
  }
  if (optedOut > 1) throw Error('Pass --no-screen-push once');
  const fromEnvironment = screenPushEndpoint(env.AGENTSTOZ_SCREEN_PUSH_URL);
  if (flagged !== undefined) {
    if (optedOut) throw Error('--no-screen-push and --screen-push-url cannot be combined');
    if (!communityBuild) throw Error('--screen-push-url needs --community-config: a Windows build without the community has no receiver');
    let endpoint: string | null;
    try { endpoint = screenPushEndpoint(flagged); } catch { endpoint = null; }
    if (!endpoint) throw Error(`--screen-push-url must be a plain https URL: ${flagged.trim()}`);
    if (fromEnvironment && fromEnvironment !== endpoint) throw Error('--screen-push-url and AGENTSTOZ_SCREEN_PUSH_URL name different relays; unset the variable or pass the same URL');
    return endpoint;
  }
  if (optedOut) {
    if (fromEnvironment) throw Error('--no-screen-push and AGENTSTOZ_SCREEN_PUSH_URL cannot be combined; unset the variable');
    return null;
  }
  if (!communityBuild) return null;
  if (!fromEnvironment) throw Error(WINDOWS_COMMUNITY_BUILD_NEEDS_SCREEN_PUSH);
  return fromEnvironment;
}
