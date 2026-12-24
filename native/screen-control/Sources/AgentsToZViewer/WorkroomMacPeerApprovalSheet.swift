#if os(macOS)
import AppKit
import ScreenControlCore

@MainActor
final class WorkroomMacPeerApprovalSheet {
    private struct Route {
        let deviceID: String
        let ref: String
        let name: String

        init?(_ row: [String: String]) {
            guard Set(row.keys) == ["deviceId", "ref", "name"],
                  let deviceID = row["deviceId"], ViewerMainSelection.isDeviceID(deviceID),
                  let ref = row["ref"], ref.range(of: #"^[0-9a-f]{16}$"#, options: .regularExpression) != nil,
                  let name = row["name"], !name.isEmpty, name.utf8.count <= 240 else { return nil }
            self.deviceID = deviceID
            self.ref = ref
            self.name = name
        }

        @MainActor
        func request(_ operation: String, fields: [String: String] = [:]) async -> Any? {
            await ViewerMainSelection.workroomApproval(
                fields.merging(["operation": operation, "deviceId": deviceID, "ref": ref]) { _, fixed in fixed }
            )
        }
    }

    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 510, height: 335),
                                  styleMask: [.titled], backing: .buffered, defer: false)
    private let rows = NSStackView()
    private let status = NSTextField(wrappingLabelWithString: "")
    private let store = WorkroomMacPeerApprovalStore()
    private var selected: Route?
    private var busy = false
    var closed: () -> Void = {}

    init() {
        window.title = "워크룸 재인증 승인"
        window.isReleasedWhenClosed = false

        let guide = NSTextField(wrappingLabelWithString: "요청한 Mac을 고르세요. 처음 연결할 때는 이 Mac에서 승인 기기 등록을 요청하고, 상대 Mac에서 이 기기를 지정합니다.")
        let all = PresentationButton(title: "Mac 목록") { [weak self] in self?.showRoutes() }
        let reload = PresentationButton(title: "새로 고침") { [weak self] in self?.reload() }
        let close = PresentationButton(title: "닫기") { [weak self] in self?.close() }
        close.keyEquivalent = "\u{1b}"
        let buttons = NSStackView(views: [all, reload, close])

        rows.orientation = .vertical
        rows.alignment = .leading
        rows.spacing = 8
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        let document = FlippedView()
        scroll.documentView = document
        document.translatesAutoresizingMaskIntoConstraints = false
        rows.translatesAutoresizingMaskIntoConstraints = false
        document.addSubview(rows)
        NSLayoutConstraint.activate([
            document.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor),
            rows.leadingAnchor.constraint(equalTo: document.leadingAnchor),
            rows.trailingAnchor.constraint(equalTo: document.trailingAnchor, constant: -12),
            rows.topAnchor.constraint(equalTo: document.topAnchor),
            rows.bottomAnchor.constraint(equalTo: document.bottomAnchor),
        ])
        scroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 150).isActive = true
        let column = ViewerFullWidthColumn(rows: [guide, status, scroll, buttons])
        column.edgeInsets = NSEdgeInsets(top: 16, left: 20, bottom: 16, right: 20)
        column.spacing = 10
        window.contentView = column
    }

    func begin(on parent: NSWindow) {
        parent.beginSheet(window)
        showRoutes()
    }

    private func close() {
        window.sheetParent?.endSheet(window)
        window.orderOut(nil)
        closed()
    }

    private func clearRows() {
        for row in rows.arrangedSubviews {
            rows.removeArrangedSubview(row)
            row.removeFromSuperview()
        }
    }

    private func run(_ message: String, _ work: @escaping @MainActor (WorkroomMacPeerApprovalSheet) async -> Void) {
        guard !busy, window.sheetParent != nil else { return }
        busy = true
        status.stringValue = message
        clearRows()
        Task { [weak self] in
            guard let self, self.window.sheetParent != nil else { return }
            defer { self.busy = false }
            await work(self)
        }
    }

    private func reload() {
        if let selected { showInbox(selected) } else { showRoutes() }
    }

    private func showRoutes() {
        run("등록된 Mac을 확인하는 중…") { sheet in
            sheet.selected = nil
            let reply = await ViewerMainSelection.workroomApproval(["operation": "routes"]) as? [String: [[String: String]]]
            guard sheet.window.sheetParent != nil else { return }
            guard let routes = reply?["routes"] else {
                sheet.status.stringValue = "이 Mac에서 최신 AgentsToZ를 열고 다시 확인하세요."
                return
            }
            let available = routes.compactMap(Route.init)
            sheet.status.stringValue = available.isEmpty ? "워크룸 승인에 사용할 수 있는 등록 Mac이 없습니다." : "요청을 보낸 Mac을 고르세요."
            for route in available {
                let button = PresentationButton(title: "\(route.name) · 요청 보기") { [weak sheet] in sheet?.showInbox(route) }
                sheet.rows.addArrangedSubview(button)
            }
        }
    }

    private func showInbox(_ route: Route) {
        run("\(route.name)의 승인 요청을 확인하는 중…") { sheet in
            sheet.selected = route
            do {
                guard let key = try sheet.store.pinnedFingerprint(deviceID: route.deviceID) else {
                    sheet.showRegistration(route)
                    return
                }
                let inbox = await route.request("inbox", fields: ["fingerprint": key]) as? [[String: Any]]
                guard sheet.window.sheetParent != nil else { return }
                guard let inbox else {
                    sheet.showRegistration(route)
                    return
                }
                var visible = 0
                for entry in inbox {
                    guard Set(entry.keys) == ["challenge", "signature"],
                          let fields = entry["challenge"] as? [String: Any], let signature = entry["signature"] as? String,
                          let json = try? JSONSerialization.data(withJSONObject: fields),
                          let request = try? WorkroomPeerApprovalChallenge(json: json),
                          (try? sheet.store.verifyForReview(deviceID: route.deviceID, request: request, hostSignature: signature)) != nil
                    else { continue }
                    visible += 1
                    sheet.addRequest(route, request: request, signature: signature)
                }
                sheet.status.stringValue = visible == 0 ? "\(route.name)의 대기 중인 승인 요청이 없습니다." : "\(route.name)의 요청을 확인하세요."
            } catch {
                sheet.status.stringValue = "이 Mac의 승인 키를 확인하지 못했습니다. 키체인 잠금과 Touch ID 설정을 확인하세요."
            }
        }
    }

    private func showRegistration(_ route: Route) {
        status.stringValue = "\(route.name) 연결을 확인하고 이 Mac을 승인 기기로 등록할 수 있습니다."
        rows.addArrangedSubview(HumanButton(title: "이 Mac 등록 요청…") { [weak self] proof in
            self?.register(route, proof: proof)
        })
    }

    private func register(_ route: Route, proof _: HumanProof) {
        run("\(route.name)에 등록을 요청하는 중…") { sheet in
            do {
                let identity = await route.request("identify") as? [String: String]
                guard sheet.window.sheetParent != nil else { return }
                guard let hostID = identity?["hostId"] else { throw WorkroomPeerApprovalError.wrongHost }
                let key = try sheet.store.prepare(deviceID: route.deviceID, hostID: hostID)
                let reply = await route.request("enroll", fields: [
                    "hostId": hostID, "publicKey": ScreenCommunityRequest.base64(key.publicKey),
                ]) as? [String: String]
                guard sheet.window.sheetParent != nil else { return }
                guard let reply, reply["hostId"] == hostID, reply["fingerprint"] == key.fingerprint,
                      let encoded = reply["hostPublicKey"] else { throw WorkroomPeerApprovalError.wrongHost }
                let hostKey = try ScreenCommunityRequest.decodeBase64(encoded, max: 87)
                try sheet.store.pin(deviceID: route.deviceID, hostID: hostID, hostPublicKey: hostKey, approverFingerprint: key.fingerprint)
                let confirmation = await route.request("confirm", fields: ["hostId": hostID, "fingerprint": key.fingerprint]) as? [String: Bool]
                guard sheet.window.sheetParent != nil else { return }
                guard confirmation?["confirmed"] == true else { throw WorkroomPeerApprovalError.wrongHost }
                sheet.status.stringValue = "\(route.name)의 AgentsToZ에서 「워크룸 재인증 승인」 설정을 열고 이 Mac을 승인 기기로 지정하세요."
            } catch {
                sheet.status.stringValue = "등록을 완료하지 못했습니다. 대상 Mac의 연결과 이 Mac의 Touch ID 설정을 확인한 뒤 다시 시도하세요."
            }
        }
    }

    private func addRequest(_ route: Route, request: WorkroomPeerApprovalChallenge, signature: String) {
        let expires = Date(timeIntervalSince1970: Double(request.expiresAt) / 1000).formatted(date: .omitted, time: .standard)
        // A Screen open (2026-12-17) names the requesting device in its label already; a reauth names a Workroom to reopen.
        let label = NSTextField(wrappingLabelWithString: request.isScreenOpen
            ? "\(request.workroomLabel)\n이 기기의 생체 인증 대신 승인 · 만료 \(expires)"
            : "\(request.workroomLabel) · 다시 열기\n요청 iPhone \(request.requesterDeviceId.prefix(8)) · 만료 \(expires)")
        rows.addArrangedSubview(label)
        label.widthAnchor.constraint(equalTo: rows.widthAnchor).isActive = true
        rows.addArrangedSubview(HumanButton(title: "Touch ID로 승인") { [weak self] proof in
            self?.approve(route, request: request, signature: signature, proof: proof)
        })
    }

    private func approve(_ route: Route, request: WorkroomPeerApprovalChallenge, signature: String, proof: HumanProof) {
        run("Touch ID로 이 워크룸을 확인하는 중…") { sheet in
            do {
                let signed = try await sheet.store.approve(deviceID: route.deviceID, request: request, hostSignature: signature,
                                                          hostDisplayName: route.name, proof: proof)
                guard sheet.window.sheetParent != nil else { return }
                let reply = await route.request("approve", fields: [
                    "fingerprint": request.approverKeyFingerprint, "nonce": signed.nonce, "signature": signed.signature,
                ]) as? [String: String]
                guard sheet.window.sheetParent != nil else { return }
                if reply?["requestId"] == request.requestId, reply?["nonce"] == request.nonce, reply?["state"] == "approved" {
                    sheet.status.stringValue = "승인을 보냈습니다. 원래 iPhone에서 같은 워크룸으로 돌아갈 수 있습니다."
                } else {
                    sheet.status.stringValue = "승인 결과를 받지 못했습니다. 원래 iPhone에서 상태를 확인하세요."
                }
            } catch {
                sheet.status.stringValue = "승인이 완료되지 않았습니다. 요청이 남아 있으면 새로 고쳐 다시 확인하세요."
            }
        }
    }
}
#endif
