import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { screenPushEndpoint } from './scripts/screenPushEndpoint';
import {COMMUNITY_SHARED_KEYCHAIN_GROUP,communityKeychainAccessGroups,communityKeychainAccessGroupsPattern,type CommunityBuildConfig} from './scripts/communityBuildConfig';
import {assertIndependentHelperSigningProfile,decodeControlSigningProfile,readComputerUseSigningProfileMetadata} from './scripts/computerUseSigningProfile';
import {assertCommunityBuildMode,writeCommunityBuildSnapshot} from './scripts/mainCommunityBuildConfig';

export const SCREEN_HELPER_BUNDLE_PATH = 'Contents/Helpers/AgentsToZ Screen.app';
export const SCREEN_HELPER_IDENTIFIER = 'com.intenet.agentstozbycs.screen';
export const SCREEN_HELPER_TEAM = 'DA8QKAQ2C9';
export const SCREEN_HELPER_REQUIREMENT = `identifier "${SCREEN_HELPER_IDENTIFIER}" and anchor apple generic`
  + ' and certificate 1[field.1.2.840.113635.100.6.2.6] exists'
  + ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
  + ` and certificate leaf[subject.OU] = "${SCREEN_HELPER_TEAM}"`;

/** Match the standalone Screen builder's default selection, then let the parent pin it for the child. */
export function resolveDefaultScreenSigningFingerprint(): string {
  const found = spawnSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
  });
  if (found.error || found.status !== 0) throw new Error('Could not read valid Screen signing identities from the macOS keychain.');
  const first = found.stdout.split('\n').find(line => line.includes('"Developer ID Application:'));
  const fingerprint = /^\s*\d+\) ([0-9A-F]{40})\s+"Developer ID Application:/u.exec(first ?? '')?.[1];
  if (!fingerprint) throw new Error('No "Developer ID Application" identity; set SCREEN_SIGN_IDENTITY for a standalone Screen build.');
  return fingerprint;
}

export interface ScreenControlBundleOptions {
  appBundlePath: string;
  projectRoot?: string;
  version: string;
  signingIdentity?: string;
  timestamp?: boolean;
  communityConfig?: CommunityBuildConfig;
  /** A public `--runtime-community` Screen: the runtime marker and the shared anchor group instead of a seal (Phase 1 D3/D4). */
  runtimeCommunity?: boolean;
  /**
   * The screen-push relay for this Screen's notifications, remote stop and weekly allowance alerts. Only an explicit option:
   * never inherited from the environment, so a public package cannot pick up a private endpoint. The main app installs
   * this bundled Screen over a separately built one whenever their signatures differ, so the installed form gets an
   * endpoint only through here (build-macos.ts passes the one parseScreenPushBuildOptions decided: --screen-push-url or
   * AGENTSTOZ_SCREEN_PUSH_URL).
   */
  pushEndpoint?: string | null;
}

/** What an installable build that forgot the Screen's phone-alert relay says, before anything is built. */
export const INSTALLABLE_BUILD_NEEDS_SCREEN_PUSH = 'An installable Developer ID build with the community needs AGENTSTOZ_SCREEN_PUSH_URL=<screen-push function URL> or --screen-push-url <that URL> (the public https URL of the deployed screen-push function, as in the last release). Without it the bundled Screen has no phone-alert relay: no QR-registered phone can watch it, so every Cloudflare screen connection to that Mac is refused (3호, Screen 2525). Pass --no-screen-push only for a deliberate build without the relay.';

/** What a --without-community Developer ID build (the form given to other people) says when the relay would come only from the shell. */
export const WITHOUT_COMMUNITY_BUILD_INHERITS_SCREEN_PUSH = 'AGENTSTOZ_SCREEN_PUSH_URL is set in this shell, but a --without-community Developer ID build is the form given to other people and would seal that relay into their Screen. Pass --screen-push-url <url> to build a relay in on purpose, or run it as `env -u AGENTSTOZ_SCREEN_PUSH_URL bun build-macos.ts … --no-screen-push`.';

/**
 * Whether this build's bundled Screen gets the phone-alert relay, decided before anything compiles. A Developer ID build
 * that carries the community (`--community-config`) is the installable form: there a missing AGENTSTOZ_SCREEN_PUSH_URL is
 * a mistake that ships silently (2026-11-08: 3호's Screen 2525 had no AgentsToZScreenPushURL, so the QR-phone watcher
 * could never open), unless `--no-screen-push` says it is deliberate. A Developer ID build without the community is what
 * other people get (2026-11-10): a relay left in this shell would ship in their Screen unasked, so there the variable alone
 * is refused and only `--screen-push-url <url>` or `--no-screen-push` decides. Other builds are unchanged: the relay stays
 * opt-in, from the variable or `--screen-push-url`. An explicit choice that disagrees with the variable is refused.
 * The endpoint is validated here too, so a mistyped one stops the build instead of turning the relay off.
 */
export function parseScreenPushBuildOptions(args: readonly string[], communityBuild: boolean,
                                            env: Readonly<Record<string, string | undefined>>): {buildArguments: string[]; pushEndpoint: string | null} {
  const buildArguments: string[] = [];
  let optedOut = 0, flagged: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--no-screen-push') { optedOut++; continue; }
    if (args[i] !== '--screen-push-url') { buildArguments.push(args[i]!); continue; }
    const value = args[++i];
    if (flagged !== undefined || !value || value.startsWith('--')) throw Error('Pass --screen-push-url once, followed by the https URL of the screen-push function');
    flagged = value;
  }
  if (optedOut > 1) throw Error('Pass --no-screen-push once');
  const fromEnvironment = screenPushEndpoint(env.AGENTSTOZ_SCREEN_PUSH_URL);
  const developerId = buildArguments.includes('--developer-id');
  if (flagged !== undefined) {
    if (optedOut) throw Error('--no-screen-push and --screen-push-url cannot be combined');
    let pushEndpoint: string | null;
    try { pushEndpoint = screenPushEndpoint(flagged); } catch { pushEndpoint = null; }
    if (!pushEndpoint) throw Error(`--screen-push-url must be a plain https URL: ${flagged.trim()}`);
    if (fromEnvironment && fromEnvironment !== pushEndpoint) throw Error('--screen-push-url and AGENTSTOZ_SCREEN_PUSH_URL name different relays; unset the variable (env -u AGENTSTOZ_SCREEN_PUSH_URL) or pass the same URL');
    return {buildArguments, pushEndpoint};
  }
  if (optedOut) {
    if (!developerId) throw Error('--no-screen-push applies only to a Developer ID build; other builds never require the relay');
    if (fromEnvironment) throw Error('--no-screen-push and AGENTSTOZ_SCREEN_PUSH_URL cannot be combined; unset the variable (env -u AGENTSTOZ_SCREEN_PUSH_URL)');
    return {buildArguments, pushEndpoint: null};
  }
  if (developerId && communityBuild && !fromEnvironment) throw Error(INSTALLABLE_BUILD_NEEDS_SCREEN_PUSH);
  if (developerId && !communityBuild && fromEnvironment) throw Error(WITHOUT_COMMUNITY_BUILD_INHERITS_SCREEN_PUSH);
  return {buildArguments, pushEndpoint: fromEnvironment};
}

/** Public packages must never inherit a private Screen push endpoint or unrelated service credentials. */
export function screenBundleBuildEnvironment(inherited: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ['HOME', 'PATH', 'TMPDIR', 'DEVELOPER_DIR', 'SDKROOT']) if (inherited[key]) env[key] = inherited[key]!;
  return env;
}

/** The Screen build's whole environment: the safe inherited part, then only what the options say. */
export function screenBundleChildEnvironment(inherited: NodeJS.ProcessEnv, options: Pick<ScreenControlBundleOptions, 'signingIdentity' | 'pushEndpoint'>): Record<string, string> {
  const endpoint = screenPushEndpoint(options.pushEndpoint ?? undefined);
  return {
    ...screenBundleBuildEnvironment(inherited),
    ...(options.signingIdentity ? { SCREEN_SIGN_IDENTITY: options.signingIdentity } : {}),
    ...(endpoint ? { AGENTSTOZ_SCREEN_PUSH_URL: endpoint } : {}),
  };
}

/**
 * The Screen signing entitlements (scripts/build-screen-app.ts). Without `runtime` this is byte for byte what that script
 * wrote inline before Phase 1; a runtime community Screen adds the shared anchor group after its own.
 */
export function screenBundleEntitlements(runtime = false): string {
  const application = `${SCREEN_HELPER_TEAM}.${SCREEN_HELPER_IDENTIFIER}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.application-identifier</key><string>${application}</string>
  <key>com.apple.developer.team-identifier</key><string>${SCREEN_HELPER_TEAM}</string>
  <key>keychain-access-groups</key>${communityKeychainAccessGroups(application, runtime)}
</dict>
</plist>
`;
}

export const SCREEN_HELPER_PROFILE_PATH = 'native/screen-control/App/AgentsToZ_Screen_Developer_ID.provisionprofile';

/**
 * A runtime community Screen's entitlements name the shared anchor group, so its Developer ID profile must grant it (exactly
 * or by the team wildcard) and contain the signing certificate. Runtime builds only: a sealed or unmarked Screen keeps copying
 * its profile unchecked, as before. `signingFingerprint` is one exact certificate fingerprint.
 */
export function assertScreenRuntimeSigningProfile(signingFingerprint: string, profilePath: string,
  decode: (bytes: Buffer) => string = decodeControlSigningProfile, now = Date.now()) {
  if (!existsSync(profilePath)) throw Error(`The Screen Developer ID provisioning profile is missing: ${profilePath}`);
  return assertIndependentHelperSigningProfile(readComputerUseSigningProfileMetadata(decode(readFileSync(profilePath))), signingFingerprint,
    {bundleId: SCREEN_HELPER_IDENTIFIER, teamId: SCREEN_HELPER_TEAM, label: 'Screen', sharedKeychainGroup: COMMUNITY_SHARED_KEYCHAIN_GROUP}, now);
}

/** Screen's own group only; a runtime community Screen holds exactly its own group then the shared anchor group. */
export function assertScreenBundleEntitlements(xml: string, runtime = false): void {
  const plists = [...xml.matchAll(/<plist\b[^>]*>([\s\S]*?)<\/plist>/gu)];
  let body = plists.length === 1 ? plists[0]![1]!.trim() : '';
  if (!/^<dict>[\s\S]*<\/dict>$/u.test(body)) throw Error('Screen entitlements are unreadable');
  body = body.slice(6, -7);
  const application = `${SCREEN_HELPER_TEAM}.${SCREEN_HELPER_IDENTIFIER}`.replaceAll('.', '\\.');
  for (const pattern of [
    `<key>com\\.apple\\.application-identifier</key>\\s*<string>${application}</string>`,
    `<key>com\\.apple\\.developer\\.team-identifier</key>\\s*<string>${SCREEN_HELPER_TEAM}</string>`,
    communityKeychainAccessGroupsPattern(`${SCREEN_HELPER_TEAM}.${SCREEN_HELPER_IDENTIFIER}`, runtime),
  ]) {
    const regex = new RegExp(pattern, 'gu');
    if ([...body.matchAll(regex)].length !== 1) throw Error('Screen keychain identity changed');
    body = body.replace(regex, '');
  }
  if (body.trim()) throw Error('Unexpected Screen entitlement');
}

/** Carries the independent, signed Screen app as an installation payload. Never launches it inside the GUI bundle. */
export async function stageScreenControlBundle(options: ScreenControlBundleOptions): Promise<{ helperAppPath: string }> {
  if (process.platform !== 'darwin') throw Error('Screen bundling requires macOS');
  if (!/^\d+\.\d+\.\d+$/.test(options.version)) throw Error('Invalid Screen release version');
  const runtime = options.runtimeCommunity === true;
  if (runtime && options.communityConfig !== undefined) throw Error('A runtime community Screen carries no sealed configuration');
  const root = resolve(options.projectRoot ?? import.meta.dir);
  // Checked before the long build: a mistyped endpoint fails here instead of shipping a Screen with push off.
  const env = screenBundleChildEnvironment(process.env, options);
  const main = resolve(options.appBundlePath);
  if (!main.endsWith('.app') || !lstatSync(main).isDirectory() || lstatSync(main).isSymbolicLink()) throw Error('Screen destination must be a real app bundle');
  const scratch = mkdtempSync(join(tmpdir(), 'agentstoz-screen-payload-'));
  const built = join(scratch, 'AgentsToZ Screen.app');
  try {
    const args = [process.execPath, '--env-file=/dev/null', join(root, 'scripts/build-screen-app.ts'), '--bundle-version', options.version, '--output', built];
    const communitySnapshot=writeCommunityBuildSnapshot(join(scratch,'community-public.json'),options.communityConfig);
    if(communitySnapshot)args.push('--community-config',communitySnapshot);
    if(runtime)args.push('--runtime-community');
    if (options.timestamp !== false) args.push('--timestamp');
    const child = Bun.spawn(args, {
      cwd: scratch,
      env,
      stdin: 'ignore', stdout: 'inherit', stderr: 'inherit',
    });
    if (await child.exited !== 0) throw Error('Signed Screen companion build failed; no incomplete main app can ship');
    const helperAppPath = join(main, SCREEN_HELPER_BUNDLE_PATH);
    const helpers = join(main, 'Contents/Helpers');
    if (existsSync(helpers) && (!lstatSync(helpers).isDirectory() || lstatSync(helpers).isSymbolicLink())) throw Error('Screen helper parent is not a real directory');
    mkdirSync(helpers, { recursive: true });
    if (existsSync(helperAppPath)) {
      if (lstatSync(helperAppPath).isSymbolicLink()) throw Error('Screen helper destination cannot be a symbolic link');
      rmSync(helperAppPath, { recursive: true });
    }
    cpSync(built, helperAppPath, { recursive: true, dereference: false });
    const verified = Bun.spawnSync(['codesign', '--verify', '--deep', '--strict', `-R=${SCREEN_HELPER_REQUIREMENT}`, helperAppPath], { stdout: 'pipe', stderr: 'pipe' });
    if (verified.exitCode !== 0) throw Error(`Bundled Screen signature rejected: ${verified.stderr.toString()}`);
    const version = Bun.spawnSync(['/usr/bin/plutil', '-extract', 'CFBundleVersion', 'raw', '-o', '-', join(helperAppPath, 'Contents/Info.plist')], { stdout: 'pipe', stderr: 'pipe' });
    if (version.exitCode !== 0 || version.stdout.toString().trim() !== options.version) throw Error('Bundled Screen version differs from main app');
    assertCommunityBuildMode(join(helperAppPath,'Contents/Info.plist'),options.communityConfig,runtime);
    const push = Bun.spawnSync(['/usr/bin/plutil', '-extract', 'AgentsToZScreenPushURL', 'raw', '-o', '-', join(helperAppPath, 'Contents/Info.plist')], { stdout: 'pipe', stderr: 'pipe' });
    const builtEndpoint = push.exitCode === 0 ? push.stdout.toString().trim() : null;
    if (builtEndpoint !== (env.AGENTSTOZ_SCREEN_PUSH_URL ?? null)) throw Error('Bundled Screen push endpoint differs from the one requested');
    if (builtEndpoint) console.log(`[screen-bundle] push relay: ${builtEndpoint}`);
    console.log(`[screen-bundle] signed Screen ${options.version} included for independent installation`);
    return { helperAppPath };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
