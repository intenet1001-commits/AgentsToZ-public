import { Buffer } from 'node:buffer';
import { Duplex } from 'node:stream';
import { ComputerUseMainLink, COMPUTER_USE_MAIN_MAX_RESPONSE } from './computerUseMainLink';
import { verifyWindowsMainPeer } from './windowsMainPeerIdentity';
import { isWindowsMainPublisherPin } from './windowsMainPublisherPin';
import { windowsCommunityLinkState, windowsMainLinkOpen, type WindowsCommunityLinkState } from './windowsOpsReceiver';

declare const __AGENTSTOZ_WINDOWS_MAIN_PUBLISHER_SHA256__: string | undefined;

const GREETING = Buffer.from('ATZ-SIDECAR-1');
const RESPONSE = Buffer.from('ATZ-MAIN-1');
const PIPE_NAME = /^\\\\\.\\pipe\\AgentsToZ-main-[a-f0-9]{64}$/;
const INVALID_HANDLE = (1n << 64n) - 1n;
const ERROR_IO_PENDING = 997;
const WAIT_TIMEOUT = 258;
const GREETING_DEADLINE_MS = 1500;
const FRAME_DEADLINE_MS = 125_000;

type PeerCheck = (pid: number) => boolean;

interface Pipe {
  exchange(frame: Buffer): Promise<Buffer>;
  close(): void;
}

/** Open the private pipe. Only the signed build supplies a publisher check. */
function connect(name: string, parentPid: number, checkPeer?: PeerCheck): Pipe | null {
  if (process.platform !== 'win32' || !['x64', 'arm64'].includes(process.arch) ||
    !PIPE_NAME.test(name) || !Number.isInteger(parentPid) || parentPid < 1 || parentPid > 0xffffffff) return null;

  const { dlopen, FFIType: t, ptr } = require('bun:ffi') as typeof import('bun:ffi');
  const kernel = dlopen('kernel32.dll', {
    CreateFileW: { args: [t.ptr, t.u32, t.u32, t.ptr, t.u32, t.u32, t.u64], returns: t.u64 },
    GetNamedPipeServerProcessId: { args: [t.u64, t.ptr], returns: t.i32 },
    CreateEventW: { args: [t.ptr, t.i32, t.i32, t.ptr], returns: t.u64 },
    CloseHandle: { args: [t.u64], returns: t.i32 },
    GetLastError: { args: [], returns: t.u32 },
    ReadFile: { args: [t.u64, t.ptr, t.u32, t.ptr, t.ptr], returns: t.i32 },
    WriteFile: { args: [t.u64, t.ptr, t.u32, t.ptr, t.ptr], returns: t.i32 },
    WaitForSingleObject: { args: [t.u64, t.u32], returns: t.u32 },
    CancelIoEx: { args: [t.u64, t.ptr], returns: t.i32 },
    GetOverlappedResult: { args: [t.u64, t.ptr, t.ptr, t.i32], returns: t.i32 },
  });
  const native = kernel.symbols;
  let pipe = 0n;
  let connected = false;
  let closing = false;
  let inFlight = false;

  try {
    const path = Buffer.from(name + '\0', 'utf16le');
    // GENERIC_READ | GENERIC_WRITE, OPEN_EXISTING, overlapped I/O and SECURITY_IDENTIFICATION.
    pipe = native.CreateFileW(ptr(path), 0xc0000000, 0, null, 3, 0x40110000, 0n);
    if (pipe === INVALID_HANDLE || pipe === 0n) return null;
    const peer = new Uint32Array(1);
    if (native.GetNamedPipeServerProcessId(pipe, ptr(peer)) === 0 || peer[0] !== parentPid ||
      (checkPeer && !checkPeer(parentPid))) return null;

    const deadline = performance.now() + GREETING_DEADLINE_MS;
    const response = Buffer.alloc(RESPONSE.length);
    if (!greetTransfer(GREETING, true, deadline) || !greetTransfer(response, false, deadline) ||
      !response.equals(RESPONSE)) return null;
    connected = true;
    return { exchange, close };
  } finally {
    if (!connected) close();
  }

  function beginIo(bytes: Buffer, writing: boolean) {
    const event = native.CreateEventW(null, 1, 0, null);
    if (event === 0n) throw Error('windows-main-pipe-event');
    // OVERLAPPED on 64-bit Windows ends with hEvent at offset 24.
    const overlapped = new BigUint64Array(4);
    overlapped[3] = event;
    const count = new Uint32Array(1);
    const operation = writing ? native.WriteFile : native.ReadFile;
    if (operation(pipe, ptr(bytes), bytes.length, null, ptr(overlapped)) === 0 &&
      native.GetLastError() !== ERROR_IO_PENDING) {
      native.CloseHandle(event);
      throw Error('windows-main-pipe-io');
    }
    let finished = false;
    return {
      event,
      result() {
        const status = native.GetOverlappedResult(pipe, ptr(overlapped), ptr(count), 0);
        if (status === 0) throw Error('windows-main-pipe-io');
        finished = true;
        if (count[0]! < 1 || count[0]! > bytes.length) throw Error('windows-main-pipe-count');
        return count[0]!;
      },
      close() {
        if (!finished) {
          // Windows may still own the buffer and OVERLAPPED after a timeout.
          native.CancelIoEx(pipe, ptr(overlapped));
          native.GetOverlappedResult(pipe, ptr(overlapped), ptr(count), 1);
        }
        native.CloseHandle(event);
      },
    };
  }

  function greetTransfer(bytes: Buffer, writing: boolean, deadline: number): boolean {
    let offset = 0;
    while (offset < bytes.length) {
      const left = Math.ceil(deadline - performance.now());
      if (left <= 0) return false;
      const io = beginIo(bytes.subarray(offset), writing);
      try {
        if (native.WaitForSingleObject(io.event, left) !== 0) return false;
        offset += io.result();
      } finally {
        io.close();
      }
    }
    return true;
  }

  async function frameTransfer(bytes: Buffer, writing: boolean, deadline: number): Promise<void> {
    let offset = 0;
    while (offset < bytes.length) {
      if (closing || deadline <= performance.now()) throw Error('windows-main-pipe-closed');
      const io = beginIo(bytes.subarray(offset), writing);
      try {
        for (;;) {
          if (closing || deadline <= performance.now()) throw Error('windows-main-pipe-closed');
          const wait = native.WaitForSingleObject(io.event, 0);
          if (wait === 0) {
            offset += io.result();
            break;
          }
          if (wait !== WAIT_TIMEOUT) throw Error('windows-main-pipe-wait');
          await new Promise<void>(resolve => setTimeout(resolve, 10));
        }
      } finally {
        io.close();
      }
    }
  }

  async function exchange(frame: Buffer): Promise<Buffer> {
    if (closing || inFlight) throw Error('windows-main-pipe-unavailable');
    inFlight = true;
    try {
      const deadline = performance.now() + FRAME_DEADLINE_MS;
      await frameTransfer(frame, true, deadline);
      const header = Buffer.alloc(4);
      await frameTransfer(header, false, deadline);
      const size = header.readUInt32BE(0);
      if (size < 2 || size > COMPUTER_USE_MAIN_MAX_RESPONSE) throw Error('windows-main-pipe-frame-size');
      const response = Buffer.alloc(size + header.length);
      header.copy(response);
      await frameTransfer(response.subarray(header.length), false, deadline);
      return response;
    } finally {
      inFlight = false;
      if (closing) release();
    }
  }

  function close(): void {
    if (closing) return;
    closing = true;
    if (inFlight) native.CancelIoEx(pipe, null);
    else release();
  }

  function release(): void {
    if (pipe !== INVALID_HANDLE && pipe !== 0n) native.CloseHandle(pipe);
    kernel.close();
  }
}

export function greetWindowsMainPipe(name: string, parentPid: number, checkPeer?: PeerCheck): boolean {
  const pipe = connect(name, parentPid, checkPeer);
  if (!pipe) return false;
  pipe.close();
  return true;
}

export function openWindowsMainControlPipe(
  name: string,
  parentPid: number,
  checkPeer: PeerCheck,
  signedCommunityMain = false,
  workroomOnly = false,
): ComputerUseMainLink | null {
  const connection = connect(name, parentPid, checkPeer);
  if (!connection) return null;
  const stream = new Duplex({
    // The wire server replies only to a request. There is no idle I/O polling loop.
    read() {},
    write(chunk, _encoding, done) {
      void connection.exchange(Buffer.from(chunk)).then(response => {
        if (!this.destroyed) this.push(response);
        done();
      }, error => done(error));
    },
    destroy(error, done) {
      connection.close();
      done(error);
    },
  });
  // Only production publisher verification selects this link for the component runtime.
  // Main independently authenticates the service on every exchange.
  const verifyMain = signedCommunityMain ? () => !stream.destroyed : undefined;
  return workroomOnly
    ? new ComputerUseMainLink(stream, 3000, verifyMain, undefined, 4000, 'windows-workroom',
      {request: 24 * 1024 * 6 + 2048, queuedBytes: 512 * 1024})
    : new ComputerUseMainLink(stream, 10_000, verifyMain);
}

const name = process.env.PORTMGR_WINDOWS_MAIN_PIPE;
delete process.env.PORTMGR_WINDOWS_MAIN_PIPE;
export let inheritedWindowsCommunityMainLink: ComputerUseMainLink | null = null;
const embeddedPin = typeof __AGENTSTOZ_WINDOWS_MAIN_PUBLISHER_SHA256__ === 'undefined'
  ? undefined : __AGENTSTOZ_WINDOWS_MAIN_PUBLISHER_SHA256__;
/** What this sidecar saw of its Main link, for the install's own 「why can't I take OPS work」 (windowsOpsReceiver.ts). Display only. */
let linkOpened = false;
let authorityUnavailable = false;

export function closeWindowsMainControlPipe(): void {
  inheritedWindowsCommunityMainLink?.dispose();
  inheritedWindowsCommunityMainLink = null;
}

/**
 * Never grants anything: the link itself, and Main's own checks on every exchange, remain the only authority. `linked` reads the
 * link's own `available` (review F2): a link that closed after its first exchange keeps its object, so `!== null` read it as open.
 */
export function windowsCommunityMainLinkState(): WindowsCommunityLinkState {
  return windowsCommunityLinkState({ platform: process.platform, pinCompiled: isWindowsMainPublisherPin(embeddedPin),
    pipeOffered: !!name, linkOpened, linked: windowsMainLinkOpen(inheritedWindowsCommunityMainLink), authorityUnavailable });
}

if (name) {
  try {
    const embedded = embeddedPin;
    const pid = Number(process.env.PORTMGR_PARENT_PID);
    if (isWindowsMainPublisherPin(embedded)) {
      const link = openWindowsMainControlPipe(name, pid, peer => verifyWindowsMainPeer(peer, embedded), true);
      if (link) {
        inheritedWindowsCommunityMainLink = link;
        linkOpened = true;
        void link.request({ operation: 'community-component-context' }).then(result => {
          if (result.code === 'windows-community-authority-unavailable' && result.notDispatched === true) {
            authorityUnavailable = true;
            console.info('[WindowsMainPipe] verified signed Main replied; Windows community authority unavailable');
          }
        }).catch(closeWindowsMainControlPipe);
      }
    } else if (embedded === undefined && greetWindowsMainPipe(name, pid)) {
      console.info('[WindowsMainPipe] local duplex greeting completed');
    }
  } catch {
    // Local API startup is independent of the private authority channel.
  }
}


const workroomName = process.env.PORTMGR_WINDOWS_WORKROOM_PIPE;
delete process.env.PORTMGR_WINDOWS_WORKROOM_PIPE;
export let inheritedWindowsWorkroomLink: ComputerUseMainLink | null = null;
if (workroomName && isWindowsMainPublisherPin(embeddedPin)) {
  try {
    inheritedWindowsWorkroomLink = openWindowsMainControlPipe(workroomName,
      Number(process.env.PORTMGR_PARENT_PID), peer => verifyWindowsMainPeer(peer, embeddedPin), true, true);
  } catch { /* Normal terminal starts remain available without this signed link. */ }
}
export function closeWindowsWorkroomLink() {
  inheritedWindowsWorkroomLink?.dispose();
  inheritedWindowsWorkroomLink = null;
}
