import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildSidecars } from '../build-sidecar';
import { stageScreenControlBundle } from '../stageScreenControlBundle';
import { verifyReleaseSource, type ReleaseSource } from '../releaseSourceGuard';
import { screenPushEndpoint } from '../scripts/screenPushEndpoint';
import { resolveMacOSRuntimeProductionBuildIdentity, type MacOSRuntimeProductionBuildIdentityResolution } from './macOSRuntimeProductionCanary';
import { validMacOSRuntimeProductionIdentity } from './macOSRuntimeProductionSigningPlan';
import { MACOS_BASE_APP_ENTITLEMENTS, MACOS_BASE_API_SIDECAR_ENTITLEMENTS, MACOS_BASE_EMPTY_ENTITLEMENTS, MACOS_BASE_REQUIRED_FILES, MACOS_BASE_CODE, inspectMacOSBaseBundle, signMacOSBaseApp, type MacOSBaseEntitlements } from './macOSBaseAppSigning';

export function macOSBaseBuildEnvironment(inherited: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of ['HOME', 'PATH', 'TMPDIR', 'CARGO_HOME', 'RUSTUP_HOME', 'DEVELOPER_DIR', 'SDKROOT']) {
    if (inherited[name]) env[name] = inherited[name]!;
  }
  return { ...env, LANG: 'C', LC_ALL: 'C', MACOSX_DEPLOYMENT_TARGET: '13.0' };
}

/** Vite's ignored local env files (`.env`, `.env.local`, `.env.production`…): Bun and Vite load them into a build run from this root. */
export function localEnvironmentFiles(projectRoot: string): string[] {
  return readdirSync(projectRoot).filter(name => name.startsWith('.env') && name !== '.env.example').sort();
}

/** What a Developer ID build of build-macos.ts for other people that would bake the builder's project or portal into the app says, before anything compiles. */
export const DEVELOPER_ID_BUILD_BAKES_SUPABASE = 'A Developer ID build for other people (--without-community) must not bake this Mac\'s Supabase project or personal portal into the app: src/App.tsx prefers a baked VITE_SUPABASE_URL/VITE_SUPABASE_ANON_KEY over every user\'s own portal.json, and PortalManager.tsx sends their Supabase URL and key to a baked VITE_PORTAL_URL. Unset them (env -u VITE_SUPABASE_URL -u VITE_SUPABASE_ANON_KEY -u VITE_PORTAL_URL; a Workroom started by `bun run dev` inherits them from the main checkout\'s .env) and build in a clean worktree without .env files.';

/** Whether a build-time variable carries the builder's own project: every VITE_SUPABASE_*, and the personal portal the public pipeline also blanks. */
const isBuilderSetting = (key: string) => key.startsWith('VITE_SUPABASE_') || key === 'VITE_PORTAL_URL';

/**
 * The VITE_SUPABASE_* and VITE_PORTAL_URL values a build would bake in (2026-11-10). src/App.tsx and PortalManager.tsx prefer a
 * baked URL and key over the user's own portal.json, so a Developer ID app given to other people would send all of them to the
 * builder's project. A baked VITE_PORTAL_URL is the fallback portal for a user without their own: its 「포털 열기」 and new-device
 * link carry that user's Supabase URL, key and device in the query string to the builder's deployment
 * (scripts/deploy-public-guide.ts blanks it beside VITE_SUPABASE_* for the same reason).
 * The environment counts (Bun loads `.env*` into it and Vite reads it), and so does every local env file the base pipeline
 * refuses outright. An empty value bakes nothing (a copied `.env.example`) and is not reported.
 */
export function bakedSupabaseSettings(env: Readonly<Record<string, string | undefined>>, files: readonly { path: string; text: string }[]): string[] {
  const found = Object.keys(env).filter(key => isBuilderSetting(key) && env[key]).sort().map(key => `${key} (environment)`);
  for (const file of files) {
    for (const [, key, raw] of file.text.matchAll(/^[ \t]*(?:export[ \t]+)?(VITE_SUPABASE_[\w.-]*|VITE_PORTAL_URL)[ \t]*[=:](.*)$/gmu)) {
      // dotenv: a quoted value is taken whole, an unquoted one ends at `#`.
      const value = raw!.trim(), quoted = /^(['"`])(.*?)\1/u.exec(value);
      if (quoted ? quoted[2] : value.split('#')[0]!.trim()) found.push(`${key} (${file.path})`);
    }
  }
  return found;
}

/** build-macos.ts --developer-id --without-community: stop before anything compiles when the Vite build would bake VITE_SUPABASE_* or VITE_PORTAL_URL into the app. */
export function assertNoBakedSupabaseSettings(env: Readonly<Record<string, string | undefined>>, roots: readonly string[]): void {
  const files: { path: string; text: string }[] = [];
  for (const path of [...new Set(roots)].flatMap(root => localEnvironmentFiles(root).map(name => join(root, name)))) {
    try {
      if (statSync(path).isFile()) files.push({ path, text: readFileSync(path, 'utf8') });
    } catch {
      throw new Error(`${DEVELOPER_ID_BUILD_BAKES_SUPABASE} Unreadable: ${path}.`);
    }
  }
  const found = bakedSupabaseSettings(env, files);
  if (found.length > 0) throw new Error(`${DEVELOPER_ID_BUILD_BAKES_SUPABASE} Found: ${found.join(', ')}.`);
}

export interface MacOSBaseBuildCommand {
  operation: 'frontend' | 'unsigned-app'; executable: string; args: string[];
  cwd: string; env: Record<string, string>;
}

export function planMacOSBaseBuild(projectRoot: string, targetDir: string, sourceSha: string, inherited: NodeJS.ProcessEnv): MacOSBaseBuildCommand[] {
  if (!/^[0-9a-f]{40}$/u.test(sourceSha)) throw new Error('base source SHA rejected');
  const env: Record<string, string> = { ...macOSBaseBuildEnvironment(inherited), CARGO_TARGET_DIR: targetDir,
    AGENTSTOZ_RELEASE_SOURCE_SHA: sourceSha, AGENTSTOZ_RELEASE_SOURCE_STATUS: 'published' };
  const config = { build: { beforeBuildCommand: '' }, bundle: {
    icon: ['32x32.png', '128x128.png', '128x128@2x.png', 'icon.icns', 'icon.ico']
      .map(name => join(targetDir, 'src-tauri/icons', name)),
    resources: MACOS_BASE_REQUIRED_FILES.filter(path => path.startsWith('Contents/Resources/resources/'))
      .map(path => path.replace('Contents/Resources/', '')),
    macOS: { signingIdentity: null, entitlements: null, minimumSystemVersion: '13.0' },
  } };
  return [
    { operation: 'frontend', executable: join(projectRoot, 'node_modules/.bin/vite'), args: ['build'], cwd: projectRoot, env },
    { operation: 'unsigned-app', executable: join(projectRoot, 'node_modules/.bin/tauri'),
      args: ['build', '--bundles', 'app', '--no-sign', '--ci', '--config', JSON.stringify(config)], cwd: projectRoot,
      env: { ...env, PATH: `${join(projectRoot, 'scripts/macos-bin')}:${env.PATH ?? ''}` } },
  ];
}

function assertPublishedPublicSource(source: Readonly<ReleaseSource>): void {
  if (source.unpublishedOverride || !/^[0-9a-f]{40}$/u.test(source.headSha) || source.headSha !== source.remoteHeadSha
    || !/^(?:https:\/\/github\.com\/|git@github\.com:)intenet1001-commits\/AgentsToZ-public(?:\.git)?$/u.test(source.remoteUrl)) {
    throw new Error('Developer ID base builds require the clean, published AgentsToZ-public snapshot');
  }
}

export interface MacOSPublicScreenPushOptions {
  readonly screenPushUrl?: string;
}

export function macOSPublicScreenPushEndpoint(value: string | undefined): string | null {
  if (value === undefined) return null;
  try {
    const endpoint = screenPushEndpoint(value);
    if (endpoint) {
      const url = new URL(endpoint);
      if (url.hostname !== 'localhost' && !url.hostname.endsWith('.localhost') && url.port !== '0') return endpoint;
    }
  } catch {
    // Do not echo malformed input that could contain a credential.
  }
  throw new Error('--screen-push-url requires a plain HTTPS URL for the release relay.');
}

export interface MacOSBasePipelineDependencies {
  verifySource(): Readonly<ReleaseSource>;
  resolveIdentity(): Promise<Readonly<MacOSRuntimeProductionBuildIdentityResolution>>;
  createTarget(): string;
  buildSidecars(env: Record<string, string>): Promise<void>;
  stageIcons(projectRoot: string, targetDir: string): Promise<void>;
  readVersion(): string;
  stageScreenHelper(app: string, version: string, identity: Readonly<MacOSRuntimeProductionBuildIdentityResolution>, pushEndpoint: string | null): Promise<void>;
  run(command: MacOSBaseBuildCommand): Promise<void>;
  assertFresh(app: string, startedAt: number): void;
  sign(identity: Readonly<MacOSRuntimeProductionBuildIdentityResolution>, app: string, entitlements: Readonly<MacOSBaseEntitlements>): ReturnType<typeof signMacOSBaseApp>;
  now(): number;
}

export async function executeMacOSBaseAppPipelineForTest(
  projectRoot: string,
  dependencies: MacOSBasePipelineDependencies,
  options: MacOSPublicScreenPushOptions = {},
) {
  const pushEndpoint = macOSPublicScreenPushEndpoint(options.screenPushUrl);
  const source = dependencies.verifySource();
  assertPublishedPublicSource(source);
  const identity = await dependencies.resolveIdentity();
  if (!validMacOSRuntimeProductionIdentity(identity)) throw new Error('Developer ID private-key canary failed');
  const targetDir = dependencies.createTarget();
  const app = join(targetDir, 'release/bundle/macos/AgentsToZ_byCS.app');
  const env = macOSBaseBuildEnvironment(process.env);
  const revalidate = () => {
    const current = dependencies.verifySource();
    assertPublishedPublicSource(current);
    if (current.headSha !== source.headSha || current.remoteUrl !== source.remoteUrl
      || current.remote !== source.remote || current.defaultBranch !== source.defaultBranch) throw new Error('base source changed during build');
  };
  await dependencies.buildSidecars(env);
  await dependencies.stageIcons(projectRoot, targetDir);
  const commands = planMacOSBaseBuild(projectRoot, targetDir, source.headSha, env);
  await dependencies.run(commands[0]!);
  const startedAt = dependencies.now();
  await dependencies.run(commands[1]!);
  const version = dependencies.readVersion();
  if (!/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u.test(version)) throw new Error('base Screen helper version rejected');
  await dependencies.stageScreenHelper(app, version, identity, pushEndpoint);
  dependencies.assertFresh(app, startedAt);
  revalidate();
  const entitlements = Object.freeze({
    app: join(targetDir, 'base-app-entitlements.plist'),
    apiSidecar: join(targetDir, 'base-api-sidecar-entitlements.plist'),
    empty: join(targetDir, 'base-empty-entitlements.plist'),
  });
  writeFileSync(entitlements.app, MACOS_BASE_APP_ENTITLEMENTS, { mode: 0o600, flag: 'wx' });
  writeFileSync(entitlements.apiSidecar, MACOS_BASE_API_SIDECAR_ENTITLEMENTS, { mode: 0o600, flag: 'wx' });
  writeFileSync(entitlements.empty, MACOS_BASE_EMPTY_ENTITLEMENTS, { mode: 0o600, flag: 'wx' });
  const signed = await dependencies.sign(identity, app, entitlements);
  if (signed.mode !== 'developer-id-base' || signed.result !== 'signed-awaiting-notarization'
    || !signed.appSigned || signed.nestedCodeSigned !== MACOS_BASE_CODE.length - 1 || !/^[0-9a-f]{64}$/u.test(signed.bundleDigest)
    || signed.screenHelperPreserved !== true
    || signed.enhancedRuntimeEnabled !== false || signed.notarized !== false || signed.installed !== false || signed.ready !== false) {
    throw new Error('base signing receipt rejected');
  }
  revalidate();
  const receipt = Object.freeze({ ...signed, sourceSha: source.headSha, appBundlePath: app,
    screenPushConfigured: pushEndpoint !== null,
    signingIdentity: Object.freeze({ ...identity.identity! }),
    sourceCommitVerified: true, unsignedAppBuiltFresh: true } as const);
  writeFileSync(join(targetDir, 'developer-id-base.receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  return receipt;
}

export async function executeMacOSBaseAppPipeline(options: MacOSPublicScreenPushOptions = {}) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Developer ID base supports Apple Silicon macOS only');
  const projectRoot = realpathSync(join(import.meta.dir, '..'));
  // Vite's ignored local env files must not enter a public build snapshot.
  if (localEnvironmentFiles(projectRoot).length > 0) throw new Error('base release checkout contains local environment files');
  const git = (args: string[]) => {
    const result = Bun.spawnSync(['git', ...args], { cwd: projectRoot, stdout: 'pipe', stderr: 'pipe' });
    return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
  };
  return executeMacOSBaseAppPipelineForTest(projectRoot, {
    verifySource: () => {
      const remotes = git(['remote']);
      if (remotes.exitCode !== 0 || remotes.stdout.trim() !== 'origin') throw new Error('base release checkout must have only its public origin');
      return verifyReleaseSource({ runGit: git });
    },
    resolveIdentity: resolveMacOSRuntimeProductionBuildIdentity,
    createTarget: () => {
      const root = join(homedir(), 'cargo-targets/agentstoz/developer-id-base');
      mkdirSync(root, { recursive: true, mode: 0o700 });
      return realpathSync(mkdtempSync(join(root, 'candidate-')));
    },
    buildSidecars: env => buildSidecars({ kind: 'macos-developer-id-base' }, { env }),
    readVersion: () => JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8')).version,
    stageScreenHelper: async (appBundlePath, version, identity, pushEndpoint) => {
      await stageScreenControlBundle({ appBundlePath, projectRoot, version,
        signingIdentity: identity.identity!.certificateFingerprint, timestamp: true, pushEndpoint });
    },
    stageIcons: async (root, target) => {
      // The versioned icon must match this release without dirtying the audited checkout.
      const icons = join(target, 'src-tauri/icons');
      mkdirSync(icons, { recursive: true });
      copyFileSync(join(root, 'src-tauri/icons/icon.original.png'), join(icons, 'icon.original.png'));
      copyFileSync(join(root, 'stamp-icon.py'), join(target, 'stamp-icon.py'));
      const { buildNumber } = JSON.parse(readFileSync(join(root, 'build-number.json'), 'utf8'));
      if (!Number.isSafeInteger(buildNumber) || buildNumber < 1) throw Error('release icon version rejected');
      writeFileSync(join(target, 'build-number.json'), JSON.stringify({ buildNumber }), { flag: 'wx', mode: 0o600 });
      const child = Bun.spawn(['python3', join(target, 'stamp-icon.py')], {
        env: macOSBaseBuildEnvironment(process.env), stdin: 'ignore', stdout: 'inherit', stderr: 'inherit',
      });
      if (await child.exited !== 0) throw Error('release icon staging failed');
    },
    run: async command => {
      const child = Bun.spawn([command.executable, ...command.args], { cwd: command.cwd, env: command.env, stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' });
      if (await child.exited !== 0) throw new Error(`base ${command.operation} build failed`);
    },
    assertFresh: (app, startedAt) => {
      inspectMacOSBaseBundle(app);
      if (lstatSync(join(app, 'Contents/MacOS/app')).mtimeMs < startedAt) throw new Error('base app executable is stale');
    },
    sign: signMacOSBaseApp,
    now: Date.now,
  }, options);
}
