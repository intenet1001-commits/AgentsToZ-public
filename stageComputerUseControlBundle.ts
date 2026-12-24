import {cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute, join, resolve} from 'node:path';
import {screenBundleBuildEnvironment} from './stageScreenControlBundle';
import {communityKeychainAccessGroupsPattern, type CommunityBuildConfig} from './scripts/communityBuildConfig';
import {assertCommunityBuildMode, writeCommunityBuildSnapshot} from './scripts/mainCommunityBuildConfig';
import {CONTROL_BUNDLE_ID, CONTROL_EXECUTABLE, CONTROL_TEAM_ID} from './scripts/computerUseControlBundle';

/**
 * AgentsToZ Control rides inside the main app the way Screen and Viewer do (2026-11-07, the 2026-11-04 onboarding
 * decision 「Control.app을 메인 앱에 동봉」). Until then a new Mac had no way to get Control at all: computer use said
 * 「AgentsToZ Control 도우미를 설치한 뒤 열어 주세요」 and the community, whose lease Control keeps, could not start.
 * It still runs only as its own app beside the main one: SMAppService manages helpers inside the registering app's own
 * bundle, so the main app copies this payload out (src-tauri/src/screen_helper.rs) and never runs it from here.
 */
export const CONTROL_HELPER_BUNDLE_PATH = 'Contents/Helpers/AgentsToZ Control.app';
export const CONTROL_HELPER_EXECUTABLE_PATH = `${CONTROL_HELPER_BUNDLE_PATH}/Contents/MacOS/${CONTROL_EXECUTABLE}`;
/** The Developer ID form the installer checks (screen_helper.rs `signature_requirement`), stricter than the bridge's. */
export const CONTROL_HELPER_SIGNING_REQUIREMENT = `identifier "${CONTROL_BUNDLE_ID}" and anchor apple generic`
  + ' and certificate 1[field.1.2.840.113635.100.6.2.6] exists'
  + ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
  + ` and certificate leaf[subject.OU] = "${CONTROL_TEAM_ID}"`;

/** What a Developer ID build that carries the community but forgot Control says. */
export const INSTALLABLE_BUILD_NEEDS_CONTROL = 'An installable Developer ID build with --community-config also needs --with-control'
  + ' --control-profile <Control Developer ID provisioning profile>. Without it a new Mac gets no AgentsToZ Control: computer'
  + ' use stops at 「Control 도우미를 설치한 뒤 열어 주세요」 and the community cannot keep its lease. Pass --without-control only'
  + ' for a build that deliberately leaves Control to be installed separately.';

/** A public --runtime-community build without Control could never confirm the person's community: Control writes the anchor. */
export const RUNTIME_COMMUNITY_BUILD_NEEDS_CONTROL = 'A --runtime-community build needs --with-control --control-profile <Control Developer ID'
  + ' provisioning profile>: only AgentsToZ Control can confirm the person\'s own community (Touch ID in its own window) and keep'
  + ' its lease, so a runtime build without it can never connect. --without-control is refused for this build.';

/**
 * Build input only, read before anything compiles. Removes `--with-control`, `--without-control` and
 * `--control-profile <path>` from the arguments the rest of build-macos.ts sees. A `--runtime-community` build
 * (`runtimeCommunity`) always carries Control.
 */
export function parseControlBundleBuildOptions(args: readonly string[], communityBuild: boolean, runtimeCommunity = false): {buildArguments: string[]; profile?: string} {
  const buildArguments: string[] = [];
  let profile: string | undefined, withControl = false, withoutControl = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--with-control') { withControl = true; continue; }
    if (arg === '--without-control') { withoutControl = true; continue; }
    if (arg !== '--control-profile') { buildArguments.push(arg); continue; }
    const value = args[++i];
    if (profile !== undefined || !value || value.startsWith('--')) throw Error('Choose one explicit Control provisioning profile');
    profile = value;
  }
  const developerId = buildArguments.includes('--developer-id');
  if (withControl && withoutControl) throw Error('--with-control and --without-control cannot be combined');
  if ((withControl || withoutControl) && !developerId) throw Error('--with-control and --without-control apply only to a Developer ID build');
  if (withControl !== (profile !== undefined)) throw Error('--with-control and --control-profile go together');
  if (profile !== undefined && (!isAbsolute(profile) || resolve(profile) !== profile || !existsSync(profile))) {
    throw Error('The Control provisioning profile must be an existing absolute path');
  }
  if (runtimeCommunity && !withControl) throw Error(RUNTIME_COMMUNITY_BUILD_NEEDS_CONTROL);
  if (communityBuild && developerId && !withControl && !withoutControl) throw Error(INSTALLABLE_BUILD_NEEDS_CONTROL);
  return profile === undefined ? {buildArguments} : {buildArguments, profile};
}

/**
 * Control's own keychain group and nothing else: no main-app, Screen or JIT grant may ride along in the payload. A runtime
 * community Control (`runtime`) holds exactly its own group then the shared anchor group, in that order.
 */
export function assertControlBundleEntitlements(xml: string, runtime = false): void {
  const plists = [...xml.matchAll(/<plist\b[^>]*>([\s\S]*?)<\/plist>/gu)];
  let body = plists.length === 1 ? plists[0]![1]!.trim() : '';
  if (!/^<dict>[\s\S]*<\/dict>$/u.test(body)) throw Error('Control entitlements are unreadable');
  body = body.slice(6, -7);
  const application = `${CONTROL_TEAM_ID}.${CONTROL_BUNDLE_ID}`.replaceAll('.', '\\.');
  for (const pattern of [
    `<key>com\\.apple\\.application-identifier</key>\\s*<string>${application}</string>`,
    `<key>com\\.apple\\.developer\\.team-identifier</key>\\s*<string>${CONTROL_TEAM_ID}</string>`,
    communityKeychainAccessGroupsPattern(`${CONTROL_TEAM_ID}.${CONTROL_BUNDLE_ID}`, runtime),
  ]) {
    const regex = new RegExp(pattern, 'gu');
    if ([...body.matchAll(regex)].length !== 1) throw Error('Control keychain identity changed');
    body = body.replace(regex, '');
  }
  if (body.trim()) throw Error('Unexpected Control entitlement');
}

/**
 * Builds and signs Control with its own Developer ID profile and stages the payload only. The main app's notarization
 * covers it and staples its ticket (src/macOSDeveloperIdBuild.ts); nothing here installs, opens or registers Control.
 */
export async function stageComputerUseControlBundle(options: {
  appBundlePath: string; projectRoot?: string; version: string; signingIdentity: string; profile: string;
  communityConfig?: CommunityBuildConfig; runtimeCommunity?: boolean;
}): Promise<{helperAppPath: string}> {
  if (process.platform !== 'darwin') throw Error('Control bundling requires macOS');
  const runtime = options.runtimeCommunity === true;
  if (runtime && options.communityConfig !== undefined) throw Error('A runtime community Control carries no sealed configuration');
  if (!/^\d+\.\d+\.\d+$/.test(options.version)) throw Error('Invalid Control release version');
  if (!isAbsolute(options.profile) || !existsSync(options.profile)) throw Error('The Control provisioning profile must be an existing absolute path');
  const root = resolve(options.projectRoot ?? import.meta.dir), main = resolve(options.appBundlePath);
  if (!main.endsWith('.app') || !lstatSync(main).isDirectory() || lstatSync(main).isSymbolicLink()) throw Error('Control destination must be a real app bundle');
  const scratch = mkdtempSync(join(tmpdir(), 'agentstoz-control-payload-'));
  try {
    const built = join(scratch, 'AgentsToZ Control.app');
    const args = [process.execPath, '--env-file=/dev/null', join(root, 'scripts/build-computer-use-control-app.ts'),
      '--bundle-version', options.version, '--output', built, '--sign', options.signingIdentity, '--profile', options.profile];
    const communitySnapshot = writeCommunityBuildSnapshot(join(scratch, 'community-public.json'), options.communityConfig);
    args.push(...(communitySnapshot ? ['--community-config', communitySnapshot] : runtime ? ['--runtime-community'] : ['--without-community']));
    const child = Bun.spawn(args,
      {cwd: scratch, env: screenBundleBuildEnvironment(process.env), stdin: 'ignore', stdout: 'inherit', stderr: 'inherit'});
    if (await child.exited !== 0) throw Error('Signed Control build failed; no incomplete Control payload can ship');
    const helpers = join(main, 'Contents/Helpers'), helperAppPath = join(main, CONTROL_HELPER_BUNDLE_PATH);
    if (existsSync(helpers) && (!lstatSync(helpers).isDirectory() || lstatSync(helpers).isSymbolicLink())) throw Error('Control helper parent must be a real directory');
    mkdirSync(helpers, {recursive: true});
    if (existsSync(helperAppPath)) throw Error('Control payload already exists; rebuild a fresh main app');
    cpSync(built, helperAppPath, {recursive: true, dereference: false});
    assertCommunityBuildMode(join(helperAppPath, 'Contents/Info.plist'), options.communityConfig, runtime);
    return {helperAppPath};
  } finally { rmSync(scratch, {recursive: true, force: true}); }
}
