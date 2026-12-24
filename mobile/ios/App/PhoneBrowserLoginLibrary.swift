import AgentsToZCore
import Foundation
import LocalAuthentication
import Security
import SwiftUI

private struct BrowserSavedLogin: Codable, Sendable {
    var username = ""
    var password = ""

    var valid: Bool {
        !username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && username.utf8.count <= 512
            && !password.isEmpty && password.utf8.count <= 4096
    }
}

private func loginOrigin(_ address: String) -> String? {
    let input = address.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !input.isEmpty, input.utf8.count <= 2048,
          !input.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }),
          !input.contains("\\"),
          !input.contains("://") || input.lowercased().hasPrefix("https://"),
          let browserURL = AZBrowserNavigation.address(input.lowercased().hasPrefix("https://") ? input : "https://" + input),
          var parts = URLComponents(url: browserURL, resolvingAgainstBaseURL: false),
          let host = parts.host else { return nil }
    parts.host = host.lowercased()
    if parts.port == 443 { parts.port = nil }
    parts.path = ""
    parts.query = nil
    parts.fragment = nil
    return parts.url?.absoluteString
}

private actor PhoneBrowserLoginVault {
    private static let service = "com.intenet.agentstoz.browser.login"
    static let maximum = 100

    enum Failure: Error {
        case locked, unavailable, invalid, limit, exists
    }

    private var context: LAContext?
    private var generation = 0

    func unlock() async throws -> [String] {
        let authentication = LAContext()
        authentication.localizedReason = "저장한 웹사이트 로그인 확인"
        let expected = generation
        guard try await authentication.evaluatePolicy(.deviceOwnerAuthentication,
            localizedReason: authentication.localizedReason), generation == expected else {
            authentication.invalidate()
            throw Failure.locked
        }
        context?.invalidate()
        context = authentication
        return try list()
    }

    func lock() {
        generation += 1
        context?.invalidate()
        context = nil
    }

    private func query(origin: String? = nil) throws -> [String: Any] {
        guard let context else { throw Failure.locked }
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
            kSecAttrSynchronizable as String: false,
            kSecUseAuthenticationContext as String: context,
        ]
        if let origin { query[kSecAttrAccount as String] = origin }
        return query
    }

    private func list() throws -> [String] {
        var query = try query()
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        var value: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &value)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let rows = value as? [[String: Any]] else { throw Failure.unavailable }
        return rows.compactMap { row in
            guard let origin = row[kSecAttrAccount as String] as? String, loginOrigin(origin) == origin else { return nil }
            return origin
        }.sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
    }

    func read(_ origin: String) throws -> BrowserSavedLogin {
        var query = try query(origin: origin)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &value)
        guard status == errSecSuccess, let data = value as? Data,
              let login = try? JSONDecoder().decode(BrowserSavedLogin.self, from: data), login.valid else {
            throw Failure.unavailable
        }
        return login
    }

    func save(_ login: BrowserSavedLogin, at origin: String, replacing: Bool) throws -> [String] {
        guard loginOrigin(origin) == origin, login.valid else { throw Failure.invalid }
        let query = try query(origin: origin)
        let data = try JSONEncoder().encode(login)
        if replacing {
            let status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
            guard status == errSecSuccess else { throw Failure.unavailable }
            return try list()
        }

        let sites = try list()
        guard !sites.contains(origin) else { throw Failure.exists }
        guard sites.count < Self.maximum else { throw Failure.limit }
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
                                                         .userPresence, nil) else { throw Failure.unavailable }
        var item = query
        item[kSecAttrAccessControl as String] = access
        item[kSecValueData as String] = data
        let status = SecItemAdd(item as CFDictionary, nil)
        if status == errSecDuplicateItem { throw Failure.exists }
        guard status == errSecSuccess else { throw Failure.unavailable }
        return try list()
    }

    func remove(_ origin: String) throws -> [String] {
        let status = SecItemDelete(try query(origin: origin) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure.unavailable }
        return try list()
    }
}

struct PhoneBrowserLoginLibrary: View {
    @Environment(\.scenePhase) private var scenePhase
    let currentSite: URL?
    let open: (URL) -> Void
    @State private var vault = PhoneBrowserLoginVault()
    @State private var sites: [String]?
    @State private var filter = ""
    @State private var editor: LoginEditor?
    @State private var busy = false
    @State private var error: String?
    @State private var generation = 0

    private struct LoginEditor: Identifiable {
        let id = UUID()
        let existingOrigin: String?
        var address: String
        var login = BrowserSavedLogin()
    }

    var body: some View {
        Group {
            if let sites {
                List {
                    if let error { Text(error).foregroundStyle(.red) }
                    if sites.isEmpty {
                        Text("저장한 로그인이 없습니다.")
                            .foregroundStyle(.secondary)
                    }
                    let matches = sites.filter { filter.isEmpty || $0.localizedCaseInsensitiveContains(filter) }
                    if !sites.isEmpty && matches.isEmpty {
                        Text("검색 결과가 없습니다.").foregroundStyle(.secondary)
                    }
                    ForEach(matches, id: \.self) { site in
                        Button {
                            run { _ in try await edit(site) }
                        } label: {
                            Label(URL(string: site)?.host ?? site, systemImage: "key")
                                .foregroundStyle(.primary)
                        }
                        .disabled(busy)
                    }
                }
                .searchable(text: $filter, prompt: "사이트 검색")
                .toolbar {
                    ToolbarItem(placement: .primaryAction) {
                        Button("로그인 추가", systemImage: "plus") {
                            editor = LoginEditor(existingOrigin: nil, address: currentSite.flatMap { loginOrigin($0.absoluteString) } ?? "")
                        }.disabled(busy)
                    }
                }
            } else {
                VStack(spacing: 14) {
                    Image(systemName: "lock.shield").font(.largeTitle).accessibilityHidden(true)
                    Text("저장한 로그인은 이 기기의 키체인에 보관합니다.")
                        .multilineTextAlignment(.center).foregroundStyle(.secondary)
                    Button("기기 인증으로 열기") {
                        run { expected in
                            let unlocked = try await vault.unlock()
                            if generation == expected { sites = unlocked }
                        }
                    }.buttonStyle(.borderedProminent).disabled(busy)
                    if let error { Text(error).foregroundStyle(.red) }
                }.padding(24)
            }
        }
        .navigationTitle("저장한 로그인")
        .navigationBarTitleDisplayMode(.inline)
        .privacySensitive()
        .sheet(item: $editor) { value in
            PhoneBrowserLoginEditor(origin: value.existingOrigin, address: value.address, login: value.login, busy: busy,
                error: error, save: { address, login in
                    run { expected in
                        guard let origin = value.existingOrigin ?? loginOrigin(address) else { throw PhoneBrowserLoginVault.Failure.invalid }
                        let updated = try await vault.save(login, at: origin, replacing: value.existingOrigin != nil)
                        guard generation == expected else { return }
                        sites = updated
                        editor = nil
                    }
                }, remove: {
                    guard let origin = value.existingOrigin else { return }
                    run { expected in
                        let updated = try await vault.remove(origin)
                        guard generation == expected else { return }
                        sites = updated
                        editor = nil
                    }
                }, open: {
                    if let origin = value.existingOrigin, let url = URL(string: origin) { open(url) }
                })
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { lock() }
        }
        .onDisappear { lock() }
    }

    private func edit(_ site: String) async throws {
        let expected = generation
        let login = try await vault.read(site)
        guard generation == expected else { return }
        editor = LoginEditor(existingOrigin: site, address: site, login: login)
    }

    private func lock() {
        generation += 1
        sites = nil
        filter = ""
        editor = nil
        error = nil
        busy = false
        Task { await vault.lock() }
    }

    private func run(_ operation: @escaping @MainActor (Int) async throws -> Void) {
        guard !busy else { return }
        busy = true
        error = nil
        let expected = generation
        Task {
            defer { if generation == expected { busy = false } }
            do {
                try await operation(expected)
            } catch {
                guard generation == expected else { return }
                if let authentication = error as? LAError, [.userCancel, .systemCancel, .appCancel].contains(authentication.code) { return }
                let message: String
                switch error {
                case PhoneBrowserLoginVault.Failure.invalid:
                    message = "HTTPS 사이트 주소와 아이디, 비밀번호를 확인하세요."
                case PhoneBrowserLoginVault.Failure.limit:
                    message = "최대 100개의 로그인을 저장할 수 있습니다."
                case PhoneBrowserLoginVault.Failure.exists:
                    message = "이 사이트의 로그인이 이미 있습니다. 목록에서 열어 수정하세요."
                default:
                    message = "키체인을 열지 못했습니다. 이 기기의 암호와 생체 인증(Face ID·Touch ID) 설정을 확인하세요."
                }
                self.error = message
            }
        }
    }
}

private struct PhoneBrowserLoginEditor: View {
    @Environment(\.dismiss) private var dismiss
    let origin: String?
    @State var address: String
    @State var login: BrowserSavedLogin
    let busy: Bool
    let error: String?
    let save: (String, BrowserSavedLogin) -> Void
    let remove: () -> Void
    let open: () -> Void
    @State private var showPassword = false
    @State private var confirmRemove = false

    var body: some View {
        NavigationStack {
            Form {
                TextField("HTTPS 사이트 주소", text: $address)
                    .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .disabled(origin != nil)
                TextField("아이디", text: $login.username)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                if showPassword {
                    TextField("비밀번호", text: $login.password)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                } else {
                    SecureField("비밀번호", text: $login.password)
                }
                Toggle("비밀번호 표시", isOn: $showPassword)
                if origin != nil {
                    Button("사이트 열기", action: open)
                    Button("저장한 로그인 삭제", role: .destructive) { confirmRemove = true }
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .disabled(busy)
            .navigationTitle(origin == nil ? "로그인 추가" : "로그인 수정")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("닫기") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("저장") { save(address, login) }
                        .disabled(busy || !login.valid || (origin == nil && loginOrigin(address) == nil))
                }
            }
            .confirmationDialog("저장한 로그인을 이 기기에서 삭제할까요?", isPresented: $confirmRemove, titleVisibility: .visible) {
                Button("삭제", role: .destructive, action: remove)
            }
        }
        .privacySensitive()
    }
}
