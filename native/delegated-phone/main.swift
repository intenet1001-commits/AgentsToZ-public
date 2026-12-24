import AppKit
import ApplicationServices
import AVFoundation
import AudioToolbox
import CoreAudio
import Darwin
import IOKit

enum PhoneAudioError: String, Error {
    case unavailable, route, tap, playback, format, capacity
    case tapEmpty = "tap-empty"
}
let phoneBundle = "com.apple.mobilephone"
let kakaoBundle = "com.kakao.KakaoTalkMac"
let phonePath = "/System/Applications/Phone.app"
let conferenceBundle = "com.apple.avconferenced"
let conferencePath = "/usr/libexec/avconferenced"
let systemAudio = AudioObjectID(kAudioObjectSystemObject)

func address(_ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
}
func list(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> [AudioObjectID] {
    var property = address(selector, scope), size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(object, &property, 0, nil, &size) == noErr,
          size > 0, size <= 4096, size % 4 == 0 else { return [] }
    var values = [AudioObjectID](repeating: 0, count: Int(size) / 4)
    let result = values.withUnsafeMutableBytes { AudioObjectGetPropertyData(object, &property, 0, nil, &size, $0.baseAddress!) }
    return result == noErr ? Array(values.prefix(Int(size) / 4)) : []
}
func string(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
    var property = address(selector), size = UInt32(MemoryLayout<CFString?>.size)
    var value: Unmanaged<CFString>?
    let result = withUnsafeMutablePointer(to: &value) {
        AudioObjectGetPropertyData(object, &property, 0, nil, &size, $0)
    }
    return result == noErr ? value?.takeRetainedValue() as String? : nil
}
func uint(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> UInt32? {
    var property = address(selector), size: UInt32 = 4, value: UInt32 = 0
    return AudioObjectGetPropertyData(object, &property, 0, nil, &size, &value) == noErr ? value : nil
}
func usbPhone() -> Bool {
    var iterator: io_iterator_t = 0
    guard IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOUSBHostDevice"), &iterator) == KERN_SUCCESS else { return false }
    defer { IOObjectRelease(iterator) }
    while true {
        let device = IOIteratorNext(iterator)
        if device == 0 { return false }
        let vendor = IORegistryEntryCreateCFProperty(device, "idVendor" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? NSNumber
        let name = IORegistryEntryCreateCFProperty(device, "USB Product Name" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? String
        IOObjectRelease(device)
        if vendor?.intValue == 0x05ac, name == "iPhone" { return true }
    }
}
func loopback() -> AudioObjectID? {
    let matches = list(systemAudio, kAudioHardwarePropertyDevices).filter {
        string($0, kAudioObjectPropertyName) == "BlackHole 2ch" &&
        string($0, kAudioDevicePropertyDeviceUID) == loopbackUID &&
        uint($0, kAudioDevicePropertyTransportType) == kAudioDeviceTransportTypeVirtual
    }
    return matches.count == 1 ? matches.first : nil
}
let loopbackUID = "BlackHole2ch_UID"
/// Other BlackHole variants (16ch, 64ch) are not the 2ch device a call needs. Names only, for a specific setup hint.
func otherLoopbacks() -> [String] {
    Array(list(systemAudio, kAudioHardwarePropertyDevices).compactMap { device -> String? in
        guard let uid = string(device, kAudioDevicePropertyDeviceUID), uid.hasPrefix("BlackHole"), uid != loopbackUID,
              let name = string(device, kAudioObjectPropertyName) else { return nil }
        return String(name.prefix(64))
    }.prefix(8))
}
func subDeviceUIDs(_ device: AudioObjectID) -> [String] {
    var property = address(kAudioAggregateDevicePropertyFullSubDeviceList), size = UInt32(MemoryLayout<CFArray?>.size)
    var value: Unmanaged<CFArray>?
    let result = withUnsafeMutablePointer(to: &value) {
        AudioObjectGetPropertyData(device, &property, 0, nil, &size, $0)
    }
    guard result == noErr, let uids = value?.takeRetainedValue() as? [String] else { return [] }
    return uids
}
/// An aggregate or multi-output device that includes BlackHole 2ch would carry other sounds into the call microphone.
func aggregateUsesLoopback(_ device: AudioObjectID?) -> Bool {
    guard let device, uint(device, kAudioDevicePropertyTransportType) == kAudioDeviceTransportTypeAggregate else { return false }
    return subDeviceUIDs(device).contains(loopbackUID)
}
/// Kind of the system default output, for the readiness check: the call's far end is tapped from the Mac's built-in
/// speaker, so Bluetooth (AirPods), AirPlay, HDMI or USB outputs are named before anything is dialed. Read only.
func defaultOutputKind() -> String {
    guard let device = uint(systemAudio, kAudioHardwarePropertyDefaultOutputDevice), device != 0,
          let transport = uint(device, kAudioDevicePropertyTransportType) else { return "none" }
    switch transport {
    case kAudioDeviceTransportTypeBuiltIn: return "builtin"
    case kAudioDeviceTransportTypeBluetooth, kAudioDeviceTransportTypeBluetoothLE: return "bluetooth"
    // A virtual device (BlackHole 2ch itself) or a bundle of devices is not a monitor, USB or AirPlay output.
    case kAudioDeviceTransportTypeVirtual, kAudioDeviceTransportTypeAggregate: return "virtual"
    default: return "external"
    }
}
func defaultUsesLoopback(includeInput: Bool) -> Bool {
    var selectors = [kAudioHardwarePropertyDefaultOutputDevice, kAudioHardwarePropertyDefaultSystemOutputDevice]
    if includeInput { selectors.append(kAudioHardwarePropertyDefaultInputDevice) }
    return selectors.contains { aggregateUsesLoopback(uint(systemAudio, $0)) }
}
/// BlackHole itself, or an aggregate or multi-output device that contains any BlackHole device.
func carriesLoopback(_ device: AudioObjectID) -> Bool {
    if let uid = string(device, kAudioDevicePropertyDeviceUID), uid.hasPrefix("BlackHole") { return true }
    guard uint(device, kAudioDevicePropertyTransportType) == kAudioDeviceTransportTypeAggregate else { return false }
    return subDeviceUIDs(device).contains { $0.hasPrefix("BlackHole") }
}
/// The Kakao path asks the person to make BlackHole 2ch the system default input. These two commands let the host
/// record the microphone that was the default before, and put it back on an explicit click. Outputs are never touched.
func defaultInputCommand(_ command: String) {
    switch command {
    case "default-input-get":
        guard let device = uint(systemAudio, kAudioHardwarePropertyDefaultInputDevice), device != 0,
              let uid = string(device, kAudioDevicePropertyDeviceUID), !uid.isEmpty, uid.utf8.count <= 256,
              let name = string(device, kAudioObjectPropertyName) else { emit(["refused": "missing"]); exit(2) }
        emit(["uid": uid, "name": String(name.prefix(64)), "loopback": carriesLoopback(device)])
    default:
        // The UID arrives on stdin so it never shows in a process listing. Every refusal happens before anything is changed.
        guard CommandLine.arguments.count == 2, let uid = readLine(), !uid.isEmpty, uid.utf8.count <= 256 else {
            emit(["refused": "input"]); exit(2)
        }
        let matches = list(systemAudio, kAudioHardwarePropertyDevices).filter { string($0, kAudioDevicePropertyDeviceUID) == uid }
        guard matches.count == 1, let device = matches.first,
              !list(device, kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput).isEmpty else { emit(["refused": "missing"]); exit(2) }
        guard !carriesLoopback(device) else { emit(["refused": "loopback"]); exit(2) }
        var property = address(kAudioHardwarePropertyDefaultInputDevice)
        var value = device
        guard AudioObjectSetPropertyData(systemAudio, &property, 0, nil, UInt32(MemoryLayout<AudioObjectID>.size), &value) == noErr,
              uint(systemAudio, kAudioHardwarePropertyDefaultInputDevice) == device else { exit(3) }
        emit(["set": true, "name": String((string(device, kAudioObjectPropertyName) ?? "").prefix(64))])
    }
}
@available(macOS 14.2, *)
func isPhoneAudioProcess(_ process: AudioObjectID) -> Bool {
    switch string(process, kAudioProcessPropertyBundleID) {
    case phoneBundle: return true
    case conferenceBundle:
        guard let pid = uint(process, kAudioProcessPropertyPID), pid > 0, pid <= UInt32(Int32.max) else { return false }
        var path = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
        return path.withUnsafeMutableBytes { buffer in
            proc_pidpath(Int32(pid), buffer.baseAddress, UInt32(buffer.count)) > 0
        } && path.withUnsafeBufferPointer { String(cString: $0.baseAddress!) } == conferencePath
    default: return false
    }
}
@available(macOS 14.2, *)
func phoneProcesses() -> [AudioObjectID] {
    list(systemAudio, kAudioHardwarePropertyProcessObjectList).filter {
        uint($0, kAudioProcessPropertyIsRunningOutput) == 1 && isPhoneAudioProcess($0)
    }
}
struct KakaoAudioIdentity {
    let pid: pid_t
    let launchedMs: Int64

    var isCurrent: Bool {
        guard let app = NSRunningApplication(processIdentifier: pid),
              !app.isTerminated, app.bundleIdentifier == kakaoBundle,
              let launched = app.launchDate else { return false }
        return Int64(launched.timeIntervalSince1970 * 1_000) == launchedMs
    }
}

@available(macOS 14.2, *)
func callProcesses(kakao: KakaoAudioIdentity?) -> [AudioObjectID] {
    guard let kakao else { return phoneProcesses() }
    guard kakao.isCurrent else { return [] }
    return list(systemAudio, kAudioHardwarePropertyProcessObjectList).filter {
        string($0, kAudioProcessPropertyBundleID) == kakaoBundle &&
        uint($0, kAudioProcessPropertyPID) == UInt32(kakao.pid) &&
        uint($0, kAudioProcessPropertyIsRunningOutput) == 1 &&
        uint($0, kAudioProcessPropertyIsRunningInput) == 1
    }
}
@available(macOS 14.2, *)
func callSpeaker(_ process: AudioObjectID, _ microphone: AudioObjectID) -> AudioObjectID? {
    let outputs = list(process, kAudioProcessPropertyDevices, kAudioObjectPropertyScopeOutput).filter { $0 != microphone }
    guard outputs.count == 1, let speaker = outputs.first,
          uint(speaker, kAudioDevicePropertyTransportType) == kAudioDeviceTransportTypeBuiltIn,
          list(speaker, kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput).isEmpty,
          list(speaker, kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput).count == 1 else { return nil }
    return speaker
}
@available(macOS 14.2, *)
func routeIssue(_ process: AudioObjectID, _ device: AudioObjectID, kakao: KakaoAudioIdentity? = nil) -> String? {
    guard kakao != nil || usbPhone() else { return "usb" }
    guard callProcesses(kakao: kakao) == [process] else { return "phone-audio" }
    guard loopback() == device else { return "loopback" }
    guard
          let defaultInput = uint(systemAudio, kAudioHardwarePropertyDefaultInputDevice), kakao != nil || defaultInput != device,
          let defaultOutput = uint(systemAudio, kAudioHardwarePropertyDefaultOutputDevice), defaultOutput != device,
          let systemOutput = uint(systemAudio, kAudioHardwarePropertyDefaultSystemOutputDevice), systemOutput != device else { return "system-device" }
    guard !defaultUsesLoopback(includeInput: kakao == nil) else { return "aggregate-device" }
    guard let speaker = callSpeaker(process, device) else { return "phone-output" }
    // AVConference can list both devices in both scopes. Pin the tap to
    // the output-only speaker stream and reject any other reported input.
    let inputs = list(process, kAudioProcessPropertyDevices, kAudioObjectPropertyScopeInput)
    guard uint(process, kAudioProcessPropertyIsRunningInput) == 1,
          inputs.filter({ $0 != speaker }) == [device] else { return "phone-input" }
    if kakao != nil {
        // KakaoTalk may use the system microphone. Do not inject into it while another app reads it.
        let readers = list(systemAudio, kAudioHardwarePropertyProcessObjectList).filter {
            $0 != process && uint($0, kAudioProcessPropertyIsRunningInput) == 1 &&
                list($0, kAudioProcessPropertyDevices, kAudioObjectPropertyScopeInput).contains(device)
        }
        guard readers.isEmpty else { return "shared-input" }
    }
    return nil
}
@available(macOS 14.2, *)
func route(_ process: AudioObjectID, _ device: AudioObjectID) -> Bool {
    routeIssue(process, device) == nil
}

let writer = DispatchQueue(label: "agentstoz.phone.stdout")
func emit(_ value: [String: Any]) {
    writer.sync {
        guard var data = try? JSONSerialization.data(withJSONObject: value) else { return }
        data.append(10)
        FileHandle.standardOutput.write(data)
    }
}

func startPhonePlayback(_ engine: AVAudioEngine, _ player: AVAudioPlayerNode, _ format: AVAudioFormat, on device: AudioObjectID) throws {
    guard let unit = engine.outputNode.audioUnit else { throw PhoneAudioError.playback }
    var output = device
    guard AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &output, 4) == noErr else {
        throw PhoneAudioError.playback
    }
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: format)
    do { try engine.start() } catch { throw PhoneAudioError.playback }
    player.play()
}

@available(macOS 14.2, *)
final class PhoneAudio {
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private let outputFormat = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1)!
    private let state = NSLock()
    private var pendingFrames = 0
    private var outputEpoch = 0
    private var tap = AudioObjectID(kAudioObjectUnknown)
    private var aggregate = AudioObjectID(kAudioObjectUnknown)
    private var io: AudioDeviceIOProcID?
    private let audioQueue = DispatchQueue(label: "agentstoz.phone.capture")
    private let emitQueue = DispatchQueue(label: "agentstoz.phone.delivery")
    private let captureSlots = DispatchSemaphore(value: 10)
    private let captureProof = DispatchSemaphore(value: 0)
    private var watchdog: DispatchSourceTimer?
    private var closed = false
    private var captureEnabled = false
    private var captureValidated = false
    private var captureOverflow = false
    private var captureRate: Double = 0
    private var captureChannels: UInt32 = 0
    private var process: AudioObjectID = 0
    private var device: AudioObjectID = 0
    private var speaker: AudioObjectID = 0

    func start(kakao: KakaoAudioIdentity? = nil) throws {
        guard let phone = callProcesses(kakao: kakao).first, let selected = loopback(),
              routeIssue(phone, selected, kakao: kakao) == nil,
              let speaker = callSpeaker(phone, selected), let speakerUID = string(speaker, kAudioDevicePropertyDeviceUID) else { throw PhoneAudioError.route }
        process = phone
        device = selected
        self.speaker = speaker
        let description = CATapDescription(processes: [phone], deviceUID: speakerUID, stream: 0)
        description.isPrivate = true
        description.muteBehavior = .unmuted
        guard AudioHardwareCreateProcessTap(description, &tap) == noErr else { throw PhoneAudioError.tap }
        var format = AudioStreamBasicDescription(), size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        var property = address(kAudioTapPropertyFormat)
        guard AudioObjectGetPropertyData(tap, &property, 0, nil, &size, &format) == noErr,
              format.mFormatID == kAudioFormatLinearPCM, (1...2).contains(format.mChannelsPerFrame), format.mBitsPerChannel == 32,
              format.mFormatFlags & kAudioFormatFlagIsBigEndian == 0,
              format.mFormatFlags & kAudioFormatFlagIsFloat != 0, (16_000...96_000).contains(format.mSampleRate) else { throw PhoneAudioError.format }
        captureRate = format.mSampleRate
        captureChannels = format.mChannelsPerFrame
        let config: [String: Any] = [
            kAudioAggregateDeviceNameKey: "AgentsToZ private phone tap",
            kAudioAggregateDeviceUIDKey: UUID().uuidString,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: description.uuid.uuidString, kAudioSubTapDriftCompensationKey: true]]
        ]
        guard AudioHardwareCreateAggregateDevice(config as CFDictionary, &aggregate) == noErr,
              AudioDeviceCreateIOProcIDWithBlock(&io, aggregate, audioQueue, { [weak self] _, input, _, _, _ in
                  self?.receive(input)
              }) == noErr else { throw PhoneAudioError.tap }
        try startPhonePlayback(engine, player, outputFormat, on: selected)
        guard outputDevice() == selected else { throw PhoneAudioError.playback }
        guard routeIssue(phone, selected, kakao: kakao) == nil, callSpeaker(phone, selected) == speaker else { throw PhoneAudioError.route }
        guard AudioDeviceStart(aggregate, io) == noErr else { throw PhoneAudioError.tap }
        guard captureProof.wait(timeout: .now() + .seconds(3)) == .success else { throw PhoneAudioError.tapEmpty }
        let timer = DispatchSource.makeTimerSource(queue: .global(qos: .userInitiated))
        timer.schedule(deadline: .now() + .milliseconds(150), repeating: .milliseconds(150))
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            if self.state.withLock({ self.closed }) { return }
            let issue = routeIssue(phone, selected, kakao: kakao)
            let stage = issue ?? (callSpeaker(phone, selected) != speaker ? "phone-output" :
                self.outputDevice() != selected ? "output" : self.state.withLock({ self.captureOverflow }) ? "capacity" : nil)
            if let stage {
                // Name the cause, but never let a stalled stdout pipe delay the exit:
                // process exit stops HAL IO even if the event pipe or provider is stalled.
                let written = DispatchSemaphore(value: 0)
                DispatchQueue.global(qos: .userInitiated).async { emit(["event": "fault", "stage": stage]); written.signal() }
                _ = written.wait(timeout: .now() + .milliseconds(100))
                _exit(4)
            }
        }
        watchdog = timer
        timer.resume()
    }

    private func outputDevice() -> AudioObjectID? {
        guard let unit = engine.outputNode.audioUnit else { return nil }
        var device: AudioObjectID = 0, size: UInt32 = 4
        return AudioUnitGetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &device, &size) == noErr ? device : nil
    }
    private func receive(_ input: UnsafePointer<AudioBufferList>) {
        guard state.withLock({ !closed }) else { return }
        let buffers = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input))
        guard buffers.count > 0, buffers.count <= 2, buffers.reduce(0, { $0 + $1.mNumberChannels }) == captureChannels else { return }
        let first = buffers[0]
        let frameBytes = first.mNumberChannels * 4
        guard let data = first.mData, frameBytes > 0, first.mDataByteSize > 0,
              first.mDataByteSize <= 32768, first.mDataByteSize % frameBytes == 0 else { return }
        let frames = Int(first.mDataByteSize / frameBytes)
        let samples = data.assumingMemoryBound(to: Float.self)
        let right = buffers.count == 2 ? buffers[1].mData?.assumingMemoryBound(to: Float.self) : nil
        if buffers.count == 2 && (right == nil || buffers[1].mDataByteSize != first.mDataByteSize) { return }
        let capture = state.withLock {
            if !captureValidated {
                captureValidated = true
                captureProof.signal()
            }
            return captureEnabled && !closed
        }
        guard capture else { return }
        guard captureSlots.wait(timeout: .now()) == .success else { state.withLock { captureOverflow = true }; return }
        let copy: Data
        if captureChannels == 1 {
            copy = Data(bytes: data, count: frames * 4)
        } else {
            var mono = [Float](repeating: 0, count: frames)
            for frame in 0..<frames {
                mono[frame] = right.map { (samples[frame] + $0[frame]) * 0.5 } ??
                    ((samples[frame * 2] + samples[frame * 2 + 1]) * 0.5)
            }
            copy = mono.withUnsafeBytes { Data($0) }
        }
        emitQueue.async { [self] in
            defer { captureSlots.signal() }
            if state.withLock({ captureEnabled && !closed }) {
                emit(["event": "input", "data": copy.base64EncodedString(), "rate": captureRate])
            }
        }
    }
    func enableCapture() { state.withLock { captureEnabled = true } }
    func play(_ pcm: Data, receipt: String?) throws {
        guard outputDevice() == device, route(process, device), callSpeaker(process, device) == speaker else { throw PhoneAudioError.route }
        let frames = pcm.count / 2
        guard pcm.count % 2 == 0, (1...240_000).contains(frames),
              let buffer = AVAudioPCMBuffer(pcmFormat: outputFormat, frameCapacity: AVAudioFrameCount(frames)),
              let out = buffer.floatChannelData?[0] else { throw PhoneAudioError.format }
        let epoch = try state.withLock {
            guard !closed, pendingFrames + frames <= (receipt == nil ? 72_000 : 240_000) else { throw PhoneAudioError.capacity }
            pendingFrames += frames
            return outputEpoch
        }
        buffer.frameLength = AVAudioFrameCount(frames)
        pcm.withUnsafeBytes { bytes in
            for i in 0..<frames {
                let sample = Int16(bitPattern: UInt16(bytes[i * 2]) | UInt16(bytes[i * 2 + 1]) << 8)
                out[i] = Float(sample) / 32768
            }
        }
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            guard let self else { return }
            let current = self.state.withLock {
                guard !self.closed, epoch == self.outputEpoch else { return false }
                self.pendingFrames -= frames
                return true
            }
            if current, let receipt { self.emitQueue.async { emit(["event": "played", "id": receipt]) } }
        }
    }
    func clear() {
        state.withLock { outputEpoch += 1; pendingFrames = 0 }
        player.stop()
        player.play()
    }
    func stop() {
        state.withLock { closed = true; captureEnabled = false; outputEpoch += 1 }
        watchdog?.cancel()
        player.stop()
        engine.stop()
        if let io { AudioDeviceStop(aggregate, io); AudioDeviceDestroyIOProcID(aggregate, io) }
        if aggregate != 0 { AudioHardwareDestroyAggregateDevice(aggregate) }
        if tap != 0 { AudioHardwareDestroyProcessTap(tap) }
    }
}

func openPhone(number: String?) {
    let app = URL(fileURLWithPath: phonePath)
    guard Bundle(url: app)?.bundleIdentifier == phoneBundle else { exit(3) }
    let config = NSWorkspace.OpenConfiguration()
    let completion: (NSRunningApplication?, Error?) -> Void = { running, error in
        emit(["opened": running?.bundleIdentifier == phoneBundle && error == nil])
        exit(error == nil && running?.bundleIdentifier == phoneBundle ? 0 : 3)
    }
    if let number {
        guard number.range(of: "^(0[0-9]{8,10}|[+][1-9][0-9]{7,14})$", options: .regularExpression) != nil,
              let url = URL(string: "tel:" + number) else { emit(["refused": "number"]); exit(2) }
        NSWorkspace.shared.open([url], withApplicationAt: app, configuration: config, completionHandler: completion)
    } else {
        NSWorkspace.shared.openApplication(at: app, configuration: config, completionHandler: completion)
    }
    RunLoop.main.run()
}

func kakaoVoiceTalk(open: Bool) {
    guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: kakaoBundle),
          Bundle(url: app)?.bundleIdentifier == kakaoBundle else {
        emit(["status": "not-installed", "accessibility": AXIsProcessTrusted()])
        return
    }
    if !open {
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: kakaoBundle).contains {
            !$0.isTerminated && $0.bundleURL?.resolvingSymlinksInPath() == app.resolvingSymlinksInPath()
        }
        // Read only, never prompts. KakaoTalk is driven by agentstoz-kmsg, a sibling helper of the same app bundle.
        emit(["status": running ? "running" : "installed", "accessibility": AXIsProcessTrusted()])
        return
    }
    let config = NSWorkspace.OpenConfiguration()
    NSWorkspace.shared.openApplication(at: app, configuration: config) { running, error in
        guard error == nil, running?.bundleIdentifier == kakaoBundle else { exit(3) }
        emit(["status": "running"])
        exit(0)
    }
    RunLoop.main.run()
}

@available(macOS 14.2, *)
func runAudio(kakao: KakaoAudioIdentity? = nil) {
    let audio = PhoneAudio()
    do {
        try audio.start(kakao: kakao)
        emit(["event": "ready"])
        while let line = readLine(), line.utf8.count <= 700_000 {
            guard let request = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: String] else { break }
            switch request["action"] {
            case "capture": audio.enableCapture()
            case "clear": audio.clear()
            case "play":
                guard let data = request["data"].flatMap({ Data(base64Encoded: $0) }) else { throw PhoneAudioError.format }
                try audio.play(data, receipt: request["id"])
            default: throw PhoneAudioError.unavailable
            }
        }
        audio.stop()
    } catch {
        audio.stop()
        emit(["event": "fault", "stage": (error as? PhoneAudioError)?.rawValue ?? "unavailable"])
        exit(4)
    }
}

@available(macOS 26, *)
func run() {
    switch CommandLine.arguments.dropFirst().first {
    case "status":
        emit(["usb": usbPhone(), "phone": Bundle(url: URL(fileURLWithPath: phonePath))?.bundleIdentifier == phoneBundle,
              "loopback": loopback() != nil, "active": !phoneProcesses().isEmpty,
              "loopbackOther": otherLoopbacks(), "defaultUsesLoopback": defaultUsesLoopback(includeInput: true),
              "output": defaultOutputKind()])
    case "route-status":
        guard usbPhone() else { emit(["issue": "usb"]); return }
        guard let device = loopback() else { emit(["issue": "loopback"]); return }
        guard let process = phoneProcesses().first else { emit(["issue": "phone-audio"]); return }
        emit(["issue": routeIssue(process, device) ?? "ready"])
    case "dial":
        // Every refusal here happens before the Phone app is asked to dial, so the host may report it as "not dialed".
        guard CommandLine.arguments.count == 2, let number = readLine() else { emit(["refused": "input"]); exit(2) }
        guard usbPhone() else { emit(["refused": "usb"]); exit(2) }
        guard loopback() != nil else { emit(["refused": "loopback"]); exit(2) }
        guard phoneProcesses().isEmpty else { emit(["refused": "active"]); exit(2) }
        openPhone(number: number)
    case "show":
        openPhone(number: nil)
    case "audio":
        runAudio()
    default: exit(2)
    }
}

switch CommandLine.arguments.dropFirst().first {
case "kakao-status": kakaoVoiceTalk(open: false)
case "kakao-open": kakaoVoiceTalk(open: true)
case "default-input-get", "default-input-set": defaultInputCommand(CommandLine.arguments[1])
case "kakao-audio-status", "kakao-route-status", "kakao-audio":
    guard CommandLine.arguments.count == 4, let pid = pid_t(CommandLine.arguments[2]), pid > 0,
          let launchedMs = Int64(CommandLine.arguments[3]), launchedMs > 0 else { exit(2) }
    let kakao = KakaoAudioIdentity(pid: pid, launchedMs: launchedMs)
    switch CommandLine.arguments[1] {
    case "kakao-audio-status":
        emit(["phone": kakao.isCurrent,
              "loopback": loopback() != nil, "active": !callProcesses(kakao: kakao).isEmpty,
              "loopbackOther": otherLoopbacks(), "defaultUsesLoopback": defaultUsesLoopback(includeInput: false)])
    case "kakao-route-status":
        guard let device = loopback() else { emit(["issue": "loopback"]); break }
        guard let process = callProcesses(kakao: kakao).first else { emit(["issue": "phone-audio"]); break }
        emit(["issue": routeIssue(process, device, kakao: kakao) ?? "ready"])
    default: runAudio(kakao: kakao)
    }
default:
    if #available(macOS 26, *) { run() } else { exit(2) }
}
