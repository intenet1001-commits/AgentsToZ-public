import Foundation
#if !CORE_CHECKS
@testable import AgentsToZCore
#endif

/// SDK-free decisions. These checks do not claim to observe an iPhone microphone, CallKit or audio hardware.
struct CallAudioOwnershipChecks {
    private typealias Model = CallAudioOwnership
    private func refused(_ expected: Model.Failure, _ operation: () throws -> Void) throws {
        do { try operation(); throw CheckFailure.failed("expected ownership refusal") }
        catch let error as Model.Failure { try checkEqual(error, expected) }
    }
    func runAll() throws {
        try callActivationDoesNotStartCapture()
        try preparingCaptureKeepsOwnerThroughCancellation()
        try playbackPreparationAlsoPreventsHandoff()
        try oldNavigationCannotReleaseNewOwner()
        try muteKeepsTheVoiceSessionOwner()
        try nativeDeactivationCannotReviveTheCall()
        try unknownTeardownRequiresNativeEvidence()
        try preparationRecordsAreBounded()
        try wrongOwnerCannotConsumeSystemActivation()
        try duplicateReleaseDoesNotRepeatStopEffects()
    }
    private func callActivationDoesNotStartCapture() throws {
        var model = Model(); let lease = try model.reserve(.call(id: UUID()))
        try checkFalse(model.allowsMedia(lease))
        try refused(.notActivated) { _ = try model.beginPreparation(lease, resource: .capture) }
        try model.systemActivated(lease)
        try checkTrue(model.allowsMedia(lease)); try checkEqual(model.snapshot?.pendingPreparations, 0)
        try checkEqual(model.snapshot?.captureActive, false); try checkEqual(model.snapshot?.playbackActive, false)
        try refused(.busy) { _ = try model.reserve(.webView(id: UUID(), navigationEpoch: 1)) }
    }
    private func preparingCaptureKeepsOwnerThroughCancellation() throws {
        var model = Model(); let lease = try model.reserve(.webView(id: UUID(), navigationEpoch: 1))
        let pending = try model.beginPreparation(lease, resource: .capture)
        try checkEqual(model.requestRelease(lease), .stopMedia(lease))
        try checkFalse(model.completeRelease(lease, nativeIdle: true))
        try refused(.busy) { _ = try model.reserve(.call(id: UUID())) }
        try checkEqual(model.preparationFinished(lease, token: pending, running: true), .stopMedia(lease))
        try checkFalse(model.allowsMedia(lease)); try checkFalse(model.completeRelease(lease, nativeIdle: true))
        try model.resourceStopped(lease, resource: .capture)
        try checkFalse(model.completeRelease(lease, nativeIdle: false))
        try checkTrue(model.completeRelease(lease, nativeIdle: true)); try checkTrue(model.snapshot == nil)
    }
    private func playbackPreparationAlsoPreventsHandoff() throws {
        var model = Model(); let lease = try model.reserve(.webView(id: UUID(), navigationEpoch: 1))
        let pending = try model.beginPreparation(lease, resource: .playback)
        _ = try model.requestRelease(lease)
        try checkFalse(model.completeRelease(lease, nativeIdle: true))
        try checkEqual(model.preparationFinished(lease, token: pending, running: true), .stopMedia(lease))
        try checkFalse(model.completeRelease(lease, nativeIdle: true))
        try model.resourceStopped(lease, resource: .playback)
        try checkTrue(model.completeRelease(lease, nativeIdle: true))
    }
    private func oldNavigationCannotReleaseNewOwner() throws {
        var model = Model(); let view = UUID(), old = try model.reserve(.webView(id: view, navigationEpoch: 1))
        let pending = try model.beginPreparation(old, resource: .capture)
        _ = try model.preparationFinished(old, token: pending, running: false)
        _ = try model.requestRelease(old); try checkTrue(model.completeRelease(old, nativeIdle: true))
        let new = try model.reserve(.webView(id: view, navigationEpoch: 2)); let before = model.snapshot
        try refused(.staleLease) { _ = try model.preparationFinished(old, token: pending, running: true) }
        try refused(.staleLease) { _ = try model.completeRelease(old, nativeIdle: true) }
        try checkEqual(model.snapshot, before); try checkTrue(model.allowsMedia(new)); try checkTrue(new.generation > old.generation)
    }
    private func muteKeepsTheVoiceSessionOwner() throws {
        var model = Model(); let lease = try model.reserve(.webView(id: UUID(), navigationEpoch: 1))
        let microphone = try model.beginPreparation(lease, resource: .capture)
        let speaker = try model.beginPreparation(lease, resource: .playback)
        _ = try model.preparationFinished(lease, token: microphone, running: true)
        _ = try model.preparationFinished(lease, token: speaker, running: true)
        try model.resourceStopped(lease, resource: .capture)
        try refused(.busy) { _ = try model.reserve(.call(id: UUID())) }
        let resume = try model.beginPreparation(lease, resource: .capture)
        _ = try model.preparationFinished(lease, token: resume, running: true)
        try checkEqual(model.snapshot?.lease, lease); try checkEqual(model.snapshot?.playbackActive, true)
    }
    private func nativeDeactivationCannotReviveTheCall() throws {
        var model = Model(); let lease = try model.reserve(.call(id: UUID())); try model.systemActivated(lease)
        let capture = try model.beginPreparation(lease, resource: .capture)
        _ = try model.preparationFinished(lease, token: capture, running: true)
        try checkEqual(model.systemDeactivated(lease), .stopMedia(lease))
        try checkFalse(model.allowsMedia(lease))
        try refused(.notActivated) { try model.systemActivated(lease) }
        try checkFalse(model.completeRelease(lease, nativeIdle: true))
        try model.resourceStopped(lease, resource: .capture); try checkTrue(model.completeRelease(lease, nativeIdle: true))
    }
    private func unknownTeardownRequiresNativeEvidence() throws {
        var model = Model(); let lease = try model.reserve(.webView(id: UUID(), navigationEpoch: 1))
        _ = try model.requestRelease(lease); try model.teardownUnconfirmed(lease)
        for _ in 0..<20 { try checkFalse(model.completeRelease(lease, nativeIdle: false)) }
        try checkEqual(model.snapshot?.phase, .unconfirmed)
        try refused(.busy) { _ = try model.reserve(.call(id: UUID())) }
        try checkTrue(model.completeRelease(lease, nativeIdle: true))
    }
    private func preparationRecordsAreBounded() throws {
        var model = Model(); let lease = try model.reserve(.webView(id: UUID(), navigationEpoch: 1))
        _ = try model.beginPreparation(lease, resource: .capture); _ = try model.beginPreparation(lease, resource: .playback)
        for _ in 0..<100 { try refused(.resourceBusy) { _ = try model.beginPreparation(lease, resource: .capture) } }
        try checkEqual(model.snapshot?.pendingPreparations, 2)
    }
    private func wrongOwnerCannotConsumeSystemActivation() throws {
        var model = Model(); let web = try model.reserve(.webView(id: UUID(), navigationEpoch: 1)); let before = model.snapshot
        try refused(.notActivated) { try model.systemActivated(web) }; try checkEqual(model.snapshot, before)
        try refused(.releaseNotStarted) { _ = try model.completeRelease(web, nativeIdle: true) }
    }
    private func duplicateReleaseDoesNotRepeatStopEffects() throws {
        var model = Model(); let lease = try model.reserve(.call(id: UUID())); try model.systemActivated(lease)
        try checkEqual(model.requestRelease(lease), .stopMedia(lease)); try checkEqual(model.requestRelease(lease), .none)
        try checkFalse(model.completeRelease(lease, nativeIdle: true))
        try checkEqual(model.systemDeactivated(lease), .none); try checkTrue(model.completeRelease(lease, nativeIdle: true))
    }
}

#if !CORE_CHECKS
import XCTest
final class CallAudioOwnershipTests: XCTestCase {
    func testDeviceOwnershipJourneys() throws { try CallAudioOwnershipChecks().runAll() }
}
#endif
