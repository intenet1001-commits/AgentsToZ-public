import { writeFileSync } from 'node:fs';
import { win32 } from 'node:path';
import {
  prepareWindowsPackageSigningTarget,
  recordWindowsPackageSignerFailure,
  verifyWindowsAuthenticodeFile,
  windowsAuthenticodeSignArgs,
  windowsAuthenticodeSigning,
} from './windowsAuthenticode';

const file = process.argv[2];
const mainPath = process.env.AGENTSTOZ_WINDOWS_PACKAGE_MAIN_PATH;
const receiptPath = process.env.AGENTSTOZ_WINDOWS_PACKAGE_MAIN_RECEIPT;
const publisher = process.env.AGENTSTOZ_WINDOWS_PACKAGE_PUBLISHER;
if (process.platform !== 'win32' || process.argv.length !== 3 || !file || !mainPath || !receiptPath || !publisher)
  throw Error('Windows 패키지 서명은 빌드 래퍼에서 실행해야 합니다.');

const policy = windowsAuthenticodeSigning(JSON.parse(process.env.AGENTSTOZ_WINDOWS_PACKAGE_SIGNING ?? 'null'));
const isMain = win32.resolve(file).toLowerCase() === win32.resolve(mainPath).toLowerCase();
try {
  // Cargo hard-links the main binary into release\deps; only that file gets its own copy before signing.
  prepareWindowsPackageSigningTarget(file, isMain);

  const child = Bun.spawn(windowsAuthenticodeSignArgs(policy.signer, file), { stdout: 'inherit', stderr: 'inherit' });
  if (await child.exited !== 0) throw Error(`Windows 패키지 서명 실패 (${win32.basename(file)}).`);
  if (verifyWindowsAuthenticodeFile(policy, file) !== publisher)
    throw Error(`패키지 파일의 서명 인증서가 Windows 런타임과 다릅니다 (${win32.basename(file)}).`);

  // Tauri restores the unsigned Cargo output after NSIS packs the signed binary.
  if (isMain)
    writeFileSync(receiptPath, publisher, { flag: 'wx' });
} catch (error) {
  // Tauri reports only "failed to run" for a failing sign command; the build wrapper prints this record.
  recordWindowsPackageSignerFailure(receiptPath, file, error);
  throw error;
}
