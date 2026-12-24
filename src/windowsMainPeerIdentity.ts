import { Buffer } from 'node:buffer';
import { win32 } from 'node:path';
import type { Pointer } from 'bun:ffi';
import { isWindowsMainPublisherPin } from './windowsMainPublisherPin';

const INVALID_HANDLE = (1n << 64n) - 1n;
const PROCESS_QUERY_INFORMATION_AND_SYNCHRONIZE = 0x00100400;
const WAIT_TIMEOUT = 258;
const PROCESS_IMAGE_FILE_MAPPING = 44;
const FILE_SHARE_READ = 1;
const FILE_READ_DATA = 1;
const GENERIC_READ_AND_EXECUTE = 0xa0000000;
const FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000;
const FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
const FILE_ATTRIBUTE_DIRECTORY = 0x10;
const FILE_ATTRIBUTE_REPARSE_POINT = 0x400;

// 905e63b6-c1bf-494e-b29c-65b732d3d21a and 00aac56b-cd44-11d0-8cc2-00c04fc295ee.
const PROGRAM_FILES = Buffer.from('b6635e90bfc14e49b29c65b732d3d21a', 'hex');
const AUTHENTICODE = Buffer.from('6bc5aa0044cdd0118cc200c04fc295ee', 'hex');
const asWide = (value: string) => Buffer.from(value + '\0', 'utf16le');
const absoluteLocalPath = (value: string) => /^[a-z]:\\[^:]+$/i.test(value) &&
  !value.includes('\0') && win32.normalize(value) === value;
const samePath = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

/** Verify the exact running image behind an already observed pipe PID. A successful check
 * is evidence of an installed publisher, and grants no community or input permission. */
export function verifyWindowsMainPeer(parentPid: number, publisherPin: string): boolean {
  return verifyWindowsMappedPublisher(parentPid, publisherPin);
}

/** A path-constrained Authenticode and image-mapping check. */
export function verifyWindowsMappedPublisher(parentPid: number, publisherPin: string, knownImage?: string): boolean {
  if (process.platform !== 'win32' || !['x64', 'arm64'].includes(process.arch) ||
    !Number.isInteger(parentPid) || parentPid < 1 || parentPid > 0xffffffff ||
    !isWindowsMainPublisherPin(publisherPin)) return false;
  const { dlopen, FFIType: t, ptr, read, toArrayBuffer } = require('bun:ffi') as typeof import('bun:ffi');
  const kernel = dlopen('kernel32.dll', {
    OpenProcess: { args: [t.u32, t.i32, t.u32], returns: t.u64 },
    GetCurrentProcess: { args: [], returns: t.u64 },
    GetProcessTimes: { args: [t.u64, t.ptr, t.ptr, t.ptr, t.ptr], returns: t.i32 },
    WaitForSingleObject: { args: [t.u64, t.u32], returns: t.u32 },
    QueryFullProcessImageNameW: { args: [t.u64, t.u32, t.ptr, t.ptr], returns: t.i32 },
    CreateFileW: { args: [t.ptr, t.u32, t.u32, t.ptr, t.u32, t.u32, t.u64], returns: t.u64 },
    CloseHandle: { args: [t.u64], returns: t.i32 },
    GetFileInformationByHandle: { args: [t.u64, t.ptr], returns: t.i32 },
    GetSystemDirectoryW: { args: [t.ptr, t.u32], returns: t.u32 },
    lstrlenW: { args: [t.ptr], returns: t.i32 },
  });
  const native = kernel.symbols;
  const handles: bigint[] = [];
  try {
    const imageBuffer = Buffer.alloc(32768 * 2);
    const pathLength = native.GetSystemDirectoryW(ptr(imageBuffer), 32768);
    if (pathLength < 1 || pathLength >= 32768) return false;
    const system = imageBuffer.toString('utf16le', 0, pathLength * 2);
    if (!absoluteLocalPath(system)) return false;
    const expectedImage = knownImage ?? installedMainPath(system);
    if (!expectedImage || !absoluteLocalPath(expectedImage)) return false;

    const process = native.OpenProcess(PROCESS_QUERY_INFORMATION_AND_SYNCHRONIZE, 0, parentPid);
    if (process === 0n) return false;
    handles.push(process);
    if (native.WaitForSingleObject(process, 0) !== WAIT_TIMEOUT) return false;
    const creation = processCreation(process);
    const ownCreation = processCreation(native.GetCurrentProcess());
    if (!creation || !ownCreation || creation >= ownCreation) return false;

    const length = new Uint32Array([32768]);
    if (native.QueryFullProcessImageNameW(process, 0, ptr(imageBuffer), ptr(length)) === 0 ||
      length[0]! < 1 || length[0]! >= 32768) return false;
    const image = imageBuffer.toString('utf16le', 0, length[0]! * 2);
    if (!absoluteLocalPath(image) || !samePath(image, expectedImage)) return false;

    const directories: string[] = [];
    for (let parent = win32.dirname(image); parent !== win32.parse(parent).root; parent = win32.dirname(parent))
      directories.push(parent);
    for (const directory of directories.reverse()) {
      if (lock(directory, true) === null) return false;
    }
    const file = lock(image, false);
    if (file === null) return false;

    // Compare the open file with the process image section, then get the signer from that same handle.
    const nt = dlopen(win32.join(system, 'ntdll.dll'), {
      NtQueryInformationProcess: { args: [t.u64, t.u32, t.ptr, t.u32, t.ptr], returns: t.i32 },
    });
    try {
      if (nt.symbols.NtQueryInformationProcess(process, PROCESS_IMAGE_FILE_MAPPING,
        ptr(new BigUint64Array([file])), 8, null) !== 0) return false;
    } finally {
      nt.close();
    }
    return publisherForFile(system, image, file) === publisherPin &&
      native.WaitForSingleObject(process, 0) === WAIT_TIMEOUT;
  } finally {
    for (const handle of handles.reverse()) native.CloseHandle(handle);
    kernel.close();
  }

  function processCreation(process: bigint): bigint | null {
    const times = new BigUint64Array(4);
    const address = ptr(times);
    return native.GetProcessTimes(process, address, ptr(times, 8), ptr(times, 16), ptr(times, 24)) !== 0
      ? times[0]! : null;
  }

  function lock(path: string, directory: boolean): bigint | null {
    const file = native.CreateFileW(ptr(asWide(path)), directory ? FILE_READ_DATA : GENERIC_READ_AND_EXECUTE,
      FILE_SHARE_READ, null, 3, FILE_FLAG_OPEN_REPARSE_POINT | (directory ? FILE_FLAG_BACKUP_SEMANTICS : 0), 0n);
    if (file === INVALID_HANDLE || file === 0n) return null;
    handles.push(file);
    // BY_HANDLE_FILE_INFORMATION on Windows contains thirteen DWORDs.
    const info = new Uint32Array(13);
    if (native.GetFileInformationByHandle(file, ptr(info)) === 0 ||
      (info[0]! & FILE_ATTRIBUTE_REPARSE_POINT) !== 0 ||
      ((info[0]! & FILE_ATTRIBUTE_DIRECTORY) !== 0) !== directory ||
      (!directory && info[10] !== 1)) return null;
    return file;
  }

  function installedMainPath(system: string): string | null {
    const shell = dlopen(win32.join(system, 'shell32.dll'), {
      SHGetKnownFolderPath: { args: [t.ptr, t.u32, t.u64, t.ptr], returns: t.i32 },
    });
    try {
      const ole = dlopen(win32.join(system, 'ole32.dll'), {
        CoTaskMemFree: { args: [t.ptr], returns: t.void },
      });
      try {
        const result = new BigUint64Array(1);
        const status = shell.symbols.SHGetKnownFolderPath(ptr(PROGRAM_FILES), 0, 0n, ptr(result));
        const address = read.ptr(ptr(result)) as Pointer;
        if (!address) return null;
        try {
          if (status !== 0) return null;
          const length = native.lstrlenW(address);
          if (length < 1 || length >= 32768) return null;
          const root = Buffer.from(toArrayBuffer(address, 0, length * 2)).toString('utf16le');
          return absoluteLocalPath(root) ? win32.join(root, 'AgentsToZ_byCS', 'app.exe') : null;
        } finally {
          ole.symbols.CoTaskMemFree(address);
        }
      } finally {
        ole.close();
      }
    } finally {
      shell.close();
    }
  }

  function publisherForFile(system: string, path: string, file: bigint): string | null {
    const trust = dlopen(win32.join(system, 'wintrust.dll'), {
      WinVerifyTrust: { args: [t.u64, t.ptr, t.ptr], returns: t.i32 },
      WTHelperProvDataFromStateData: { args: [t.u64], returns: t.ptr },
      WTHelperGetProvSignerFromChain: { args: [t.ptr, t.u32, t.i32, t.u32], returns: t.ptr },
      WTHelperGetProvCertFromChain: { args: [t.ptr, t.u32], returns: t.ptr },
    });
    try {
      const crypt = dlopen(win32.join(system, 'crypt32.dll'), {
        CertGetCertificateContextProperty: { args: [t.ptr, t.u32, t.ptr, t.ptr], returns: t.i32 },
      });
      try {
        // The 64-bit SDK layouts: WINTRUST_FILE_INFO (32 bytes) and WINTRUST_DATA (88 bytes).
        const pathBytes = asWide(path);
        const fileInfo = new DataView(new ArrayBuffer(32));
        fileInfo.setUint32(0, fileInfo.byteLength, true);
        fileInfo.setBigUint64(8, BigInt(ptr(pathBytes)), true);
        fileInfo.setBigUint64(16, file, true);
        const data = new DataView(new ArrayBuffer(88));
        data.setUint32(0, data.byteLength, true);
        data.setUint32(24, 2, true); // WTD_UI_NONE
        data.setUint32(32, 1, true); // WTD_CHOICE_FILE
        data.setBigUint64(40, BigInt(ptr(fileInfo.buffer)), true);
        data.setUint32(48, 1, true); // WTD_STATEACTION_VERIFY
        data.setUint32(72, 0x3080, true); // Exclude root from revocation check, cache only, no MD2/MD4
        const dataPtr = ptr(data.buffer);
        try {
          if (trust.symbols.WinVerifyTrust(INVALID_HANDLE, ptr(AUTHENTICODE), dataPtr) !== 0) return null;
          const provider = trust.symbols.WTHelperProvDataFromStateData(data.getBigUint64(56, true));
          if (!provider) return null;
          const signer = trust.symbols.WTHelperGetProvSignerFromChain(provider, 0, 0, 0);
          if (!signer) return null;
          const chainEntry = trust.symbols.WTHelperGetProvCertFromChain(signer, 0);
          if (!chainEntry) return null;
          const certificate = read.ptr(chainEntry, 8); // CRYPT_PROVIDER_CERT.pCert
          if (!certificate) return null;
          const digest = Buffer.alloc(32);
          const size = new Uint32Array([digest.length]);
          return crypt.symbols.CertGetCertificateContextProperty(certificate, 107, ptr(digest), ptr(size)) !== 0 &&
            size[0] === digest.length ? digest.toString('base64') : null;
        } finally {
          data.setUint32(48, 2, true); // WTD_STATEACTION_CLOSE
          trust.symbols.WinVerifyTrust(INVALID_HANDLE, ptr(AUTHENTICODE), dataPtr);
        }
      } finally {
        crypt.close();
      }
    } finally {
      trust.close();
    }
  }
}
