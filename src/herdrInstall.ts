import {createHash} from 'node:crypto';

/**
 * Installing the `herdr` TUI from the app (2026-11-06 「앱이 직접 설치」 — the person chose this over a terminal hint,
 * because `brew install herdr` fails on a Mac without Homebrew and first-time users should not need a terminal).
 *
 * It does what herdr.dev's own `install.sh` does, without running any downloaded script: read the release manifest the
 * official installer and `herdr update` use, take this Mac's asset, check its SHA-256 from that manifest, and put the
 * binary at `~/.local/bin/herdr` (the script's default; src/herdrLaunch.ts already looks there). The asset URL must be
 * one of Herdr's own GitHub releases, a file that already exists is never overwritten, and the result must answer
 * `herdr --version`. Only after the person confirms in the app, never on a launch by itself.
 */
export const HERDR_MANIFEST_URL = 'https://herdr.dev/latest.json';
export const HERDR_RELEASE_PREFIX = 'https://github.com/herdrdev/herdr/releases/download/';
export const HERDR_MANIFEST_MAX_BYTES = 1_000_000;
export const HERDR_BINARY_MAX_BYTES = 200_000_000;

export type HerdrInstallErrorCode =
  | 'HERDR_INSTALL_UNSUPPORTED' | 'HERDR_INSTALL_MANIFEST' | 'HERDR_INSTALL_VERSION_CHANGED' | 'HERDR_INSTALL_DOWNLOAD'
  | 'HERDR_INSTALL_CHECKSUM' | 'HERDR_INSTALL_WRITE' | 'HERDR_INSTALL_VERIFY';
export class HerdrInstallError extends Error {
  constructor(public code: HerdrInstallErrorCode, message: string) { super(message); this.name = 'HerdrInstallError'; }
}
export interface HerdrRelease { version: string; target: string; url: string; sha256: string }

/** The manifest's asset name for this Mac, or null where Herdr ships no macOS binary. */
export function herdrInstallTarget(platform: string, arch: string): string | null {
  if (platform !== 'darwin') return null;
  if (arch === 'arm64' || arch === 'aarch64') return 'macos-aarch64';
  if (arch === 'x64' || arch === 'x86_64') return 'macos-x86_64';
  return null;
}

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:[-+][0-9A-Za-z.-]{1,40})?$/;
const SHA256 = /^[0-9a-f]{64}$/;
/** The release for `target`, with every field checked; anything else is a manifest error, never a guess. */
export function parseHerdrManifest(raw: string, target: string): HerdrRelease {
  let value: any;
  try { value = JSON.parse(raw); } catch { throw new HerdrInstallError('HERDR_INSTALL_MANIFEST', 'Herdr 릴리스 정보를 읽지 못했습니다.'); }
  const version = typeof value?.version === 'string' ? value.version : '';
  const url = typeof value?.assets?.[target] === 'string' ? value.assets[target] : '';
  const sha256 = typeof value?.sha256?.[target] === 'string' ? value.sha256[target].toLowerCase() : '';
  if (!VERSION.test(version)) throw new HerdrInstallError('HERDR_INSTALL_MANIFEST', 'Herdr 릴리스 정보에 올바른 버전이 없습니다.');
  if (!url.startsWith(HERDR_RELEASE_PREFIX) || url.includes('..') || /[\s?#]/.test(url) || url.length > 300)
    throw new HerdrInstallError('HERDR_INSTALL_MANIFEST', `Herdr 릴리스 정보의 ${target} 내려받기 주소가 Herdr의 GitHub 릴리스가 아닙니다.`);
  if (!SHA256.test(sha256)) throw new HerdrInstallError('HERDR_INSTALL_MANIFEST', `Herdr 릴리스 정보에 ${target}의 SHA-256이 없습니다.`);
  return { version, target, url, sha256 };
}

export interface HerdrInstallDeps {
  /** GET with a size cap; throws on HTTP failure, a timeout or a body over the cap. */
  fetchBytes(url: string, maxBytes: number, timeoutMs: number): Promise<Uint8Array>;
  /** Writes an executable next to `destination` and moves it there only when nothing is at `destination` yet. */
  placeExecutable(destination: string, bytes: Uint8Array): Promise<'placed' | 'exists'>;
  /** `<binary> --version`'s first line, or null. */
  version(binary: string): Promise<string | null>;
}

export async function readHerdrRelease(deps: Pick<HerdrInstallDeps, 'fetchBytes'>, target: string): Promise<HerdrRelease> {
  let raw: Uint8Array;
  try { raw = await deps.fetchBytes(HERDR_MANIFEST_URL, HERDR_MANIFEST_MAX_BYTES, 20_000); } catch (error) {
    throw new HerdrInstallError('HERDR_INSTALL_MANIFEST', `herdr.dev에서 릴리스 정보를 받지 못했습니다: ${error instanceof Error ? error.message.slice(0, 160) : '연결 실패'}`);
  }
  return parseHerdrManifest(new TextDecoder().decode(raw), target);
}

/**
 * Installs the release the person confirmed. `expectedVersion` is the one the confirmation showed: a release published
 * in between is not installed silently — the person is asked again.
 */
export async function installHerdr(deps: HerdrInstallDeps, input: { target: string; destination: string; expectedVersion: string }):
  Promise<{ version: string; path: string; outcome: 'installed' | 'already-there' }> {
  const release = await readHerdrRelease(deps, input.target);
  if (release.version !== input.expectedVersion)
    throw new HerdrInstallError('HERDR_INSTALL_VERSION_CHANGED', `그 사이 Herdr ${release.version}이(가) 나왔습니다. 다시 눌러 이 버전으로 설치할지 확인하세요.`);
  let bytes: Uint8Array;
  try { bytes = await deps.fetchBytes(release.url, HERDR_BINARY_MAX_BYTES, 180_000); } catch (error) {
    throw new HerdrInstallError('HERDR_INSTALL_DOWNLOAD', `Herdr ${release.version}을(를) 내려받지 못했습니다: ${error instanceof Error ? error.message.slice(0, 160) : '연결 실패'}`);
  }
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== release.sha256)
    throw new HerdrInstallError('HERDR_INSTALL_CHECKSUM', 'Herdr 파일의 SHA-256이 릴리스 정보와 다릅니다. 설치하지 않았습니다.');
  let placed: 'placed' | 'exists';
  try { placed = await deps.placeExecutable(input.destination, bytes); } catch (error) {
    throw new HerdrInstallError('HERDR_INSTALL_WRITE', `${input.destination}에 쓰지 못했습니다: ${error instanceof Error ? error.message.slice(0, 160) : '쓰기 실패'}`);
  }
  const reported = await deps.version(input.destination);
  if (!reported || !/^herdr\s+\S+/i.test(reported))
    throw new HerdrInstallError('HERDR_INSTALL_VERIFY', `${input.destination}이(가) Herdr 버전을 답하지 않습니다.`);
  return { version: placed === 'placed' ? release.version : reported.replace(/^herdr\s+/i, '').trim(), path: input.destination,
    outcome: placed === 'placed' ? 'installed' : 'already-there' };
}
