/**
 * Windows 빌드 래퍼 — 명시된 CARGO_TARGET_DIR을 존중하고, 없으면
 * %USERPROFILE%\cargo-targets\portmanager 를 사용한다.
 *
 * 이유: 프로젝트가 C:\Windows\System32\ 하위 경로에 있을 때, makensis.exe가
 * System32 아래 파일 읽기를 Windows OS 레벨에서 차단당함(os error 2/5).
 * target dir을 System32 밖으로 빼서 NSIS 번들링이 성공하도록 함.
 *
 * 추가 문제: sidecar 리소스 파일도 System32 경로에 있어 NSIS가 읽지 못함.
 * 빌드 전에 최종 Windows 리소스를 스테이징하고 Tauri CLI에 override를 전달한다.
 */
import { $ } from "bun";
import { homedir, tmpdir } from "os";
import { join, resolve } from "path";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { gitRunner, restoreVersionFiles } from "./buildVersion";
import { verifyReleaseSource } from "./releaseSourceGuard";
import { readCommunityBuildConfig, serializeCommunityBuildConfig } from "./scripts/communityBuildConfig";
import { windowsScreenPushEndpoint } from "./scripts/windowsScreenPushBuild";
import { buildSidecars, ownerVocEndpointFromCheckout } from "./build-sidecar";
import {
  assertWindowsOpsReceiverBuildInputs,
  verifyWindowsAuthenticodeFile,
  verifiedWindowsSidecarDigest,
  WINDOWS_AUTHENTICODE_BUILD_RESOURCES,
  WINDOWS_SIGNED_SIDECAR,
  windowsAuthenticodeSignArgs,
  windowsAuthenticodeSigning,
  windowsAuthorityInstallerPin,
  windowsOpsReceiverBuildWarning,
  windowsPackageSignerFailure,
} from "./scripts/windowsAuthenticode";
import { mergeTauriConfig, stageWindowsBundleResources, windowsBundleResources } from "./scripts/windowsResourceStaging";
import {
  findSigntool,
  parseSignatureProbe,
  SIGNATURE_PROBE_SCRIPT,
  signatureProbeEnv,
  signatureProblem,
  signtoolSignArgv,
  tauriWindowsSigningConfig,
  windowsSigningOptions,
} from "./scripts/windowsSigning";

const defaultTargetDir = join(homedir(), "cargo-targets", "portmanager");
const configuredTargetDir = process.env.CARGO_TARGET_DIR?.trim();
const targetDir = configuredTargetDir ? resolve(configuredTargetDir) : defaultTargetDir;
process.env.CARGO_TARGET_DIR = targetDir;

console.log(`[build-win] CARGO_TARGET_DIR=${targetDir}`);

const preflightOpsReceiver = process.argv.includes("--preflight-ops-receiver");
const allowUnpublishedSource = process.argv.includes("--allow-unpublished-source");
const signingArgument = process.argv.indexOf("--authenticode-config");
const signingPath = signingArgument >= 0 ? process.argv[signingArgument + 1] : undefined;
if (signingArgument >= 0 && (!signingPath || signingPath.startsWith('--') || process.argv.lastIndexOf('--authenticode-config') !== signingArgument))
  throw Error('--authenticode-config에는 설정 파일 하나를 지정하세요.');
const storeSigning = windowsSigningOptions(process.argv.slice(2));
if (storeSigning && signingPath) throw Error('--sign-thumbprint and --authenticode-config cannot be combined.');
if (storeSigning && process.platform !== 'win32') throw Error('The Windows certificate store is only available on a Windows host.');
const storeSignTool = storeSigning ? findSigntool() : undefined;
const signing = signingPath ? windowsAuthenticodeSigning(JSON.parse(readFileSync(signingPath, 'utf8'))) : undefined;
delete process.env.AGENTSTOZ_WINDOWS_SIGNED_SIDECAR_SHA256;
if (signing && (process.platform !== 'win32' || ![signing.signer.cmd, signing.signTool].every(path => lstatSync(path).isFile())))
  throw Error('Windows 호스트에 지정한 Authenticode 도구가 필요합니다.');
// Manual CI verification (build-windows.yml purpose=verification) pins the build to the
// dispatched commit instead of the live default HEAD, which may move mid-run.
const verificationSha = process.argv
  .find(argument => argument.startsWith("--verification-sha="))
  ?.slice("--verification-sha=".length);
const releaseSource = verifyReleaseSource({
  allowUnpublishedSource,
  verificationSha,
  runGit(args) {
    const result = Bun.spawnSync(["git", ...args], {
      cwd: import.meta.dir,
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
    };
  },
});
if (releaseSource.verificationSha) {
  console.warn(`[build-win] ⚠️ 검증 빌드: 요청된 커밋 ${releaseSource.verificationSha} 그대로 빌드합니다.`);
  console.warn("[build-win] 검증 빌드 산출물은 공식 설치·배포본으로 취급하지 마세요.");
} else if (releaseSource.unpublishedOverride) {
  console.warn(`[build-win] ⚠️ 미공개 소스 테스트 빌드: ${releaseSource.headSha}`);
  console.warn("[build-win] --allow-unpublished-source 산출물은 공식 설치·배포본으로 취급하지 마세요.");
} else {
  console.log(
    `[build-win] release source verified: ${releaseSource.remote}/${releaseSource.defaultBranch} @ ${releaseSource.headSha}`,
  );
}
// The Windows Viewer and Screen receiver compile the community's public triple in (option_env!
// AGENTSTOZ_COMMUNITY_CONFIG), the same file the Mac build takes as --community-config. Without it both stay closed.
const communityArgument = process.argv.indexOf("--community-config");
if (communityArgument >= 0) {
  const path = process.argv[communityArgument + 1];
  if (!path) throw new Error("--community-config needs an absolute path to the public config json");
  process.env.AGENTSTOZ_COMMUNITY_CONFIG = serializeCommunityBuildConfig(readCommunityBuildConfig(path));
  console.log(`[build-win] community config: ${JSON.parse(process.env.AGENTSTOZ_COMMUNITY_CONFIG).origin}`);
} else {
  delete process.env.AGENTSTOZ_COMMUNITY_CONFIG;
  console.warn("[build-win] ⚠️ --community-config 없음 — Windows Viewer·Screen 수신은 「설치되지 않음」으로 닫힌 채 빌드됩니다.");
}
delete process.env.AGENTSTOZ_WINDOWS_AUTHORITY_INSTALLER_PIN;
const communityAuthorityBuild = {
  communityConfigured: communityArgument >= 0,
  verification: Boolean(releaseSource.verificationSha),
  unpublished: releaseSource.unpublishedOverride,
};
if (preflightOpsReceiver) {
  assertWindowsOpsReceiverBuildInputs(signing, communityAuthorityBuild);
  console.log('[build-win] Windows OPS 수신 빌드 입력 확인 완료. 서명 실행과 설치 후 인증 연결은 별도로 검증합니다.');
  process.exit(0);
}
const authorityInstallerPin = windowsAuthorityInstallerPin(signing, communityAuthorityBuild);
if (authorityInstallerPin) process.env.AGENTSTOZ_WINDOWS_AUTHORITY_INSTALLER_PIN = authorityInstallerPin;
// Not fatal: a community build without the Main publisher pin still installs and talks, but never takes OPS work.
const opsReceiverWarning = windowsOpsReceiverBuildWarning(signing, communityAuthorityBuild, Boolean(storeSigning));
if (opsReceiverWarning) console.warn(opsReceiverWarning);

// The receiver's QR phones need the screen-push relay (option_env! AGENTSTOZ_SCREEN_PUSH_URL), decided as build-macos.ts
// decides the Mac Screen's: --screen-push-url, else the variable; no default; --no-screen-push leaves them out on purpose.
const screenPush = windowsScreenPushEndpoint(process.argv.slice(2), communityArgument >= 0, process.env);
if (screenPush) {
  process.env.AGENTSTOZ_SCREEN_PUSH_URL = screenPush;
  console.log(`[build-win] screen-push relay: ${screenPush}`);
} else {
  delete process.env.AGENTSTOZ_SCREEN_PUSH_URL;
  if (communityArgument >= 0) console.warn("[build-win] ⚠️ --no-screen-push — 이 PC에 QR로 직접 등록한 휴대폰은 쓸 수 없습니다.");
}
process.env.AGENTSTOZ_RELEASE_SOURCE_SHA = releaseSource.headSha;
process.env.AGENTSTOZ_RELEASE_SOURCE_STATUS = releaseSource.unpublishedOverride ? "unpublished" : "published";

// 버전은 git 기록에서 정해진다(buildVersion.ts) — CI도 같은 번호를 내도록 계산하고(전체 기록 checkout 필요),
// 제자리에 쓴 버전 파일은 끝날 때 되돌린다. 커밋하지 않는다.
const runGit = gitRunner(import.meta.dir);
process.on("exit", () => { restoreVersionFiles(runGit); });
await $`bun update-version.ts`;
const ownerVocEndpoint = signing && communityArgument >= 0 && !releaseSource.unpublishedOverride
  ? ownerVocEndpointFromCheckout(process.env, runGit(["rev-parse", "--path-format=absolute", "--git-common-dir"]).stdout.trim())
  : null;
if (signing?.mainPublisherSha256) {
  await buildSidecars({kind: 'windows-publisher-pinned', publisherSha256: signing.mainPublisherSha256},
    ownerVocEndpoint ? {env: {...process.env, AGENTSTOZ_VOC_ENDPOINT: ownerVocEndpoint}} : {});
} else if (ownerVocEndpoint) {
  console.log("[build-win] 개발자 VOC 수신함을 API 사이드카에 설정합니다.");
  await $`bun run build:sidecar`.env({ ...process.env, AGENTSTOZ_VOC_ENDPOINT: ownerVocEndpoint });
} else {
  await $`bun run build:sidecar`;
}
let sidecarDigest: string | undefined;
let packagePublisher = signing?.mainPublisherSha256;
if (signing) {
  for (const name of WINDOWS_AUTHENTICODE_BUILD_RESOURCES) {
    const path = join(import.meta.dir, 'src-tauri', 'resources', name);
    const file = lstatSync(path);
    if (!file.isFile() || file.nlink !== 1 || file.size === 0) throw Error(`서명할 Windows 런타임 파일이 없습니다 (${name}).`);
    const child = Bun.spawn(windowsAuthenticodeSignArgs(signing.signer, path), { stdout: 'ignore', stderr: 'ignore' });
    if (await child.exited !== 0) throw Error(`Windows 런타임 서명 실패 (${name}).`);
    const publisher = verifyWindowsAuthenticodeFile(signing, path);
    packagePublisher ??= publisher;
    if (publisher !== packagePublisher) throw Error(`Windows 런타임의 서명 인증서가 다릅니다 (${name}).`);
    if (name === WINDOWS_SIGNED_SIDECAR) sidecarDigest = await verifiedWindowsSidecarDigest(signing, path);
  }
} else if (storeSigning && storeSignTool) {
  for (const name of WINDOWS_AUTHENTICODE_BUILD_RESOURCES) {
    const path = join(import.meta.dir, 'src-tauri', 'resources', name);
    const file = lstatSync(path);
    if (!file.isFile() || file.nlink !== 1 || file.size === 0) throw Error(`서명할 Windows 런타임 파일이 없습니다 (${name}).`);
    await $`${signtoolSignArgv(storeSignTool, storeSigning, path)}`.quiet();
  }
}
await $`bun run build`;

// NSIS cannot read resources directly from System32. Apply staging after the
// platform overlay and keep the installer destinations from the effective configuration.
const tauriDir = join(import.meta.dir, "src-tauri");
const baseConfig = JSON.parse(readFileSync(join(tauriDir, "tauri.conf.json"), "utf8"));
const windowsConfig = JSON.parse(readFileSync(join(tauriDir, "tauri.windows.conf.json"), "utf8"));
const needsStaging = /^[A-Za-z]:[\\/]Windows[\\/]System32[\\/]/i.test(import.meta.dir);
let signingDirectory: string | undefined;
let staged: ReturnType<typeof stageWindowsBundleResources> | undefined;
try {
  let installerHooks: string | undefined;
  if (signing) {
    const stagingParent = needsStaging ? join(homedir(), "cargo-targets") : tmpdir();
    mkdirSync(stagingParent, { recursive: true });
    signingDirectory = mkdtempSync(join(stagingParent, "agentstoz-windows-signing-"));
    if (authorityInstallerPin) {
      installerHooks = join(signingDirectory, "community-authority.nsh");
      copyFileSync(join(tauriDir, "nsis", "community-authority.nsh"), installerHooks);
    }
  }
  const options = signing ? { bundle: { windows: {
    signCommand: {
      cmd: process.execPath,
      args: [join(import.meta.dir, "scripts", "windowsAuthenticodePackageSigner.ts"), "%1"],
    },
    ...(signing.mainPublisherSha256 ? {nsis: {
      installMode: 'perMachine',
      ...(installerHooks ? {installerHooks} : {}),
    }} : {}),
  } } } : storeSigning ? JSON.parse(tauriWindowsSigningConfig(storeSigning)) : {};
  if (needsStaging)
    staged = stageWindowsBundleResources(tauriDir, windowsBundleResources(baseConfig, windowsConfig), join(homedir(), "cargo-targets"), options);
  if (staged) console.log(`[build-win] staged ${staged.files.length} Windows resources with original destinations`);
  const resources = join(staged?.mirror ?? tauriDir, 'resources');
  const packagedSidecar = join(resources, WINDOWS_SIGNED_SIDECAR);
  if (signing && await verifiedWindowsSidecarDigest(signing, packagedSidecar) !== sidecarDigest)
    throw Error('패키징할 Windows 사이드카의 지문이 원본과 다릅니다.');
  if (staged && signing) {
    for (const name of WINDOWS_AUTHENTICODE_BUILD_RESOURCES) {
      if (verifyWindowsAuthenticodeFile(signing, join(resources, name)) !== packagePublisher)
        throw Error(`스테이징한 Windows 런타임의 서명 인증서가 다릅니다 (${name}).`);
    }
  }

  const { productName, version, mainBinaryName } = mergeTauriConfig(baseConfig, windowsConfig) as {
    productName: string; version: string; mainBinaryName?: string;
  };
  const release = join(targetDir, 'release');
  const receipt = signingDirectory && join(signingDirectory, 'main-publisher');
  if (sidecarDigest) process.env.AGENTSTOZ_WINDOWS_SIGNED_SIDECAR_SHA256 = sidecarDigest;
  const started = Date.now();
  const override = staged?.configPath ?? (signing || storeSigning ? JSON.stringify(options) : undefined);
  if (signing) {
    if (!override || !receipt || !packagePublisher) throw Error('Windows 패키지 서명 설정을 준비하지 못했습니다.');
    try {
      await $`bunx tauri build --bundles nsis --config ${override}`.env({
        ...process.env,
        AGENTSTOZ_WINDOWS_PACKAGE_SIGNING: JSON.stringify(signing),
        AGENTSTOZ_WINDOWS_PACKAGE_PUBLISHER: packagePublisher,
        AGENTSTOZ_WINDOWS_PACKAGE_MAIN_PATH: join(release, `${mainBinaryName ?? 'app'}.exe`),
        AGENTSTOZ_WINDOWS_PACKAGE_MAIN_RECEIPT: receipt,
      });
    } catch (error) {
      // Tauri prints only "failed to run" for a failing sign command; the signer leaves its reason here.
      const reason = windowsPackageSignerFailure(receipt);
      if (reason) console.error(`[build-win] 패키지 서명 오류:\n${reason}`);
      throw error;
    }
  } else if (override) await $`bunx tauri build --bundles nsis --config ${override}`;
  else await $`bunx tauri build --bundles nsis`;

  if (signing || storeSigning) {
    const nsis = join(release, 'bundle', 'nsis');
    const installers = readdirSync(nsis).filter(name => name.startsWith(`${productName}_${version}_`)
      && name.endsWith('-setup.exe') && lstatSync(join(nsis, name)).mtimeMs >= started);
    if (installers.length !== 1) throw Error('이번 Windows 빌드의 설치본을 정확히 한 개 확인할 수 없습니다.');
    const installer = join(nsis, installers[0]!);
    if (signing) {
      if (!receipt || !lstatSync(receipt, { throwIfNoEntry: false })?.isFile() || readFileSync(receipt, 'utf8') !== packagePublisher)
        throw Error('NSIS에 포함된 Windows 본 앱의 서명 인증서를 확인하지 못했습니다.');
      if (await verifiedWindowsSidecarDigest(signing, packagedSidecar) !== sidecarDigest)
        throw Error('패키징에 사용한 Windows 사이드카의 지문이 본 앱에 포함한 값과 다릅니다.');
      if (verifyWindowsAuthenticodeFile(signing, installer) !== packagePublisher)
        throw Error('Windows 설치본의 서명 인증서가 본 앱과 다릅니다.');
      console.log('[build-win] Windows Authenticode verified for this installer, app and first-party runtime executables.');
    } else if (storeSigning) {
      const files = [...WINDOWS_AUTHENTICODE_BUILD_RESOURCES.map(name => join(resources, name)), installer];
      const probe = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", SIGNATURE_PROBE_SCRIPT], {
        env: signatureProbeEnv(process.env, files), stdout: "pipe", stderr: "pipe",
      });
      const results = parseSignatureProbe(probe.stdout.toString());
      const problems = probe.exitCode !== 0 || results.length !== files.length
        ? [`signature probe failed (exit ${probe.exitCode}): ${probe.stderr.toString().trim()}`]
        : results.map(result => signatureProblem(result, storeSigning)).filter(problem => problem !== null);
      if (problems.length) throw Error(`[build-win] signature check failed:\n${problems.join("\n")}`);
      console.log(`[build-win] signatures verified: ${files.length} files, timestamped`);
      if (results.some(result => result.selfSigned))
        console.warn("[build-win] ⚠️ 자체 서명 인증서 — 개발용입니다. 이 설치 파일을 다른 기기에 배포하지 마세요.");
    }
  }
} finally {
  staged?.dispose();
  if (signingDirectory) rmSync(signingDirectory, { recursive: true, force: true });
}

console.log(`\n✅ 빌드 완료: ${join(targetDir, "release", "bundle", "nsis")}\\*.exe`);
