#if os(macOS)
import AppKit
import ScreenControlCore

/// The open panel 가져오기 shows on this Mac (ScreenFilePull.swift): files only, several at once, never a folder, and it
/// names the Mac they go to. The person at the Viewer works it through the picture, as any other window here; what they
/// pick is the only thing this Mac sends. It stays in the picture (no `sharingType = .none`), or nobody could use it.
@MainActor
public enum ScreenFilePullPanel {
    public static func message(receiver: String) -> String {
        "고른 파일을 「\(receiver)」에 보냅니다. 파일만 보낼 수 있고, 한 번에 \(ScreenFileMessage.maxPullFiles)개, 파일마다 4GB까지입니다."
    }

    public static func title(receiver: String) -> String { "「\(receiver)」에 파일 보내기" }

    /// What the person picked, or nil when they closed the panel. The panel closes when the calling task is cancelled
    /// (the Viewer cancelled, the session ended, or the person here paused remote input).
    public static func pick(receiver: String) async -> [URL]? {
        let box = Box()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { (done: CheckedContinuation<[URL]?, Never>) in
                guard !Task.isCancelled else { return done.resume(returning: nil) }
                let panel = NSOpenPanel()
                panel.canChooseFiles = true
                panel.canChooseDirectories = false
                panel.allowsMultipleSelection = true
                // A link or alias stays what it is, so the Screen refuses it rather than sending what it points to.
                panel.resolvesAliases = false
                panel.canCreateDirectories = false
                panel.title = title(receiver: receiver)
                panel.prompt = "보내기"
                panel.message = message(receiver: receiver)
                box.panel = panel
                // This app has no Dock icon; it comes to the front the way its other windows do (ScreenApp.swift).
                NSApp.activate()
                panel.begin { response in
                    let urls = MainActor.assumeIsolated { () -> [URL]? in
                        box.panel = nil
                        return response == .OK ? panel.urls : nil
                    }
                    done.resume(returning: urls)
                }
                panel.orderFrontRegardless()
            }
        } onCancel: {
            Task { @MainActor in box.cancel() }
        }
    }

    @MainActor private final class Box {
        var panel: NSOpenPanel?
        func cancel() {
            panel?.cancel(nil)
            panel = nil
        }
    }
}
#endif
