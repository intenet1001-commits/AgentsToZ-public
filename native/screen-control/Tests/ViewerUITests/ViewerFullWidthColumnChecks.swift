#if os(macOS)
import AppKit
import XCTest
import ScreenControlCore
@testable import AgentsToZViewer

/// The session window's rows span the window (2026-11-21): with `alignment = .width` the shortcut row was laid out 493 pt
/// to the right on a live 1280 pt window and 「다른 Mac 선택…」「화면 캡처…」「파일 보내기…」 were past its edge.
final class ViewerFullWidthColumnChecks: XCTestCase {
    @MainActor
    func testRowsSpanTheWindowAndTrailingButtonsStayInside() throws {
        _ = NSApplication.shared
        func button(_ title: String) -> NSButton { let b = NSButton(title: title, target: nil, action: nil); b.bezelStyle = .rounded; return b }
        let toolbar = NSStackView(views: [NSTextField(labelWithString: "입력 대상: 최천성’s MacBook Pro · Mac")])
        for title in ["텍스트 입력", "입력 일시 정지", "끊기"] { toolbar.addView(button(title), in: .trailing) }
        let shortcuts = NSStackView(views: ["⌘Tab", "⌘Space", "Mission Control", "◀ Spaces", "Spaces ▶"].map(button))
        shortcuts.edgeInsets = NSEdgeInsets(top: 0, left: 12, bottom: 8, right: 12)
        let sendFiles = button("파일 보내기…")
        // Every file action at once, as after a send: 「상대 Mac에서 열기」 and 가져오기 (2026-11-22) beside it.
        let pullFiles = button(ViewerPullText.button)
        for view in [button("다른 Mac 선택…"), button("화면 캡처…"), sendFiles, button(ViewerFileText.openOnMac), pullFiles] {
            shortcuts.addView(view, in: .trailing)
        }
        let hint = NSStackView()
        hint.setViews([NSTextField(labelWithString: "원격 화면을 직접 조작할 수 있습니다.")], in: .leading)
        let video = NSView()
        video.translatesAutoresizingMaskIntoConstraints = false
        let column = ViewerFullWidthColumn(rows: [toolbar, hint, shortcuts, video])
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 852), styleMask: [.titled, .resizable],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = column
        defer { window.close() }

        func assertRows(inset: CGFloat, _ label: String) {
            column.layoutSubtreeIfNeeded()
            let width = column.bounds.width
            for row in column.arrangedSubviews where !row.isHidden {
                XCTAssertEqual(row.frame.minX, inset, accuracy: 0.5, "\(label): \(row) starts at the inset")
                XCTAssertEqual(row.frame.width, width - 2 * inset, accuracy: 0.5, "\(label): \(row) spans the column")
            }
            XCTAssertLessThanOrEqual(sendFiles.convert(sendFiles.bounds, to: nil).maxX, window.contentLayoutRect.width,
                                     "\(label): 파일 보내기… is inside the window")
            XCTAssertGreaterThan(sendFiles.convert(sendFiles.bounds, to: nil).minX, 0, "\(label): 파일 보내기… is laid out")
            XCTAssertLessThanOrEqual(pullFiles.convert(pullFiles.bounds, to: nil).maxX, window.contentLayoutRect.width,
                                     "\(label): \(ViewerPullText.button) is inside the window")
            XCTAssertGreaterThanOrEqual(pullFiles.convert(pullFiles.bounds, to: nil).minX,
                                        sendFiles.convert(sendFiles.bounds, to: nil).maxX, "\(label): it does not cover 파일 보내기…")
        }
        assertRows(inset: 0, "first layout")

        // Hiding detaches a row and drops its constraints; it must span the (now wider) window again when it comes back.
        shortcuts.isHidden = true
        column.layoutSubtreeIfNeeded()
        XCTAssertTrue(column.detachedViews.contains(shortcuts), "a hidden row is detached")
        window.setContentSize(NSSize(width: 1500, height: 852))
        shortcuts.isHidden = false
        assertRows(inset: 0, "shown again after a resize")

        column.edgeInsets = NSEdgeInsets(top: 0, left: 16, bottom: 0, right: 16)
        assertRows(inset: 16, "after changing the insets")
    }

    /// The link row (2-V, 2026-11-22) spans the column under the picture, and a long line truncates instead of pushing
    /// 「다시 연결」 past the window's edge.
    @MainActor
    func testTheLinkRowSpansTheWindowAndKeepsReconnectInside() throws {
        _ = NSApplication.shared
        let toggle = NSButton(title: ScreenLinkText.details, target: nil, action: nil)
        let again = NSButton(title: ScreenLinkText.reconnect, target: nil, action: nil)
        let row = ViewerLinkRow(toggle: toggle, reconnect: again)
        let toolbar = NSStackView(views: [NSTextField(labelWithString: "입력 대상: 최천성’s MacBook Pro · Mac")])
        let video = NSView()
        video.translatesAutoresizingMaskIntoConstraints = false
        let column = ViewerFullWidthColumn(rows: [toolbar, video, row])
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 852), styleMask: [.titled, .resizable],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = column
        defer { window.close() }

        let stalled = ScreenLinkSnapshot(measures: true, roundTrip: .milliseconds(84), unanswered: .seconds(9), frameAge: .seconds(12),
                                         videoDirect: true)
        let long = Array(repeating: ScreenLinkText.line(.community, stalled), count: 6).joined(separator: " · ")
        let lines = ScreenLinkText.detailLines(.community, stalled, timeline: nil, lastProblem: ScreenLinkText.stall(.seconds(9), recovered: false))
        row.details.isHidden = false
        row.show(line: long, details: lines, reconnect: true)
        for width: CGFloat in [1280, 900] {
            window.setContentSize(NSSize(width: width, height: 852))
            column.layoutSubtreeIfNeeded()
            let label = "\(Int(width)) pt"
            XCTAssertEqual(row.frame.minX, 0, accuracy: 0.5, label)
            XCTAssertEqual(row.frame.width, column.bounds.width, accuracy: 0.5, "\(label): the row spans the column")
            let button = again.convert(again.bounds, to: nil), line = row.line.convert(row.line.bounds, to: nil)
            XCTAssertFalse(again.isHidden)
            XCTAssertGreaterThan(button.width, 0, "\(label): 다시 연결 is laid out")
            XCTAssertLessThanOrEqual(button.maxX, window.contentLayoutRect.width, "\(label): 다시 연결 is inside the window")
            XCTAssertLessThanOrEqual(line.maxX, toggle.convert(toggle.bounds, to: nil).minX, "\(label): the line truncates before 자세히")
            XCTAssertLessThanOrEqual(toggle.convert(toggle.bounds, to: nil).maxX, button.minX, "\(label): 자세히 does not cover 다시 연결")
            XCTAssertLessThanOrEqual(row.details.convert(row.details.bounds, to: nil).maxX, window.contentLayoutRect.width,
                                     "\(label): the details wrap inside the window")
        }
        XCTAssertEqual(row.details.stringValue, lines.joined(separator: "\n"))
        row.show(line: "경로 Cloudflare 중계 · 왕복 84ms", details: lines, reconnect: false)
        XCTAssertTrue(again.isHidden, "not offered: no button")
    }

    /// No Viewer stack goes back to the alignment that adds no horizontal constraint.
    func testNoViewerStackUsesWidthAlignment() throws {
        let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("Sources/AgentsToZViewer")
        let files = try FileManager.default.contentsOfDirectory(at: sources, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "swift" }
        XCTAssertFalse(files.isEmpty)
        for file in files {
            let code = try String(contentsOf: file, encoding: .utf8).split(separator: "\n")
                .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            XCTAssertFalse(code.contains { $0.contains("alignment = .width") }, "\(file.lastPathComponent) uses ViewerFullWidthColumn instead")
        }
        let session = try String(contentsOf: sources.appendingPathComponent("SessionWindow.swift"), encoding: .utf8)
        XCTAssertTrue(session.contains("ViewerFullWidthColumn(rows: [toolbar, remoteInputHint, inputHoldBanner, shortcuts, video"))
    }
}
#endif
