import { createHash } from 'node:crypto';
import { closeSync, createReadStream, lstatSync, openSync, readSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { MacOSRuntimeProductionBuildIdentityResolution } from './macOSRuntimeProductionCanary';
import { validMacOSRuntimeProductionIdentity } from './macOSRuntimeProductionSigningPlan';
import { runMacOSAppCodesign, type MacOSRuntimeProductionAppSigningExecutorDependencies } from './macOSRuntimeProductionAppSigningExecutor';
import {
  MACOS_RUNTIME_BROKER_APP_IDENTIFIER,
  MACOS_RUNTIME_BROKER_DEVELOPER_ID_APPLICATION_OID,
  MACOS_RUNTIME_BROKER_DEVELOPER_ID_ISSUER_OID,
} from './macOSRuntimeBrokerSigning';
import {
  MACOS_RUNTIME_PRODUCTION_API_SIDECAR_IDENTIFIER,
  MACOS_RUNTIME_PRODUCTION_USE_MCP_IDENTIFIER,
  MACOS_RUNTIME_PRODUCTION_GUARD_IDENTIFIER,
} from './macOSRuntimeProductionAppSigningPlan';
import { COMMUNITY_CONFIG_INFO_KEY, COMMUNITY_RUNTIME_TRUST_INFO_KEY, communityKeychainAccessGroupsPattern } from '../scripts/communityBuildConfig';

export const MACOS_BASE_EMPTY_ENTITLEMENTS = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict/></plist>\n';
export const MACOS_BASE_API_SIDECAR_ENTITLEMENTS = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>\n';
export const MACOS_BASE_APP_ENTITLEMENTS = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\"><dict><key>com.apple.security.device.audio-input</key><true/></dict></plist>\n";
const RESOURCE_ROOT = 'Contents/Resources/resources/';
export const MACOS_BASE_CODEX_ACCESSIBILITY_HELPER_IDENTIFIER =
  'com.intenet.agentstozbycs.helper.codex-accessibility' as const;
export const MACOS_BASE_CONTROL_LINK_IDENTIFIER = 'com.intenet.agentstozbycs.helper.control-link' as const;
export const MACOS_PHONE_AUDIO_IDENTIFIER = 'com.intenet.agentstozbycs.helper.phone-audio' as const;
export const MACOS_BASE_KMSG_IDENTIFIER = 'com.intenet.agentstozbycs.helper.kmsg' as const;
export const MACOS_BASE_SCREEN_HELPER = Object.freeze({
  path: 'Contents/Helpers/AgentsToZ Screen.app',
  executablePath: 'Contents/Helpers/AgentsToZ Screen.app/Contents/MacOS/AgentsToZScreen',
  identifier: 'com.intenet.agentstozbycs.screen', teamIdentifier: 'DA8QKAQ2C9',
} as const);
export const MACOS_BASE_CODE = Object.freeze([
  { path: RESOURCE_ROOT + 'agentstoz-api-sidecar-control-link.node', identifier: MACOS_BASE_CONTROL_LINK_IDENTIFIER },
  { path: RESOURCE_ROOT + 'agentstoz-api-sidecar', identifier: MACOS_RUNTIME_PRODUCTION_API_SIDECAR_IDENTIFIER },
  { path: RESOURCE_ROOT + 'agentstoz-use-mcp', identifier: MACOS_RUNTIME_PRODUCTION_USE_MCP_IDENTIFIER },
  { path: RESOURCE_ROOT + 'agentstoz-agent-runtime-guard', identifier: MACOS_RUNTIME_PRODUCTION_GUARD_IDENTIFIER },
  { path: RESOURCE_ROOT + 'agentstoz-codex-accessibility-helper', identifier: MACOS_BASE_CODEX_ACCESSIBILITY_HELPER_IDENTIFIER },
  { path: RESOURCE_ROOT + 'agentstoz-api-sidecar-phone-audio', identifier: MACOS_PHONE_AUDIO_IDENTIFIER },
  { path: RESOURCE_ROOT + 'agentstoz-kmsg', identifier: MACOS_BASE_KMSG_IDENTIFIER },
  { path: 'Contents/MacOS/app', identifier: MACOS_RUNTIME_BROKER_APP_IDENTIFIER },
].map(code => Object.freeze(code)));
// Deliberately exact: a new template or native executable needs a reviewed policy change.
export const MACOS_BASE_REQUIRED_FILES = Object.freeze([
  ...MACOS_BASE_CODE.map(code => code.path),
  MACOS_BASE_SCREEN_HELPER.executablePath,
  ...['Info.plist', 'embedded.provisionprofile', '_CodeSignature/CodeResources']
    .map(path => `${MACOS_BASE_SCREEN_HELPER.path}/Contents/${path}`),
  'Contents/Info.plist', 'Contents/Resources/icon.icns',
  RESOURCE_ROOT + 'windows-process-supervisor.ps1',
  RESOURCE_ROOT + 'agentstoz-kmsg.LICENSE',
  RESOURCE_ROOT + 'agentstoz-api-sidecar-control-link.LICENSE',
  RESOURCE_ROOT + 'templates/tester-agent/agentstoz-maintainer.py',
  ...['memory-status', 'memory-start', 'memory-stop', 'project-start', 'memory-unlink',
    'project-from-memory', 'project-clone', 'memory-link', 'remember-session', 'hermes-open', 'memory-sync']
    .map(name => `${RESOURCE_ROOT}templates/hermes/${name}/SKILL.md`),
  RESOURCE_ROOT + 'templates/hermes-plugin/agentstoz-memory-menu/__init__.py',
  RESOURCE_ROOT + 'templates/hermes-plugin/agentstoz-memory-menu/plugin.yaml',
]);
const OPTIONAL_FILES = ['Contents/_CodeSignature/CodeResources', 'Contents/PkgInfo'];

function canonicalPath(path: string): boolean {
  return isAbsolute(path) && resolve(path) === path && !/[\u0000-\u001F\u007F]/u.test(path);
}

/** No fixture, privileged helper, symlink, wildcard resource or extra Mach-O can be sealed. */
export function inspectMacOSBaseBundle(app: string): readonly string[] {
  if (!canonicalPath(app) || !app.endsWith('/AgentsToZ_byCS.app')
    || realpathSync(app) !== app || !lstatSync(app).isDirectory()) throw new Error('base bundle root rejected');
  const allowed = new Set([...MACOS_BASE_REQUIRED_FILES, ...OPTIONAL_FILES]);
  const found: string[] = [];
  let totalBytes = 0;
  function walk(relative: string): void {
    const entries = readdirSync(join(app, relative), { withFileTypes: true });
    if (entries.length > 64) throw new Error('base bundle inventory limit exceeded');
    for (const entry of entries) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      const full = join(app, path);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink() || realpathSync(full) !== full) throw new Error('base bundle link rejected');
      if (stat.isDirectory()) {
        if (![...allowed].some(file => file.startsWith(path + '/'))) throw new Error('base bundle directory rejected');
        walk(path);
      } else {
        if (!stat.isFile() || !allowed.has(path) || stat.size > 512 * 1024 * 1024) throw new Error('base bundle file rejected');
        totalBytes += stat.size;
        if (totalBytes > 2 * 1024 * 1024 * 1024) throw new Error('base bundle size rejected');
        found.push(path);
      }
    }
  }
  walk('');
  if (MACOS_BASE_REQUIRED_FILES.some(path => !found.includes(path))) throw new Error('base bundle file missing');
  for (const path of [...MACOS_BASE_CODE.map(code => code.path), MACOS_BASE_SCREEN_HELPER.executablePath]) {
    const fd = openSync(join(app, path), 'r');
    try {
      const header = Buffer.alloc(8);
      if (readSync(fd, header, 0, 8, 0) !== 8 || header.readUInt32LE(0) !== 0xfeedfacf
        || header.readUInt32LE(4) !== 0x0100000c) throw new Error('base executable requires thin arm64 Mach-O');
    } finally { closeSync(fd); }
  }
  return Object.freeze(found.sort());
}

export interface MacOSBaseSigningCommand {
  readonly operation: 'sign' | 'verify' | 'inspect';
  readonly code: typeof MACOS_BASE_CODE[number] | typeof MACOS_BASE_SCREEN_HELPER;
  readonly entitlements: 'apiSidecar' | 'empty' | 'app' | 'preservedScreen';
  readonly args: readonly string[];
}

export interface MacOSBaseEntitlements {
  readonly apiSidecar: string;
  readonly app: string;
  readonly empty: string;
}

export function planMacOSBaseAppSigning(identity: Readonly<MacOSRuntimeProductionBuildIdentityResolution>, app: string, entitlements: Readonly<MacOSBaseEntitlements>): readonly MacOSBaseSigningCommand[] {
  if (!validMacOSRuntimeProductionIdentity(identity)) throw new Error('base signing identity rejected');
  if (!canonicalPath(app) || !app.endsWith('/AgentsToZ_byCS.app')
    || !canonicalPath(entitlements.apiSidecar) || !canonicalPath(entitlements.empty) || !canonicalPath(entitlements.app)
    || new Set([entitlements.apiSidecar, entitlements.empty, entitlements.app]).size !== 3
    || [entitlements.apiSidecar, entitlements.empty, entitlements.app].some(path => path === app || path.startsWith(app + '/'))) {
    throw new Error('base signing path rejected');
  }
  const key = identity.identity!;
  const screenRequirement = '=anchor apple generic'
    + ` and certificate 1[field.${MACOS_RUNTIME_BROKER_DEVELOPER_ID_ISSUER_OID}] exists`
    + ` and certificate leaf[field.${MACOS_RUNTIME_BROKER_DEVELOPER_ID_APPLICATION_OID}] exists`
    + ` and certificate leaf[subject.OU] = "${MACOS_BASE_SCREEN_HELPER.teamIdentifier}"`
    + ` and identifier "${MACOS_BASE_SCREEN_HELPER.identifier}"`;
  const screenCommands: MacOSBaseSigningCommand[] = [
    { operation: 'verify', code: MACOS_BASE_SCREEN_HELPER, entitlements: 'preservedScreen',
      args: ['--verify', '--deep', '--strict', '--all-architectures', '-R', screenRequirement, join(app, MACOS_BASE_SCREEN_HELPER.path)] },
    { operation: 'inspect', code: MACOS_BASE_SCREEN_HELPER, entitlements: 'preservedScreen',
      args: ['--display', '--verbose=4', '--entitlements', '-', '--xml', join(app, MACOS_BASE_SCREEN_HELPER.path)] },
  ];
  return Object.freeze(MACOS_BASE_CODE.flatMap(code => {
    const target = code.path === 'Contents/MacOS/app' ? app : join(app, code.path);
    const entitlementKind = code.path === RESOURCE_ROOT + 'agentstoz-api-sidecar' ? 'apiSidecar' : code.path === 'Contents/MacOS/app' ? 'app' : 'empty';
    const entitlementPath = entitlements[entitlementKind];
    const requirement = '=anchor apple generic'
      + ` and certificate 1[field.${MACOS_RUNTIME_BROKER_DEVELOPER_ID_ISSUER_OID}] exists`
      + ` and certificate leaf[field.${MACOS_RUNTIME_BROKER_DEVELOPER_ID_APPLICATION_OID}] exists`
      + ` and certificate leaf[subject.OU] = "${key.teamIdentifier}" and identifier "${code.identifier}"`;
    return [
      ...(target === app ? screenCommands : []),
      { operation: 'sign' as const, code, entitlements: entitlementKind, args: ['--force', '--sign', key.certificateFingerprint, '--options', 'runtime', '--timestamp', '--identifier', code.identifier, '--entitlements', entitlementPath, target] },
      { operation: 'verify' as const, code, entitlements: entitlementKind, args: ['--verify', '--strict', '--all-architectures', ...(target === app ? ['--deep'] : []), '-R', requirement, target] },
      { operation: 'inspect' as const, code, entitlements: entitlementKind, args: ['--display', '--verbose=4', '--entitlements', '-', '--xml', target] },
    ].map(command => Object.freeze({ ...command, args: Object.freeze(command.args) })) as MacOSBaseSigningCommand[];
  }));
}

/**
 * Whether the preserved Screen is a runtime community build (Phase 1 D4), read from its own signed Info.plist: the marker exactly
 * "runtime" and no seal. Anything else, including a plist that cannot be read, keeps the single-group rule, so an unreadable
 * plist can never widen what the Screen may hold.
 */
export function macOSBaseScreenRuntimeCommunity(app: string,
  readInfo: (path: string) => unknown = path => {
    const read = Bun.spawnSync(['/usr/bin/plutil', '-convert', 'json', '-o', '-', path], { stdout: 'pipe', stderr: 'pipe' });
    if (read.exitCode !== 0) return undefined;
    try { return JSON.parse(read.stdout.toString()); } catch { return undefined; }
  }): boolean {
  const path = join(app, MACOS_BASE_SCREEN_HELPER.path, 'Contents/Info.plist');
  try { const stat = lstatSync(path); if (!stat.isFile() || stat.size > 1_048_576) return false; } catch { return false; }
  const info = readInfo(path);
  if (!info || typeof info !== 'object' || Array.isArray(info)) return false;
  return (info as Record<string, unknown>)[COMMUNITY_RUNTIME_TRUST_INFO_KEY] === 'runtime' && !Object.hasOwn(info, COMMUNITY_CONFIG_INFO_KEY);
}

/** `screenRuntime`: the preserved Screen's marker (macOSBaseScreenRuntimeCommunity) — exactly own then shared group, else one. */
export function verifyMacOSBaseSignatureInspection(output: string, app: string, code: MacOSBaseSigningCommand['code'], identity: Readonly<MacOSRuntimeProductionBuildIdentityResolution>,
  screenRuntime = false): void {
  const lines = output.split(/\r?\n/u);
  const exact = (prefix: string): string => {
    const values = lines.filter(line => line.startsWith(prefix));
    if (values.length !== 1) throw new Error('base signature inspection rejected');
    return values[0]!.slice(prefix.length);
  };
  const key = identity.identity!;
  const isApp = code.path === 'Contents/MacOS/app';
  const isScreen = code.path === MACOS_BASE_SCREEN_HELPER.path;
  const flags = /(?:^|\s)flags=0x([0-9a-f]+)(?:\([^\r\n]*\))?(?:\s|$)/iu.exec(exact('CodeDirectory '));
  const flagValue = flags ? BigInt('0x' + flags[1]) : 0n;
  const authorities = lines.filter(line => line.startsWith('Authority=')).map(line => line.slice(10));
  const timestamp = exact('Timestamp=');
  const signature = lines.filter(line => /^Signature(?:=| )/u.test(line));
  const plists = [...output.matchAll(/<plist\b[^>]*>([\s\S]*?)<\/plist>/gu)];
  const entitlementBody = plists.length === 1 ? plists[0]![1]!.trim() : '';
  const apiSidecar = code.path === RESOURCE_ROOT + 'agentstoz-api-sidecar';
  const screenApplicationId = `${MACOS_BASE_SCREEN_HELPER.teamIdentifier}.${MACOS_BASE_SCREEN_HELPER.identifier}`;
  const screenGrants = [
    `<key>com.apple.application-identifier</key>\\s*<string>${screenApplicationId}</string>`.replaceAll('.', '\\.'),
    `<key>com.apple.developer.team-identifier</key>\\s*<string>${MACOS_BASE_SCREEN_HELPER.teamIdentifier}</string>`.replaceAll('.', '\\.'),
    communityKeychainAccessGroupsPattern(screenApplicationId, screenRuntime),
  ];
  let screenBody = /^<dict>[\s\S]*<\/dict>$/u.test(entitlementBody) ? entitlementBody.slice(6, -7) : 'invalid';
  for (const grant of screenGrants) {
    const pattern = new RegExp(grant, 'gu');
    if ([...screenBody.matchAll(pattern)].length !== 1) { screenBody = 'invalid'; break; }
    screenBody = screenBody.replace(pattern, '');
  }
  const entitlementsValid = isScreen ? screenBody.trim() === '' : apiSidecar
    ? /^<dict>\s*<key>com\.apple\.security\.cs\.allow-jit<\/key>\s*<true\s*\/>\s*<\/dict>$/u.test(entitlementBody)
    : isApp ? /^<dict>\s*<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\s*\/>\s*<\/dict>$/u.test(entitlementBody)
    : /^(?:<dict\s*\/\s*>|<dict>\s*<\/dict>)$/u.test(entitlementBody);
  // The compiled Bun computation/SQLite/file probe passes without exceptions.
  // Full sidecar and app runtime smoke remains a separate release gate. Only
  // the API sidecar's Bun FFI may use JIT; GUI alone gets microphone capture.
  // Inherited debug/broker grants still fail.
  const authorityValid = isScreen
    ? authorities.length === 3 && /^Developer ID Application: [^\u0000-\u001F\u007F]{1,300} \(DA8QKAQ2C9\)$/u.test(authorities[0]!)
      && authorities[1] === 'Developer ID Certification Authority' && authorities[2] === 'Apple Root CA'
    : authorities.join('\n') === [key.commonName, 'Developer ID Certification Authority', 'Apple Root CA'].join('\n');
  if (exact('Executable=') !== join(app, isScreen ? MACOS_BASE_SCREEN_HELPER.executablePath : code.path) || exact('Identifier=') !== code.identifier
    || exact('Format=') !== `${isApp || isScreen ? 'app bundle with ' : ''}Mach-O thin (arm64)`
    || exact('TeamIdentifier=') !== (isScreen ? MACOS_BASE_SCREEN_HELPER.teamIdentifier : key.teamIdentifier) || exact('Hash type=') !== 'sha256 size=32'
    || !/^[0-9a-f]{64}$/u.test(exact('CandidateCDHashFull sha256='))
    || signature.length !== 1 || !/^Signature size=[1-9][0-9]*$/u.test(signature[0]!)
    || !authorityValid
    || (flagValue & 0x10000n) === 0n || (flagValue & 2n) !== 0n
    || !timestamp || /^(?:none|not set)$/iu.test(timestamp)
    || !entitlementsValid) {
    throw new Error('base signature inspection rejected');
  }
}

export async function signMacOSBaseApp(identity: Readonly<MacOSRuntimeProductionBuildIdentityResolution>, app: string, entitlements: Readonly<MacOSBaseEntitlements>,
  dependencies: MacOSRuntimeProductionAppSigningExecutorDependencies = { runCodesign: runMacOSAppCodesign }) {
  const commands = planMacOSBaseAppSigning(identity, app, entitlements);
  inspectMacOSBaseBundle(app);
  const screenRuntime = macOSBaseScreenRuntimeCommunity(app);
  for (const command of commands) {
    if (command.operation === 'sign') {
      inspectMacOSBaseBundle(app);
      if (command.entitlements === 'preservedScreen') throw new Error('base Screen signature must be preserved');
      const entitlementPath = entitlements[command.entitlements];
      const expected = command.entitlements === 'apiSidecar'
        ? MACOS_BASE_API_SIDECAR_ENTITLEMENTS
        : command.entitlements === 'app' ? MACOS_BASE_APP_ENTITLEMENTS : MACOS_BASE_EMPTY_ENTITLEMENTS;
      if (realpathSync(entitlementPath) !== entitlementPath || !lstatSync(entitlementPath).isFile()
        || readFileSync(entitlementPath, 'utf8') !== expected) throw new Error('base entitlements rejected');
    }
    const result = await dependencies.runCodesign(command.args, {
      timeoutMs: 20_000, maxOutputBytes: 64 * 1024, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
    });
    const output = `${result.stdout}\n${result.stderr}`;
    if (result.exitCode !== 0 || result.timedOut || result.outputTruncated || output.includes('\0')
      || Buffer.byteLength(output) > 64 * 1024) throw new Error(`base ${command.operation} failed`);
    if (command.operation === 'inspect') verifyMacOSBaseSignatureInspection(output, app, command.code, identity, screenRuntime);
  }
  const files = inspectMacOSBaseBundle(app);
  const digest = createHash('sha256');
  for (const path of files) {
    const fileHash = createHash('sha256');
    for await (const chunk of createReadStream(join(app, path))) fileHash.update(chunk);
    digest.update(JSON.stringify([path, fileHash.digest('hex')]) + '\n');
  }
  return Object.freeze({ schemaVersion: 1, mode: 'developer-id-base', result: 'signed-awaiting-notarization',
    appSigned: true, nestedCodeSigned: MACOS_BASE_CODE.length - 1, screenHelperPreserved: true, bundleDigest: digest.digest('hex'),
    enhancedRuntimeEnabled: false, notarized: false, installed: false, ready: false } as const);
}
