import { describe, expect, test } from 'bun:test';
import { planSidecarBuild } from '../build-sidecar';
import { join } from 'node:path';
import type { MacOSRuntimeProductionBuildIdentityResolution } from '../src/macOSRuntimeProductionCanary';

const TEAM_ID = 'A1B2C3D4E5';

function resolution(): MacOSRuntimeProductionBuildIdentityResolution {
  return {
    diagnostic: {
      schemaVersion: 1,
      kind: 'macos-runtime-production-signing-canary',
      scope: 'build-key-possession-snapshot-only',
      result: 'snapshot-verified',
      reason: 'canary-snapshot-verified',
      authoritative: false,
      reusable: false,
      ready: false,
    },
    identity: {
      certificateFingerprint: 'A'.repeat(40),
      commonName: `Developer ID Application: AgentsToZ Builder (${TEAM_ID})`,
      teamIdentifier: TEAM_ID,
    },
  };
}

describe('sidecar build plan', () => {
  test('the Windows publisher pin is an explicit build mode for the API sidecar alone', () => {
    const publisherSha256 = Buffer.alloc(32, 7).toString('base64');
    const mode = {kind: 'windows-publisher-pinned', publisherSha256} as const;
    const marker = `__AGENTSTOZ_WINDOWS_MAIN_PUBLISHER_SHA256__="${publisherSha256}"`;
    const windows = {platform: 'win32', arch: 'x64'} as const;
    const plan = planSidecarBuild(mode, windows);
    expect(plan.commands[0]!.args).toContain(marker);
    expect(plan.commands[1]!.args).not.toContain(marker);
    expect(plan.commands[2]!.args).not.toContain(marker);
    expect(planSidecarBuild({kind: 'development'}, windows).commands[0]!.args).not.toContain(marker);
    expect(() => planSidecarBuild(mode, {platform: 'darwin', arch: 'arm64'})).toThrow();
    expect(() => planSidecarBuild({...mode, publisherSha256: 'invalid'}, windows)).toThrow();
  });

  test('development builds contain no production Team ID define', () => {
    const plan = planSidecarBuild(
      { kind: 'development' },
      {
        projectRoot: '/private/tmp/agentstoz-source',
        platform: 'darwin',
        arch: 'arm64',
        bunExecutable: '/opt/bun/bin/bun',
      },
    );
    expect(plan.productionTeamIdentifierEmbedded).toBeFalse();
    expect(plan.commands).toHaveLength(3);
    expect(plan.commands[0]!.entrypoint).toBe('api-sidecar-entry.ts');
    expect(plan.commands[0]!.args).toContain('--no-compile-autoload-dotenv');
    expect(plan.commands[0]!.args).toContain('--no-compile-autoload-bunfig');
    expect(plan.nativeCommands).toHaveLength(3);
    expect(plan.nativeCommands[0]!.args).toContain('/usr/bin/clang');
    for (const file of ['main.c', 'omher_terminal.c', 'omher_match.c']) {
      expect(plan.nativeCommands[0]!.args).toContain(join('/private/tmp/agentstoz-source', 'src-tauri/native/codex-accessibility-helper', file));
    }
    // `join` uses the host's separator, so a '/'-anchored suffix failed on a
    // Windows checkout even though the plan was correct. Naming the whole path
    // is both separator-correct and a stronger assertion than the suffix was.
    expect(plan.nativeCommands[0]!.outfile).toBe(
      join('/private/tmp/agentstoz-source', 'src-tauri', 'resources', 'agentstoz-codex-accessibility-helper'),
    );
    expect(plan.nativeCommands[1]!.outfile).toBe(join('/private/tmp/agentstoz-source','src-tauri/resources/agentstoz-api-sidecar-control-link.node'));
    expect(plan.nativeCommands[1]!.args).toContain('-bundle');
    expect(plan.nativeCommands[1]!.args).toContain('Security');
    expect(plan.nativeCommands[1]!.args).toContain('CoreFoundation');
    expect(plan.nativeCommands[1]!.args).toContain('-lbsm');
    expect(plan.nativeCommands[2]!.args).toContain('__info_plist');
    expect(plan.commands.flatMap(command => command.args).join('\n'))
      .not.toContain('__AGENTSTOZ_MACOS_RUNTIME_PRODUCTION_TEAM_IDENTIFIER__');
  });

  test('production embeds the canary-verified Team ID only into the API sidecar', () => {
    const plan = planSidecarBuild(
      { kind: 'macos-runtime-production', identityResolution: resolution() },
      {
        projectRoot: '/private/tmp/agentstoz-source',
        platform: 'darwin',
        arch: 'arm64',
        bunExecutable: '/opt/bun/bin/bun',
      },
    );
    const marker = `__AGENTSTOZ_MACOS_RUNTIME_PRODUCTION_TEAM_IDENTIFIER__="${TEAM_ID}"`;
    expect(plan.productionTeamIdentifierEmbedded).toBeTrue();
    expect(plan.nativeCommands).toHaveLength(1);
    expect(plan.staleNativeOutputs).toContain(join('/private/tmp/agentstoz-source','src-tauri/resources/agentstoz-api-sidecar-control-link.node'));
    expect(plan.commands[0]!.args).toContain('--define');
    expect(plan.commands[0]!.args).toContain(marker);
    expect(plan.commands[1]!.args).not.toContain(marker);
    expect(plan.commands[2]!.args).not.toContain(marker);
    expect(plan.commands[2]!.args).toContain('--no-compile-autoload-dotenv');
    expect(plan.commands[2]!.args).toContain('--no-compile-autoload-bunfig');
  });

  test('production rejects unverified identity and non-Apple-Silicon targets', () => {
    const unverified = resolution();
    expect(() => planSidecarBuild({
      kind: 'macos-runtime-production',
      identityResolution: {
        ...unverified,
        diagnostic: { ...unverified.diagnostic, result: 'not-verified' },
      },
    }, { platform: 'darwin', arch: 'arm64' })).toThrow('identity rejected');
    expect(() => planSidecarBuild({
      kind: 'macos-runtime-production',
      identityResolution: resolution(),
    }, { platform: 'darwin', arch: 'x64' })).toThrow('identity rejected');
  });
});
