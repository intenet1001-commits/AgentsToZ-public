#if os(macOS)
import Foundation
import ScreenControlCore
import XCTest
@testable import AgentsToZViewer

/// What the session window says after 가져오기 (ScreenFilePull.swift): where the files are, what was left out and why it
/// stopped, in this Mac's words. It never offers to open anything.
final class ViewerPullTextChecks: XCTestCase {
    func testSummariesSayWhereFilesAreAndWhyAPullStopped() {
        let saved = [URL(fileURLWithPath: "/tmp/a.txt"), URL(fileURLWithPath: "/tmp/b.txt")]
        XCTAssertEqual(ViewerPullText.summary(ScreenFilePullResult(saved: saved)),
                       "파일 2개를 가져왔습니다. 이 Mac의 「AgentsToZ 받은 파일」 폴더에 있습니다.")
        XCTAssertEqual(ViewerPullText.summary(ScreenFilePullResult()), "가져온 파일이 없습니다.")
        let mixed = ViewerPullText.summary(ScreenFilePullResult(saved: saved, refused: [.noSpace], skipped: 3, end: .stopped(.notAllowed)))
        XCTAssertTrue(mixed.contains("파일 2개를 가져왔습니다"))
        XCTAssertTrue(mixed.contains("1개는 가져오지 못했습니다: 이 Mac의 저장 공간이 부족합니다."))
        XCTAssertTrue(mixed.contains("고른 것 중 3개는 빠졌습니다"))
        XCTAssertTrue(mixed.hasSuffix(ScreenFilePullStop.notAllowed.text))
        for end: ScreenFilePullEnd in [.cancelled, .expired, .mismatched, .sessionEnded, .stopped(.cancelled), .stopped(.readFailed)] {
            let text = ViewerPullText.summary(ScreenFilePullResult(end: end))
            XCTAssertFalse(text.isEmpty, "\(end)")
            XCTAssertFalse(text.contains("가져온 파일이 없습니다"), "\(end) says why it stopped")
        }
        XCTAssertEqual(ViewerPullText.progress(ScreenFilePullProgress(index: 2, count: 3, name: "보고서.pdf", received: 50, size: 200)),
                       "가져오는 중 (2/3): 보고서.pdf 25%")
        XCTAssertEqual(ViewerPullText.progress(ScreenFilePullProgress(index: 1, count: 1, name: "빈 파일", received: 0, size: 0)),
                       "가져오는 중: 빈 파일 100%")
        // Shown only in Finder: no word here offers to open or run what arrived.
        for text in [ViewerPullText.button, ViewerPullText.reveal, ViewerPullText.help, ViewerPullText.revealHelp] {
            XCTAssertFalse(text.contains("실행"), text)
        }
        XCTAssertTrue(ViewerPullText.help.contains("열지 않습니다"))
    }
}
#endif
