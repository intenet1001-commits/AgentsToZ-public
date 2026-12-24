import {lstatSync, realpathSync, existsSync} from 'node:fs';
import {resolve, join, sep} from 'node:path';
import {screenPushEndpoint} from '../../../scripts/screenPushEndpoint';

export const IOS_BUNDLE_ID = 'com.intenet.agentstoz.mobile';
/** The bundles a TestFlight archive is made for: the App Store record and the TestFlight-only record. */
export const IOS_TESTFLIGHT_BUNDLE_IDS: readonly string[] = [IOS_BUNDLE_ID, `${IOS_BUNDLE_ID}.testflight`];
export interface ArchiveFacts {
  applicationPath: string;
  archiveVersion: unknown;
  archiveBundleId: unknown;
  archiveMarketingVersion: unknown;
  archiveBuildNumber: unknown;
  bundleId: unknown;
  marketingVersion: unknown;
  buildNumber: unknown;
  executable: unknown;
  packageType: unknown;
  platform: unknown;
  supportedPlatforms: unknown;
  minimumOS: unknown;
  sdkName: unknown;
  hasIconName: boolean;
  hasCompiledAssets: boolean;
  hasPrivacyManifest: boolean;
  encryptionDeclaration: unknown;
  hasEmbeddedProvision: boolean;
  executablePresent: boolean;
  architectures: string[];
  binaryPlatform: string;
  signature: 'unsigned' | 'signed' | 'unknown';
}

/** The device-archive checks every archive shares; bundle identity and signing are checked by each purpose. */
function deviceArchiveFailures(facts: ArchiveFacts): string[] {
  const failures: string[] = [];
  if(facts.archiveVersion !== 2) failures.push('ARCHIVE_FORMAT_UNEXPECTED');
  if(typeof facts.marketingVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(facts.marketingVersion)
    || facts.archiveMarketingVersion !== facts.marketingVersion) failures.push('MARKETING_VERSION_INVALID');
  if(typeof facts.buildNumber !== 'string' || !/^\d+(\.\d+){0,2}$/.test(facts.buildNumber)
    || facts.archiveBuildNumber !== facts.buildNumber) failures.push('BUILD_NUMBER_INVALID');
  if(facts.platform !== 'iphoneos' || !Array.isArray(facts.supportedPlatforms)
    || facts.supportedPlatforms.length !== 1 || facts.supportedPlatforms[0] !== 'iPhoneOS') failures.push('DEVICE_ARCHIVE_REQUIRED');
  if(facts.architectures.length !== 1 || facts.architectures[0] !== 'arm64' || facts.binaryPlatform !== 'IOS') failures.push('DEVICE_EXECUTABLE_REQUIRED');
  if(facts.packageType !== 'APPL' || typeof facts.executable !== 'string'
    || !/^[A-Za-z0-9_-]+$/.test(facts.executable) || !facts.executablePresent) failures.push('APP_EXECUTABLE_MISSING');
  if(typeof facts.sdkName !== 'string' || !/^iphoneos\d+(\.\d+)*$/.test(facts.sdkName)) failures.push('IPHONE_SDK_UNVERIFIED');
  if(typeof facts.minimumOS !== 'string' || !/^\d+(\.\d+)*$/.test(facts.minimumOS)) failures.push('MINIMUM_OS_UNVERIFIED');
  return failures;
}

export function assessUnsignedArchive(facts: ArchiveFacts, expectedBuildNumber?: number) {
  const failures = deviceArchiveFailures(facts);
  if(facts.bundleId !== IOS_BUNDLE_ID || facts.archiveBundleId !== facts.bundleId) failures.splice(facts.archiveVersion !== 2 ? 1 : 0, 0, 'BUNDLE_ID_MISMATCH');
  if(facts.signature !== 'unsigned') failures.push('EXPECTED_UNSIGNED_ARCHIVE');
  if(facts.hasEmbeddedProvision) failures.push('UNEXPECTED_PROVISIONING_PROFILE');
  if(expectedBuildNumber !== undefined && (facts.buildNumber !== String(expectedBuildNumber)
    || facts.marketingVersion !== `${expectedBuildNumber}.0.0`)) failures.push('SHARED_BUILD_NUMBER_MISMATCH');
  const releaseGates = [
    'UNSIGNED_NOT_INSTALLABLE_OR_DISTRIBUTABLE',
    'APPLE_TEAM_AND_DISTRIBUTION_SIGNING_NOT_VERIFIED',
    'APP_STORE_CONNECT_RECORD_AND_UNIQUE_BUILD_NOT_VERIFIED',
    'PHYSICAL_IPHONE_PERMISSIONS_AND_INSTALL_NOT_VERIFIED',
    'PRIVACY_POLICY_URL_AND_APP_ACCESS_NOT_VERIFIED',
    'APP_PRIVACY_AND_ENCRYPTION_CLASSIFICATION_NOT_APPROVED',
    'EXTERNAL_BETA_REVIEW_ACCESS_NOT_PREPARED',
  ];
  if(!facts.hasIconName || !facts.hasCompiledAssets) releaseGates.push('APP_ICON_ASSET_MISSING');
  if(!facts.hasPrivacyManifest) releaseGates.push('REQUIRED_REASON_API_MANIFEST_ASSESSMENT_PENDING');
  if(facts.encryptionDeclaration === null || facts.encryptionDeclaration === undefined) releaseGates.push('EXPORT_COMPLIANCE_DECLARATION_UNSET');
  return {
    purpose: 'unsigned-device-archive-rehearsal' as const,
    archiveValid: failures.length === 0, installable: false, testFlightReady: false, distributable: false,
    failures, releaseGates, facts,
  };
}

export interface TestFlightArchiveFacts extends ArchiveFacts {
  /** The app's signed entitlements (`codesign --display --entitlements - --xml`), or null when they could not be read. */
  entitlements: Record<string, unknown> | null;
  /** The app Info.plist's `AgentsToZScreenPushURL`, resolved from `AGENTSTOZ_SCREEN_PUSH_URL` at build time. */
  screenPushURL: unknown;
  runtimeCommunity?: unknown;
  communityWorkroomPush?: unknown;
  hasCommunitySealOrQA?: boolean;
}

/**
 * The gate a TestFlight archive must pass before it is exported or uploaded. Without the `aps-environment`
 * entitlement the phone never gets a device token. Legacy builds need their signed relay URL.
 * The public runtime build must carry its scoped Workroom push capability and resolve the relay from enrollment.
 * Device delivery is checked separately for both paths.
 */
export function assessTestFlightArchive(facts: TestFlightArchiveFacts) {
  const failures = deviceArchiveFailures(facts);
  const bundle = typeof facts.bundleId === 'string' ? facts.bundleId : '';
  if(!IOS_TESTFLIGHT_BUNDLE_IDS.includes(bundle) || facts.archiveBundleId !== facts.bundleId) failures.push('BUNDLE_ID_MISMATCH');
  if(facts.signature !== 'signed') failures.push('SIGNED_ARCHIVE_REQUIRED');
  if(!facts.hasEmbeddedProvision) failures.push('PROVISIONING_PROFILE_MISSING');
  const entitlements = facts.entitlements;
  if(!entitlements) failures.push('ENTITLEMENTS_UNREADABLE');
  const aps = entitlements?.['aps-environment'];
  if(aps !== 'development' && aps !== 'production') failures.push('PUSH_ENTITLEMENT_MISSING');
  if(entitlements && JSON.stringify(entitlements['com.apple.security.application-groups']) !== JSON.stringify([`group.${bundle}`])) failures.push('APP_GROUP_ENTITLEMENT_MISMATCH');
  const url = typeof facts.screenPushURL === 'string' ? facts.screenPushURL.trim() : '';
  const runtime = facts.runtimeCommunity === 'runtime' || facts.communityWorkroomPush != null;
  if(runtime){
    if(bundle !== IOS_BUNDLE_ID || facts.runtimeCommunity !== 'runtime' || facts.communityWorkroomPush !== true ||
        facts.hasCommunitySealOrQA || facts.screenPushURL !== '') failures.push('RUNTIME_WORKROOM_PUSH_INVALID');
  }else if(!url) failures.push('SCREEN_PUSH_URL_MISSING');
  else {
    let endpoint: string | null = null;
    try { endpoint = screenPushEndpoint(url); } catch { endpoint = null; }
    if(endpoint !== facts.screenPushURL) failures.push('SCREEN_PUSH_URL_INVALID');
  }
  return {
    purpose: 'testflight-archive-push-gate' as const,
    archiveValid: failures.length === 0, pushMode: runtime ? 'runtime-community' : 'sealed-relay',
    pushEnvironment: aps === 'development' || aps === 'production' ? aps : null,
    // Passing this gate is required, not sufficient: the account, the upload and a real phone are separate steps.
    testFlightReady: false, distributable: false,
    failures,
    releaseGates: ['APP_STORE_CONNECT_RECORD_AND_UNIQUE_BUILD_NOT_VERIFIED', 'APNS_DELIVERY_NOT_VERIFIED', 'PHYSICAL_IPHONE_PERMISSIONS_AND_INSTALL_NOT_VERIFIED'],
    facts,
  };
}

/** Rehearsal has no account, provisioning-update, export, upload or installation flags. */
export function unsignedArchiveArguments(project: string, archive: string, derived: string, buildNumber: number): string[] {
  if(!Number.isSafeInteger(buildNumber) || buildNumber < 1) throw Error('SHARED_BUILD_NUMBER_INVALID');
  return ['xcodebuild','-project',project,'-scheme','AgentsToZMobile','-configuration','Release',
    '-destination','generic/platform=iOS','-archivePath',archive,'-derivedDataPath',derived,
    'CODE_SIGNING_ALLOWED=NO','CODE_SIGNING_REQUIRED=NO','CODE_SIGN_IDENTITY=',
    `CURRENT_PROJECT_VERSION=${buildNumber}`,`MARKETING_VERSION=${buildNumber}.0.0`,'archive'];
}

function regular(path: string) { return lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink(); }
function directory(path: string) { return lstatSync(path).isDirectory() && !lstatSync(path).isSymbolicLink(); }
export function archiveApplicationPath(archive: string, applicationPath: unknown): string {
  if(typeof applicationPath !== 'string' || !/^Applications\/[A-Za-z0-9_-]+\.app$/.test(applicationPath)) throw Error('ARCHIVE_APPLICATION_PATH_INVALID');
  const products = join(archive,'Products');
  const app = join(products,applicationPath);
  if(!directory(products) || !directory(join(products,'Applications')) || !directory(app)
    || !realpathSync(app).startsWith(realpathSync(products)+sep)) throw Error('ARCHIVE_APPLICATION_PATH_UNSAFE');
  return app;
}

function metadata(path: string, kind: 'archive' | 'app'): Record<string,unknown> {
  if(!regular(path)) throw Error('ARCHIVE_PLIST_UNSAFE');
  // Apple's binary archive plist may contain dates; Python's standard plistlib
  // reads that format without relying on third-party plist packages or credentials.
  const script = `import json,plistlib,sys\np=plistlib.load(open(sys.argv[1],'rb'))\na=p.get('ApplicationProperties',{})\nif sys.argv[2]=='archive':\n r={'applicationPath':a.get('ApplicationPath'),'archiveVersion':p.get('ArchiveVersion'),'archiveBundleId':a.get('CFBundleIdentifier'),'archiveMarketingVersion':a.get('CFBundleShortVersionString'),'archiveBuildNumber':a.get('CFBundleVersion')}\nelse:\n i=p.get('CFBundleIcons',{}).get('CFBundlePrimaryIcon',{})\n r={'bundleId':p.get('CFBundleIdentifier'),'marketingVersion':p.get('CFBundleShortVersionString'),'buildNumber':p.get('CFBundleVersion'),'executable':p.get('CFBundleExecutable'),'packageType':p.get('CFBundlePackageType'),'platform':p.get('DTPlatformName'),'supportedPlatforms':p.get('CFBundleSupportedPlatforms'),'minimumOS':p.get('MinimumOSVersion'),'sdkName':p.get('DTSDKName'),'hasIconName':bool(i.get('CFBundleIconName')),'encryptionDeclaration':p.get('ITSAppUsesNonExemptEncryption'),'screenPushURL':p.get('AgentsToZScreenPushURL'),'runtimeCommunity':p.get('AgentsToZCommunityTrustV1'),'communityWorkroomPush':p.get('AgentsToZCommunityWorkroomPush'),'hasCommunitySealOrQA':any(k in p for k in ('AgentsToZCommunityConfigurationV1','AgentsToZScreenCommunityQA','AgentsToZCommunityQA'))}\nprint(json.dumps(r))`;
  const child = Bun.spawnSync(['python3','-c',script,path,kind],{stdout:'pipe',stderr:'pipe',timeout:10_000});
  if(child.exitCode !== 0) throw Error('ARCHIVE_PLIST_INVALID');
  try { return JSON.parse(new TextDecoder().decode(child.stdout)); } catch { throw Error('ARCHIVE_PLIST_INVALID'); }
}

function archiveFacts(archivePath: string): {app: string; facts: ArchiveFacts & Pick<TestFlightArchiveFacts, 'runtimeCommunity' | 'communityWorkroomPush' | 'hasCommunitySealOrQA'> & {screenPushURL?: unknown}} {
  const archive = resolve(archivePath);
  if(!archive.endsWith('.xcarchive') || !directory(archive)) throw Error('ARCHIVE_DIRECTORY_INVALID');
  const archiveInfo = metadata(join(archive,'Info.plist'),'archive');
  const app = archiveApplicationPath(archive,archiveInfo.applicationPath);
  const appInfo = metadata(join(app,'Info.plist'),'app');
  const executable = typeof appInfo.executable === 'string' && /^[A-Za-z0-9_-]+$/.test(appInfo.executable) ? join(app,appInfo.executable) : '';
  const executablePresent=Boolean(executable && existsSync(executable) && regular(executable));
  const arch=executablePresent?Bun.spawnSync(['xcrun','lipo','-archs',executable],{stdout:'pipe',stderr:'ignore',timeout:10_000}):null;
  const build=executablePresent?Bun.spawnSync(['xcrun','vtool','-show-build',executable],{stdout:'pipe',stderr:'ignore',timeout:10_000}):null;
  const architectures=arch?.exitCode===0?new TextDecoder().decode(arch.stdout).trim().split(/\s+/):[];
  const buildText=build?.exitCode===0?new TextDecoder().decode(build.stdout):'';
  const binaryPlatform=buildText.match(/\bplatform\s+(\w+)/)?.[1]??'unknown';
  const signing = Bun.spawnSync(['/usr/bin/codesign','--display','--verbose=2',app],{stdout:'pipe',stderr:'pipe',timeout:10_000,env:{...process.env,LC_ALL:'C'}});
  const signText = new TextDecoder().decode(signing.stderr);
  const signature = signing.exitCode === 0 ? 'signed' : /code object is not signed at all/.test(signText) ? 'unsigned' : 'unknown';
  const facts = {...archiveInfo,...appInfo,
    hasCompiledAssets:existsSync(join(app,'Assets.car')) && regular(join(app,'Assets.car')),
    hasPrivacyManifest:existsSync(join(app,'PrivacyInfo.xcprivacy')) && regular(join(app,'PrivacyInfo.xcprivacy')),
    hasEmbeddedProvision:existsSync(join(app,'embedded.mobileprovision')),
    executablePresent, architectures, binaryPlatform, signature,
  } as ArchiveFacts & Pick<TestFlightArchiveFacts, 'runtimeCommunity' | 'communityWorkroomPush' | 'hasCommunitySealOrQA'> & {screenPushURL?: unknown};
  return {app, facts};
}

export function inspectUnsignedArchive(archivePath: string, expectedBuildNumber?: number) {
  return assessUnsignedArchive(archiveFacts(archivePath).facts,expectedBuildNumber);
}

/** The signed app's entitlements, from its public signature only; null when there is no single readable plist. */
export function parseSignedEntitlements(xml: string): Record<string, unknown> | null {
  if(Buffer.byteLength(xml) > 1_048_576) return null;
  const matches = [...xml.matchAll(/<plist\b[^>]*>[\s\S]*?<\/plist>/g)];
  if(matches.length !== 1) return null;
  const parsed = Bun.spawnSync(['/usr/bin/plutil','-convert','json','-o','-','--','-'],{stdin:Buffer.from(matches[0]![0]),stdout:'pipe',stderr:'pipe',timeout:10_000});
  if(parsed.exitCode !== 0) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(parsed.stdout));
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

/** Reads a signed archive without changing it: no signing, account, export, upload or device action. */
export function inspectTestFlightArchive(archivePath: string) {
  const {app, facts} = archiveFacts(archivePath);
  const shown = Bun.spawnSync(['/usr/bin/codesign','--display','--entitlements','-','--xml',app],{stdout:'pipe',stderr:'pipe',timeout:10_000,env:{...process.env,LC_ALL:'C'}});
  const entitlements = shown.exitCode === 0 ? parseSignedEntitlements(new TextDecoder().decode(shown.stdout)) : null;
  return assessTestFlightArchive({...facts, entitlements, screenPushURL: facts.screenPushURL});
}

export function sourceProvenance(root: string) {
  const head = Bun.spawnSync(['git','rev-parse','HEAD'],{cwd:root,stdout:'pipe',stderr:'ignore'});
  const status = Bun.spawnSync(['git','status','--porcelain','--','mobile/ios'],{cwd:root,stdout:'pipe',stderr:'ignore'});
  return {head:head.exitCode===0?new TextDecoder().decode(head.stdout).trim():null,
    iosSourceDirty:status.exitCode===0?status.stdout.length>0:null,
    officialRelease:false};
}
