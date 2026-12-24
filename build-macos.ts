#!/usr/bin/env bun

/**
 * macOS 빌드 래퍼 — CARGO_TARGET_DIR을 $HOME/cargo-targets/portmanager 로 동적 설정.
 *
 * 이유:
 * 1. .cargo/config.toml에 절대경로를 하드코딩하면 다른 맥에서 빌드 실패
 * 2. iCloud Drive (Documents/) 안에 프로젝트가 있으면 ETIMEDOUT 에러 발생
 * 3. $HOME을 동적으로 읽어서 모든 맥에서 동일하게 동작
 *
 * 사용법:
 *   bun build-macos.ts [--dmg]
 *   bun build-macos.ts --dmg  → DMG 번들만 빌드
 *   bun build-macos.ts        → 전체 빌드 (.app + DMG)
 *   bun build-macos.ts --allow-unpublished-source → 미공개 소스 테스트용(공식 설치·배포 금지)
 *   bun build-macos.ts --developer-id → Developer ID 서명 + 공증 + 스테이플 (옵트인, docs/claude/build-release.md)
 *   bun build-macos.ts --developer-id --no-notarize → 서명·검증까지만(공증·스테이플·DMG 없음, 이 Mac의 시험 설치 전용, --dmg와 못 씀).
 *     그 앱은 <target>/release/not-notarized/ 로 옮긴다 — 설치·DMG·내보내기가 읽는 release/bundle/ 에 남기지 않는다.
 *   설치용(--developer-id --community-config)은 AGENTSTOZ_SCREEN_PUSH_URL=<screen-push 함수 URL>(또는 --screen-push-url <URL>)이
 *   있어야 돈다 — 동봉 Screen의 휴대폰 알림 중계다. 일부러 뺄 때만 --no-screen-push.
 *   다른 사람에게 줄 빌드(--developer-id --without-community)는 셸의 AGENTSTOZ_SCREEN_PUSH_URL만으로는 돌지 않는다 —
 *   --screen-push-url <URL> 또는 env -u AGENTSTOZ_SCREEN_PUSH_URL … --no-screen-push 로 정한다.
 *   그 빌드는 VITE_SUPABASE_*·VITE_PORTAL_URL이 환경이나 .env* 파일에 있으면 컴파일 전에 멈춘다(앱이 사용자의 portal.json보다 앞세운다).
 *   주인의 설치용 빌드(--community-config)는 이 검사를 하지 않는다 — 예전 그대로다.
 *   공개 런타임 빌드(--developer-id --with-viewer --runtime-community --with-control --control-profile <path>)는 봉인 대신
 *   AgentsToZCommunityTrustV1=runtime 표식을 넣고, Control·Screen·Viewer에 공용 키체인 그룹을 하나 더 준다(Phase 1).
 *   처음 설치한 사람의 헬프데스크에 쓸 내장 Chromium을 함께 빌드한다(빌드 Mac에 CEF_PATH 필요).
 *   사람의 커뮤니티는 실행 중 Control 창에서 확인한다. --screen-push-url은 받지 않고, 위 Supabase 검사도 똑같이 한다.
 *
 * CARGO_TARGET_DIR는 AGENTSTOZ_CARGO_TARGET_DIR(절대 경로)로 바꿀 수 있다. --developer-id 빌드는 따로 정하지 않으면
 * ~/cargo-targets/portmanager-devid 에 만든다 — 기본 빌드 산출물(설치·DMG 출시 버튼이 집는 곳)을 덮지 않는다.
 */

import { $ } from "bun";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "os";
import { join } from "path";
import { gitRunner, restoreVersionFiles, VERSION_FILES } from "./buildVersion";
import { verifyReleaseSource } from "./releaseSourceGuard";
import { stageMacOSRuntimeDevelopmentBundle } from "./stage-macos-runtime-development-bundle";
import { stageWorkroomBrowserBundle } from "./stageWorkroomBrowserBundle";
import { assertMacosBrowserBuildVariant } from "./src/macosBrowserUpgrade";
import { freshDmgs, macOSBuildSummary, notNotarizedAppPath, parseDeveloperIdNotaryOptions, parseDeveloperIdSignOnlyOption, preflightDeveloperId, resolveMacOSCargoTargetDir, signDeveloperIdWithoutNotarization, signNotarizeAndStaple } from "./src/macOSDeveloperIdBuild";
import {stageViewerControlBundle} from './stageViewerControlBundle';
import {parseControlBundleBuildOptions, stageComputerUseControlBundle} from './stageComputerUseControlBundle';
import {prepareViewerSigningProfile} from './scripts/build-viewer-app';
import {prepareControlSigningProfile} from './scripts/computerUseSigningProfile';
import { assertScreenRuntimeSigningProfile, parseScreenPushBuildOptions, resolveDefaultScreenSigningFingerprint, SCREEN_HELPER_PROFILE_PATH, stageScreenControlBundle } from "./stageScreenControlBundle";
import { assertMacOSDeveloperIdSigningAccess } from "./src/macOSRuntimeProductionCanary";
import { refreshBundledAppDmgs } from "./refreshBundledAppDmgs";
import {parseMainCommunityBuildOptions,sealMainCommunityBuildConfig} from './scripts/mainCommunityBuildConfig';
import { assertNoBakedSupabaseSettings } from "./src/macOSBaseAppPipeline";
import { ownerVocEndpointFromCheckout } from "./build-sidecar";
import { writeMacosReleaseSourceStatus } from "./src/macosBuildProvenance";

const communityOptions=parseMainCommunityBuildOptions(process.argv.slice(2));
// Before anything builds: an installable build whose Screen would ship without the phone-alert relay stops here
// (2026-11-08, 3호's Screen 2525), and so does a --without-community build that would take the relay from this shell
// (2026-11-10). The relay is passed below as decided here: --screen-push-url, else AGENTSTOZ_SCREEN_PUSH_URL.
const screenPushOptions = parseScreenPushBuildOptions(communityOptions.buildArguments, communityOptions.communityConfig !== undefined, process.env);
const {buildArguments:notaryParsedArguments,notaryOptions} = parseDeveloperIdNotaryOptions(screenPushOptions.buildArguments);
// --no-notarize: a Developer ID build signed and verified here for a test install on this Mac; never with --dmg.
const {buildArguments:signOnlyParsedArguments,notarize:notarizeDeveloperId} = parseDeveloperIdSignOnlyOption(notaryParsedArguments, notaryOptions);
// A public --runtime-community build (Phase 1) always carries Control: only Control confirms the person's own community.
const runtimeCommunity = communityOptions.runtimeCommunity === true;
const controlOptions = parseControlBundleBuildOptions(signOnlyParsedArguments, communityOptions.communityConfig !== undefined, runtimeCommunity);
const buildArguments = controlOptions.buildArguments;
const allowedBuildArguments = new Set(["--dmg", "--allow-unpublished-source", "--embedded-browser", "--developer-id", "--with-viewer"]);
const rejectedBuildArguments = buildArguments.filter(value => !allowedBuildArguments.has(value));
if (rejectedBuildArguments.length > 0) {
  console.error(`[build-macos] 지원하지 않는 옵션: ${rejectedBuildArguments.join(", ")}`);
  if (rejectedBuildArguments.includes("--production-runtime")) {
    console.error(
      "[build-macos] production runtime 서명 pipeline은 아직 연결 전입니다. "
      + "ad-hoc 빌드로 대체하지 않습니다.",
    );
  }
  console.error("usage: bun build-macos.ts [--dmg] [--embedded-browser] [--with-viewer] [--with-control --control-profile /absolute/control.provisionprofile | --without-control] [--developer-id [--notary-profile PROFILE [--notary-keychain /absolute/path] | --no-notarize]] [--community-config /absolute/public-config.json | --without-community | --runtime-community] [--screen-push-url https://screen-push-function | --no-screen-push] [--allow-unpublished-source]");
  process.exit(64);
}

const developerId = buildArguments.includes("--developer-id");
const withViewer = buildArguments.includes("--with-viewer");
if (withViewer && !developerId) throw Error('--with-viewer requires --developer-id to preserve the independent Viewer identity');
// Before anything compiles: src/App.tsx prefers a baked VITE_SUPABASE_URL/ANON_KEY over the user's own portal.json, so a
// Developer ID app given to other people would send them all to this Mac's project (2026-11-10); a baked VITE_PORTAL_URL would
// send their Supabase key to this Mac's portal. The same `.env*` files the public base pipeline refuses are read here, from this
// checkout and from the directory the Vite build runs in. Only the builds for other people (--without-community and
// --runtime-community; a Developer ID build has --community-config otherwise) are checked: the owner's installable build seals the
// owner's own community and runs as before, also from a Workroom of the `bun run dev` sidecar, which inherits the main checkout's .env values.
if (developerId && communityOptions.communityConfig === undefined) assertNoBakedSupabaseSettings(process.env, [import.meta.dir, process.cwd()]);
const targetDir = resolveMacOSCargoTargetDir(process.env, homedir(), developerId);
process.env.CARGO_TARGET_DIR = targetDir;

// Tauri clears extended attributes recursively before signing. The xattr binary on
// some macOS versions lacks `-r`; the project shim implements that one operation via
// find and delegates all other calls to /usr/bin/xattr.
process.env.PATH = `${join(import.meta.dir, "scripts", "macos-bin")}:${process.env.PATH ?? ""}`;

const isDmg = buildArguments.includes("--dmg");
const embeddedBrowser = buildArguments.includes("--embedded-browser");
if (embeddedBrowser && (process.arch !== "arm64" || !process.env.CEF_PATH)) {
  throw new Error("The embedded browser requires Apple Silicon and the pinned official CEF SDK in CEF_PATH (--embedded-browser or --runtime-community).");
}
const allowUnpublishedSource = buildArguments.includes("--allow-unpublished-source");
if (!allowUnpublishedSource) assertMacosBrowserBuildVariant('/Applications/AgentsToZ_byCS.app', embeddedBrowser);
const appBundlePath = join(targetDir, "release", "bundle", "macos", "AgentsToZ_byCS.app");
const dmgDir = join(targetDir, "release", "bundle", "dmg");
const tauriBin = join(import.meta.dir, "node_modules", ".bin", process.platform === "win32" ? "tauri.exe" : "tauri");

console.log(`[build-macos] CARGO_TARGET_DIR=${targetDir}`);
console.log(`[build-macos] Build type: ${isDmg || !embeddedBrowser ? ".app + DMG" : ".app"}${embeddedBrowser ? " with embedded Chromium" : ""}`);

// The version files are rewritten in place for one build and never committed
// (buildVersion.ts). A build killed half-way leaves them modified; put those back
// before the clean-tree check instead of making the next build fail on its own
// leftovers. Anything else that is modified still stops the gate below.
const runGit = gitRunner(import.meta.dir);
const dirty = runGit(["status", "--porcelain=v1", "--untracked-files=no"]).stdout.split("\n").filter(Boolean).map(line => line.slice(3));
if (dirty.length > 0 && dirty.every(path => VERSION_FILES.some(file => path === file || path.startsWith(`${file}/`)))) {
  console.warn(`[build-macos] 이전 빌드가 남긴 버전 파일을 되돌립니다: ${dirty.join(", ")}`);
  restoreVersionFiles(runGit);
}

// Release provenance gate. Run this before update-version.ts so a rejected
// build cannot dirty the worktree or consume a build number. The live remote
// HEAD is queried instead of trusting a possibly stale origin/HEAD cache.
const releaseSource = verifyReleaseSource({
  allowUnpublishedSource,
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
if (releaseSource.unpublishedOverride) {
  console.warn(`[build-macos] ⚠️ 미공개 소스 테스트 빌드: ${releaseSource.headSha}`);
  console.warn("[build-macos] --allow-unpublished-source 산출물은 공식 설치·배포본으로 취급하지 마세요.");
} else {
  console.log(
    `[build-macos] release source verified: ${releaseSource.remote}/${releaseSource.defaultBranch} @ ${releaseSource.headSha}`,
  );
}
process.env.AGENTSTOZ_RELEASE_SOURCE_SHA = releaseSource.headSha;
const releaseSourceStatus = releaseSource.unpublishedOverride ? "unpublished" : "published";
process.env.AGENTSTOZ_RELEASE_SOURCE_STATUS = releaseSourceStatus;

if (!existsSync(tauriBin)) {
  console.error(`[build-macos] Tauri CLI를 찾을 수 없습니다: ${tauriBin}`);
  console.error("[build-macos] 먼저 bun install --frozen-lockfile 을 실행하세요.");
  process.exit(1);
}

// Every build signs the bundled Screen, including builds whose main app uses an ad-hoc signature.
// Probe the selected key before compilation and pin it for the Screen child instead of resolving it again later.
const developerIdPreflight = developerId ? await preflightDeveloperId(notaryOptions, { notarize: notarizeDeveloperId }) : undefined;
const screenSigningFingerprint = developerIdPreflight?.identity.certificateFingerprint ?? resolveDefaultScreenSigningFingerprint();
if (!developerIdPreflight) await assertMacOSDeveloperIdSigningAccess(screenSigningFingerprint);
// A runtime build's helpers also name the shared anchor group, so their profiles must grant it (checked here, before compiling).
if (withViewer && developerIdPreflight) prepareViewerSigningProfile(developerIdPreflight.identity.certificateFingerprint, undefined, runtimeCommunity);
if (runtimeCommunity && developerIdPreflight) assertScreenRuntimeSigningProfile(developerIdPreflight.identity.certificateFingerprint, join(import.meta.dir, SCREEN_HELPER_PROFILE_PATH));
if (controlOptions.profile && developerIdPreflight) prepareControlSigningProfile(readFileSync(controlOptions.profile), developerIdPreflight.identity.certificateFingerprint, undefined, undefined, runtimeCommunity);
if (developerIdPreflight) {
  console.log(notarizeDeveloperId
    ? `[build-macos] Developer ID: ${developerIdPreflight.identity.commonName} — 서명·공증·스테이플까지 한다`
    : `[build-macos] Developer ID: ${developerIdPreflight.identity.commonName} — 서명·검증까지만 한다(--no-notarize: 공증·스테이플·DMG 없음, 이 Mac의 시험 설치 전용)`);
}

// 1. 버전 — git 기록에서 정해 제자리에 쓰고, 끝나면(실패·중단 포함) 되돌린다. 커밋하지 않는다.
process.on("exit", () => { restoreVersionFiles(runGit); });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(130));
await $`bun update-version.ts`;

// 업데이트된 버전 번호 읽기
const { buildNumber: newVersion } = await Bun.file("build-number.json").json() as { buildNumber: number };

// 2. Frontend 빌드
const ownerVocEndpoint = developerId && communityOptions.communityConfig && !allowUnpublishedSource
  ? ownerVocEndpointFromCheckout(process.env, runGit(["rev-parse", "--path-format=absolute", "--git-common-dir"]).stdout.trim())
  : null;
if (ownerVocEndpoint) {
  console.log("[build-macos] 개발자 VOC 수신함을 API 사이드카에 설정합니다.");
  await $`bun run build:sidecar`.env({...process.env, AGENTSTOZ_VOC_ENDPOINT: ownerVocEndpoint});
} else {
  await $`bun run build:sidecar`;
}
await $`bun run build:macos-runtime-native`;
await $`bun run build`;
if (embeddedBrowser) await $`cargo build --locked --release --manifest-path native/workroom-browser/Cargo.toml --bin agentstoz-browser-helper`;

// 3. Tauri 빌드 (CARGO_TARGET_DIR 환경변수가 자동으로 상속됨)
const tauriBuildStartedAt = Date.now();
let browserStage: ReturnType<typeof stageWorkroomBrowserBundle> | undefined;
const appOnly = embeddedBrowser && !isDmg;
const bundleArgs = isDmg ? ["--bundles", "app,dmg"] : appOnly ? ["--bundles", "app"] : [];
const browserArgs = embeddedBrowser
  ? ["--features", "embedded-browser", "--config", '{"bundle":{"macOS":{"minimumSystemVersion":"13.0"}}}']
  : [];
const result = await $`${tauriBin} build ${bundleArgs} ${browserArgs}`.nothrow();
if (appOnly) {
  if (result.exitCode !== 0) process.exit(result.exitCode);
} else {
  // Tauri can leave a recoverable temporary DMG when bundle_dmg.sh fails.
  await $`bun fix-dmg.ts`;
  if (result.exitCode !== 0) {
    const hasFreshApp = existsSync(appBundlePath) && statSync(appBundlePath).mtimeMs >= tauriBuildStartedAt;
    const hasFreshDmg = existsSync(dmgDir) && readdirSync(dmgDir)
      .filter(file => file.endsWith(".dmg"))
      .some(file => statSync(join(dmgDir, file)).mtimeMs >= tauriBuildStartedAt);
    if (!hasFreshApp || !hasFreshDmg) {
      console.error(`[build-macos] Tauri 빌드 실패 (exit code ${result.exitCode}) — 이전 번들을 성공으로 재사용하지 않습니다.`);
      process.exit(result.exitCode || 1);
    }
    console.log("[build-macos] ⚠️ Tauri DMG 마무리 오류 — 이번 빌드에서 생성된 app/DMG를 fix-dmg로 복구 완료");
  }
}

// Hide this run's incomplete images before companion staging/signing. Failed builds cannot
// leave a Screen-less DMG where the app's export button can select it.
const bundledDmgPaths = freshDmgs(dmgDir, tauriBuildStartedAt);
const pendingDmgs = bundledDmgPaths.map(path => `${path}.pending-screen`);
for (let i = 0; i < bundledDmgPaths.length; i++) renameSync(bundledDmgPaths[i]!, pendingDmgs[i]!);
process.on('exit', () => { for (const path of pendingDmgs) rmSync(path, { force: true }); });

if (embeddedBrowser) {
  browserStage = stageWorkroomBrowserBundle({
    appBundlePath,
    cefPath: process.env.CEF_PATH!,
    helperPath: join(targetDir, "release", "agentstoz-browser-helper"),
    version: `${newVersion}.0.0`,
  });
}

// Ad-hoc signing normally gives the app a CDHash-only designated requirement,
// which changes on every build and makes macOS ask for Documents permission
// again. The bundle ID is unique to AgentsToZ, so seal the unpacked app with a
// stable identifier-based requirement after Tauri finishes signing it.
if (existsSync(appBundlePath)) {
  writeMacosReleaseSourceStatus(appBundlePath, releaseSourceStatus);
  sealMainCommunityBuildConfig(join(appBundlePath,'Contents/Info.plist'),communityOptions.communityConfig,runtimeCommunity);
  const runtimeStage = stageMacOSRuntimeDevelopmentBundle({
    appBundlePath,
    artifactRoot: join(
      import.meta.dir,
      "src-tauri",
      "native",
      "macos-runtime",
      ".artifacts",
    ),
  });
  console.log(`[build-macos] native runtime development layout: ${runtimeStage.result}`);
  await stageScreenControlBundle({
    appBundlePath,
    version: `${newVersion}.0.0`,
    signingIdentity: screenSigningFingerprint,
    // This Mac's own build only (the public base pipeline never passes one): notifications, remote stop and the weekly
    // allowance alerts go through this relay. None: the bundled Screen has push off, as before.
    pushEndpoint: screenPushOptions.pushEndpoint,
    communityConfig: communityOptions.communityConfig,
    runtimeCommunity,
  });
  if (withViewer && developerIdPreflight) {
    await stageViewerControlBundle({appBundlePath, version: `${newVersion}.0.0`,
      signingIdentity: developerIdPreflight.identity.certificateFingerprint,communityConfig:communityOptions.communityConfig,runtimeCommunity});
  }
  if (controlOptions.profile) {
    // parseControlBundleBuildOptions admits --with-control only with --developer-id; a build that lost its preflight
    // must stop here instead of shipping without the Control it was asked to carry.
    if (!developerIdPreflight) throw new Error('--with-control requires the Developer ID preflight');
    await stageComputerUseControlBundle({appBundlePath, version: `${newVersion}.0.0`, profile: controlOptions.profile,
      signingIdentity: developerIdPreflight.identity.certificateFingerprint, communityConfig: communityOptions.communityConfig, runtimeCommunity});
  }
  if (developerIdPreflight) {
    // Opt-in only (--developer-id): every piece gets a Developer ID signature with its own
    // entitlements and the Team ID anchored requirement, then the app — and any DMG this build
    // made — is notarized and stapled (src/macOSDeveloperIdBuild.ts). The ad-hoc path is skipped.
    // --no-notarize stops after the signatures are verified: no upload, no ticket and no DMG (this run's
    // pending images are removed at exit), so nothing it leaves is mistaken for a distributable build.
    // The sign-only app is moved out of release/bundle/ (notNotarizedAppPath) once verified, so nothing that installs,
    // exports or makes a DMG can take it for this target's notarized build (2026-11-09).
    const release = { appBundlePath, workDir: join(targetDir, "release", "developer-id"), preflight: developerIdPreflight };
    const receipt = notarizeDeveloperId
      ? signNotarizeAndStaple({ ...release, dmgPaths: bundledDmgPaths })
      : signDeveloperIdWithoutNotarization({ ...release, outputAppPath: notNotarizedAppPath(targetDir) });
    console.log(receipt.notarized
      ? `[build-macos] Developer ID signed, notarized (${receipt.appSubmissionId}) and stapled`
      : `[build-macos] ⚠️ Developer ID signed and verified, NOT notarized (--no-notarize) — 이 Mac의 시험 설치 전용, 배포 금지${bundledDmgPaths.length ? " · DMG는 만들지 않았다" : ""}`);
  } else {
    if (browserStage) {
      // Finish all staging before signing. New browser helpers have no app
      // entitlements to preserve; seal them before the GUI's final signature.
      await $`codesign --force --deep --sign - ${browserStage.frameworkPath}`;
      for (const helperApp of browserStage.helperApps) await $`codesign --force --sign - ${helperApp}`;
    }
    const stableRequirement = '=designated => identifier "com.intenet.agentstozbycs"';
    // Re-signing must retain the GUI microphone entitlement and each nested
    // executable's own entitlements; applying the GUI plist to all helpers would
    // expand their permissions, while omitting preservation drops microphone use.
    // A GUI-only requirement must not overwrite the companions' distinct identities.
    // Their code is already signed; verify recursively after sealing only the GUI.
    await $`codesign --force --sign - --preserve-metadata=entitlements --requirements ${stableRequirement} ${appBundlePath}`;
    await $`codesign --verify --deep --strict ${appBundlePath}`;
    console.log(`[build-macos] stable designated requirement applied: com.intenet.agentstozbycs`);
    // Tauri made its DMG before companion staging and final signing. Replace only this run's
    // images so another Mac receives the same complete app we just verified.
    await refreshBundledAppDmgs(appBundlePath, bundledDmgPaths);
  }
} else if (developerIdPreflight) {
  console.error(`[build-macos] --developer-id: 서명할 앱이 없습니다 — ${appBundlePath}`);
  process.exit(1);
} else {
  throw new Error(`[build-macos] 이번 빌드의 앱 번들이 없습니다 — ${appBundlePath}`);
}
if (isDmg && (bundledDmgPaths.length === 0 || bundledDmgPaths.some(path => !existsSync(path)))) {
  throw new Error('[build-macos] 이번 빌드의 설치 이미지를 완성하지 못했습니다.');
}

// 4. 버전 파일은 커밋하지 않는다 — 같은 커밋은 어느 기기에서 빌드해도 같은 번호다(buildVersion.ts).
//    process "exit" 처리기가 제자리에 쓴 버전 파일을 되돌린다.
//    A sign-only build says `not notarized` down to its last line and names the not-notarized path (macOSBuildSummary).
for (const line of macOSBuildSummary({ version: newVersion, sha: releaseSource.headSha, targetDir, developerId: developerIdPreflight !== undefined,
  notarized: notarizeDeveloperId, dmg: isDmg })) console.log(line);
