#import <AppKit/AppKit.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <Security/Security.h>
#include <string.h>

// The file-based login keychain binds items to this app's code identity and has no iCloud synchronization.
static NSString *const VaultService = @"com.portmanager.portmanager.browser-login.v1";
enum VaultResult { Saved = 1, Viewed, Removed, Cancelled, Missing, Invalid, Unavailable, Purged, Expired, FocusLost };
// Added to Saved: which import files were written for the person's other password managers.
enum VaultExport { ExportApple = 16, ExportGoogle = 32, ExportFailed = 64 };
// Neither Apple's Passwords app nor Google Password Manager accepts a write from another app; each imports its own
// CSV format (Apple: Passwords > File > Import; Google: passwords.google.com > Settings > Import). The plaintext files
// live in this user's private temporary folder only until imported, and are removed after ten minutes at the latest.
static NSString *const ImportFolder = @"agentstoz-login-import";
static const int64_t ImportLifetime = 10 * 60;
typedef void (*VaultCallback)(void *, int);

static NSMutableDictionary *FileKeychainQuery(SecKeychainRef keychain) {
    NSMutableDictionary *query = [@{(__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
                                    (__bridge id)kSecAttrService: VaultService,
                                    (__bridge id)kSecMatchSearchList: @[(__bridge id)keychain]} mutableCopy];
    if (@available(macOS 10.15, *)) {
        query[(__bridge id)kSecUseDataProtectionKeychain] = @NO;
    }
    return query;
}

static NSDictionary *ItemQuery(SecKeychainRef keychain, NSString *origin) {
    NSMutableDictionary *query = FileKeychainQuery(keychain);
    query[(__bridge id)kSecAttrAccount] = origin;
    return query;
}

/// One vault entry per slot: a site login is keyed by its origin, an AI account login by `agent:<agent>:<account>`
/// (several accounts share one sign-in site), and an email account used for verification mail by `mail:<address>`.
static NSString *SlotLabel(NSString *slot, NSString *origin) {
    if ([slot hasPrefix:@"agent:"]) return [NSString stringWithFormat:@"AgentsToZ Agent · %@ · %@", [slot substringFromIndex:6], origin];
    if ([slot hasPrefix:@"mail:"]) return [@"AgentsToZ Mail · " stringByAppendingString:[slot substringFromIndex:5]];
    return [@"AgentsToZ Browser · " stringByAppendingString:origin];
}

static int ReadLogin(SecKeychainRef keychain, NSString *origin, NSDictionary **login);

/// The profiles a site login keeps after a save (2026-12-12, each AgentsToZ Browser profile has its keychain). A new login takes
/// the requested scope: the profile it was saved from, or 「*」 only when the person chose every profile. An existing login keeps
/// its own profiles and gains the requested one, and becomes 「*」 only when 「*」 was chosen. A save never narrows a login, and a
/// save that names no scope (an AI's vault request, an older screen) keeps whatever was there. Mirrored by
/// src/browserKeychainProfiles.ts `keychainProfilesAfterSave`.
static NSArray *SavedLoginProfiles(id previous, id requested) {
    NSArray *before = [previous isKindOfClass:[NSArray class]] ? previous : nil;
    if (![requested isKindOfClass:[NSArray class]] || ![(NSArray *)requested count]) return before;
    if ([(NSArray *)requested containsObject:@"*"] || [before containsObject:@"*"]) return @[@"*"];
    NSMutableArray *merged = before ? [before mutableCopy] : [NSMutableArray array];
    for (id key in (NSArray *)requested) if ([key isKindOfClass:[NSString class]] && ![merged containsObject:key]) [merged addObject:key];
    return merged;
}

/// A site login's profile keys, mirrored in its generic attribute (2026-12-12 review) so that 반납 점검 can count logins per
/// profile from attributes alone (`AgentsToZBrowserKeychainProfileCounts`), with no authentication and no secret read. The
/// stored JSON stays the source; both are written in the same call. An empty list is a login no profile uses.
static NSData *ProfilesAttribute(NSArray *profiles) {
    return [NSJSONSerialization dataWithJSONObject:[profiles isKindOfClass:[NSArray class]] ? profiles : @[] options:0 error:NULL];
}

static int SaveLogin(SecKeychainRef keychain, NSString *account, NSString *origin, NSDictionary *login, id scope) {
    NSMutableDictionary *stored = [@{@"username": login[@"username"], @"password": login[@"password"]} mutableCopy];
    NSData *mirror = nil;
    if (![account isEqualToString:origin]) stored[@"origin"] = origin;
    else {
        NSDictionary *previous = nil;
        NSArray *profiles = SavedLoginProfiles(ReadLogin(keychain, account, &previous) == Viewed ? previous[@"browserProfiles"] : nil, scope);
        if (profiles) stored[@"browserProfiles"] = profiles;
        mirror = ProfilesAttribute(profiles);
    }
    NSData *data = [NSJSONSerialization dataWithJSONObject:stored options:0 error:NULL];
    if (!data) return Invalid;
    NSString *label = SlotLabel(account, origin);
    // Legacy SecAccess is the access control mechanism for the file-based macOS keychain.
    SecTrustedApplicationRef app = NULL;
    SecAccessRef access = NULL;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    OSStatus status = SecTrustedApplicationCreateFromPath(NULL, &app);
    if (status == errSecSuccess && app) {
        status = SecAccessCreate((__bridge CFStringRef)label, (__bridge CFArrayRef)@[(__bridge id)app], &access);
    }
#pragma clang diagnostic pop
    if (app) CFRelease(app);
    if (status != errSecSuccess || !access) return Unavailable;

    NSMutableDictionary *item = [ItemQuery(keychain, account) mutableCopy];
    [item removeObjectForKey:(__bridge id)kSecMatchSearchList];
    item[(__bridge id)kSecUseKeychain] = (__bridge id)keychain;
    item[(__bridge id)kSecAttrLabel] = label;
    item[(__bridge id)kSecAttrAccess] = (__bridge id)access;
    item[(__bridge id)kSecValueData] = data;
    if (mirror) item[(__bridge id)kSecAttrGeneric] = mirror;
    status = SecItemAdd((__bridge CFDictionaryRef)item, NULL);
    CFRelease(access);
    if (status == errSecDuplicateItem) {
        NSMutableDictionary *fields = [@{(__bridge id)kSecValueData: data} mutableCopy];
        if (mirror) fields[(__bridge id)kSecAttrGeneric] = mirror;
        status = SecItemUpdate((__bridge CFDictionaryRef)ItemQuery(keychain, account), (__bridge CFDictionaryRef)fields);
    }
    if (status == errSecUserCanceled) return Cancelled;
    return status == errSecSuccess ? Saved : Unavailable;
}

static int ReadLogin(SecKeychainRef keychain, NSString *origin, NSDictionary **login) {
    NSMutableDictionary *query = [ItemQuery(keychain, origin) mutableCopy];
    query[(__bridge id)kSecReturnData] = @YES;
    query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
    CFTypeRef result = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
    if (status == errSecUserCanceled) return Cancelled;
    if (status == errSecItemNotFound) return Missing;
    if (status != errSecSuccess || !result) { NSLog(@"AgentsToZ vault: keychain read status %d", (int)status); return Unavailable; }
    id data = CFBridgingRelease(result);
    if (![data isKindOfClass:[NSData class]] || [(NSData *)data length] > 32 * 1024) return Invalid;
    id fields = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    if (![fields isKindOfClass:[NSDictionary class]] || ![fields[@"username"] isKindOfClass:[NSString class]]
        || ![fields[@"password"] isKindOfClass:[NSString class]]) return Invalid;
    *login = fields;
    return Viewed;
}

typedef void (*VaultSecretCallback)(void *, const unsigned char *, size_t);
// Native app use only, after a consumed native approval. Never expose this function as a webview command.
static int ReadPasswordForUse(SecKeychainRef keychain, NSString *slot, NSString *expectedOrigin, VaultSecretCallback callback, void *arg) {
    BOOL isAgent = [slot hasPrefix:@"agent:"];
    BOOL isMail = [slot hasPrefix:@"mail:"];
    if (!keychain || !callback || (!isAgent && !isMail)) return Invalid;
    NSDictionary *stored = nil;
    int result = ReadLogin(keychain, slot, &stored);
    if (result != Viewed) return result;
    if (isAgent && (![expectedOrigin hasPrefix:@"https://"] || ![stored[@"origin"] isEqualToString:expectedOrigin])) return Invalid;
    if (isMail && ![stored[@"username"] isEqualToString:[slot substringFromIndex:5]]) return Invalid;
    NSData *encoded = [stored[@"password"] dataUsingEncoding:NSUTF8StringEncoding];
    if (!encoded.length || encoded.length > 4096) return Invalid;
    NSMutableData *temporary = [encoded mutableCopy];
    callback(arg, temporary.bytes, temporary.length);
    memset_s(temporary.mutableBytes, temporary.length, 0, temporary.length);
    return Viewed;
}

int AgentsToZBrowserKeychainReadForUse(const char *place, const char *expected, VaultSecretCallback callback, void *arg) {
    @autoreleasepool {
        NSString *slot = place ? [NSString stringWithUTF8String:place] : nil;
        NSString *origin = expected ? [NSString stringWithUTF8String:expected] : nil;
        if (!slot || !origin) return Invalid;
        SecKeychainRef keychain = NULL;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        OSStatus status = SecKeychainCopyDefault(&keychain);
#pragma clang diagnostic pop
        if (status != errSecSuccess || !keychain) return Unavailable;
        int result = ReadPasswordForUse(keychain, slot, origin, callback, arg);
        CFRelease(keychain);
        return result;
    }
}

/// Rewrites one site login with a new profile list, keeping its username and password as they are.
static int WriteLoginProfiles(SecKeychainRef keychain, NSString *origin, NSDictionary *login, NSArray *profiles) {
    NSMutableDictionary *entry = [login mutableCopy];
    entry[@"browserProfiles"] = profiles;
    NSData *encoded = [NSJSONSerialization dataWithJSONObject:entry options:0 error:NULL];
    if (!encoded) return Invalid;
    NSData *mirror = ProfilesAttribute(profiles);
    if (!mirror) return Invalid;
    OSStatus status = SecItemUpdate((__bridge CFDictionaryRef)ItemQuery(keychain, origin),
        (__bridge CFDictionaryRef)@{(__bridge id)kSecValueData: encoded, (__bridge id)kSecAttrGeneric: mirror});
    if (status == errSecUserCanceled) return Cancelled;
    return status == errSecSuccess ? Saved : Unavailable;
}

static int ScopeSiteLogin(SecKeychainRef keychain, NSString *origin, NSArray<NSString *> *profiles) {
    if (!profiles.count) return Invalid;
    NSDictionary *login = nil;
    int found = ReadLogin(keychain, origin, &login);
    if (found != Viewed) return found;
    return WriteLoginProfiles(keychain, origin, login, profiles);
}

/// The profile and origin come from the focused native view after a device-owner prompt.
int AgentsToZBrowserKeychainReadSiteField(const char *site, const char *scope, int username, VaultSecretCallback callback, void *arg) {
    @autoreleasepool {
        NSString *origin = site ? [NSString stringWithUTF8String:site] : nil;
        NSString *profile = scope ? [NSString stringWithUTF8String:scope] : nil;
        if (![origin hasPrefix:@"https://"] || !profile.length || !callback) return Invalid;
        SecKeychainRef keychain = NULL;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        OSStatus status = SecKeychainCopyDefault(&keychain);
#pragma clang diagnostic pop
        if (status != errSecSuccess || !keychain) return Unavailable;
        NSDictionary *entry = nil;
        int result = ReadLogin(keychain, origin, &entry);
        CFRelease(keychain);
        if (result != Viewed) return result;
        NSArray *allowed = entry[@"browserProfiles"];
        if (![allowed isKindOfClass:[NSArray class]] || (![allowed containsObject:@"*"] && ![allowed containsObject:profile])) return Invalid;
        NSMutableData *secret = [[entry[username ? @"username" : @"password"] dataUsingEncoding:NSUTF8StringEncoding] mutableCopy];
        if (!secret.length || secret.length > 4096) return Invalid;
        callback(arg, secret.bytes, secret.length);
        memset_s(secret.mutableBytes, secret.length, 0, secret.length);
        return Viewed;
    }
}

static int RemoveLogin(SecKeychainRef keychain, NSString *origin) {
    OSStatus status = SecItemDelete((__bridge CFDictionaryRef)ItemQuery(keychain, origin));
    if (status == errSecItemNotFound) return Missing;
    if (status == errSecUserCanceled) return Cancelled;
    return status == errSecSuccess ? Removed : Unavailable;
}

static NSURL *ImportRoot(void) {
    return [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:ImportFolder] isDirectory:YES];
}

void AgentsToZBrowserKeychainPurge(void) {
    [[NSFileManager defaultManager] removeItemAtURL:ImportRoot() error:NULL];
}

static NSString *CsvField(NSString *value) {
    return [NSString stringWithFormat:@"\"%@\"", [value stringByReplacingOccurrencesOfString:@"\"" withString:@"\"\""]];
}

static NSString *CsvRow(NSArray<NSString *> *fields) {
    NSMutableArray *quoted = [NSMutableArray arrayWithCapacity:fields.count];
    for (NSString *field in fields) [quoted addObject:CsvField(field)];
    return [[quoted componentsJoinedByString:@","] stringByAppendingString:@"\r\n"];
}

static BOOL WritePrivate(NSURL *file, NSString *text) {
    NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
    if (!data || ![data writeToURL:file options:NSDataWritingWithoutOverwriting error:NULL]) return NO;
    [[NSFileManager defaultManager] setAttributes:@{NSFilePosixPermissions: @0600} ofItemAtPath:file.path error:NULL];
    [file setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:NULL];
    return YES;
}

/// Writes the import file of each chosen password manager and returns their ExportApple/ExportGoogle bits, or
/// ExportFailed. `files` receives the written files for Finder.
static int WriteImports(NSString *origin, NSDictionary *login, BOOL apple, BOOL google, NSMutableArray<NSURL *> *files) {
    if (!apple && !google) return 0;
    NSFileManager *manager = [NSFileManager defaultManager];
    // One import at a time: an earlier unimported file is never left behind.
    AgentsToZBrowserKeychainPurge();
    NSURL *folder = [ImportRoot() URLByAppendingPathComponent:[[NSUUID UUID] UUIDString] isDirectory:YES];
    if (![manager createDirectoryAtURL:folder withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions: @0700} error:NULL]) return ExportFailed;
    [manager setAttributes:@{NSFilePosixPermissions: @0700} ofItemAtPath:ImportRoot().path error:NULL];
    NSString *host = [NSURL URLWithString:origin].host ?: origin;
    NSString *user = login[@"username"], *secret = login[@"password"];
    int written = 0;
    if (apple) {
        NSURL *file = [folder URLByAppendingPathComponent:@"Apple-암호-가져오기.csv"];
        NSString *text = [CsvRow(@[@"Title", @"URL", @"Username", @"Password", @"Notes", @"OTPAuth"])
            stringByAppendingString:CsvRow(@[host, origin, user, secret, @"AgentsToZ에서 추가", @""])];
        if (WritePrivate(file, text)) { written |= ExportApple; [files addObject:file]; } else written |= ExportFailed;
    }
    if (google) {
        NSURL *file = [folder URLByAppendingPathComponent:@"Google-비밀번호-가져오기.csv"];
        NSString *text = [CsvRow(@[@"name", @"url", @"username", @"password", @"note"])
            stringByAppendingString:CsvRow(@[host, origin, user, secret, @"AgentsToZ에서 추가"])];
        if (WritePrivate(file, text)) { written |= ExportGoogle; [files addObject:file]; } else written |= ExportFailed;
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, ImportLifetime * NSEC_PER_SEC), dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        [[NSFileManager defaultManager] removeItemAtURL:folder error:NULL];
    });
    return written;
}

static void PresentImports(NSArray<NSURL *> *files, int written) {
    if (!files.count) return;
    if (written & ExportApple) {
        NSURL *passwords = [[NSWorkspace sharedWorkspace] URLForApplicationWithBundleIdentifier:@"com.apple.Passwords"];
        // Passwords exists from macOS 15; earlier systems import in Safari, so only the file is shown.
        if (passwords) [[NSWorkspace sharedWorkspace] openURL:passwords];
    }
    [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:files];
}

static NSAlert *VaultAlert(NSString *origin) {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = @"아젠투지 브라우저 키체인";
    alert.informativeText = origin;
    return alert;
}

static NSDictionary *AskForLogin(NSString *origin, NSString *slot, int *result) {
    BOOL mail = [slot hasPrefix:@"mail:"];
    NSAlert *alert = VaultAlert(mail ? [slot substringFromIndex:5] : origin);
    alert.messageText = mail ? @"인증 메일을 받을 이메일 계정 — 앱 비밀번호" : [slot hasPrefix:@"agent:"]
        ? @"AI 계정 로그인 저장 — 한 번 입력해 여러 곳에" : @"로그인 저장 — 한 번 입력해 여러 곳에";
    NSTextField *username = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 84, 360, 24)];
    username.placeholderString = mail ? @"메일 주소" : @"아이디";
    if (mail) {
        // The keychain slot is keyed by this address. Do not let the form store another account's
        // password under it; a different mailbox needs a different slot and a new request.
        username.stringValue = [slot substringFromIndex:5];
        username.editable = NO;
        username.selectable = YES;
    }
    NSSecureTextField *password = [[NSSecureTextField alloc] initWithFrame:NSMakeRect(0, 52, 360, 24)];
    password.placeholderString = mail ? @"앱 비밀번호 (메일 설정 → IMAP 사용 → 앱 비밀번호)" : @"비밀번호";
    // This Mac's keychain always keeps it; the other two are imports the person finishes in that app.
    NSButton *apple = [NSButton checkboxWithTitle:@"Apple 암호 앱에도 추가 (가져오기 파일)" target:nil action:nil];
    NSButton *google = [NSButton checkboxWithTitle:@"Google 비밀번호 관리자에도 추가 (가져오기 파일)" target:nil action:nil];
    apple.frame = NSMakeRect(0, 26, 360, 20);
    google.frame = NSMakeRect(0, 2, 360, 20);
    // Import files contain plaintext passwords, so creating them requires an explicit choice.
    apple.state = NSControlStateValueOff;
    google.state = NSControlStateValueOff;
    NSView *fields = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 360, 112)];
    for (NSView *field in mail ? @[username, password] : @[username, password, apple, google]) [fields addSubview:field];
    username.nextKeyView = password;
    password.nextKeyView = mail ? username : apple;
    apple.nextKeyView = google;
    alert.accessoryView = fields;
    [alert addButtonWithTitle:@"저장 또는 교체"];
    [alert addButtonWithTitle:@"취소"];
    [alert.window setInitialFirstResponder:mail ? password : username];
    if ([alert runModal] != NSAlertFirstButtonReturn) { password.stringValue = @""; *result = Cancelled; return nil; }
    NSString *user = username.stringValue;
    NSString *secret = password.stringValue;
    password.stringValue = @"";
    if (![user length] || ![secret length] || [user lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 512
        || [secret lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 4096) { *result = Invalid; return nil; }
    return @{@"username": user, @"password": secret,
             @"apple": @(!mail && apple.state == NSControlStateValueOn), @"google": @(!mail && google.state == NSControlStateValueOn)};
}

static void ShowLogin(NSString *origin, NSDictionary *login) {
    NSAlert *alert = VaultAlert(origin);
    NSTextField *username = [NSTextField labelWithString:@"아이디"];
    NSTextField *password = [NSTextField labelWithString:@"비밀번호"];
    NSTextField *userValue = [NSTextField labelWithString:login[@"username"]];
    NSTextField *passwordValue = [NSTextField labelWithString:login[@"password"]];
    for (NSTextField *field in @[userValue, passwordValue]) {
        field.selectable = YES;
        field.maximumNumberOfLines = 1;
        field.lineBreakMode = NSLineBreakByTruncatingTail;
    }
    username.frame = NSMakeRect(0, 65, 360, 20);
    userValue.frame = NSMakeRect(0, 44, 360, 20);
    password.frame = NSMakeRect(0, 23, 360, 20);
    passwordValue.frame = NSMakeRect(0, 2, 360, 20);
    NSView *fields = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 360, 86)];
    for (NSTextField *field in @[username, userValue, password, passwordValue]) [fields addSubview:field];
    alert.accessoryView = fields;
    [alert addButtonWithTitle:@"닫기"];
    // The value is shown only in the native window while it is open.
    id hidden = [[NSNotificationCenter defaultCenter] addObserverForName:NSApplicationDidResignActiveNotification
        object:NSApp queue:[NSOperationQueue mainQueue] usingBlock:^(NSNotification *note) {
            (void)note;
            userValue.stringValue = @"";
            passwordValue.stringValue = @"";
            if (NSApp.modalWindow == alert.window) [NSApp abortModal];
        }];
    [alert runModal];
    [[NSNotificationCenter defaultCenter] removeObserver:hidden];
    userValue.stringValue = @"";
    passwordValue.stringValue = @"";
}

static BOOL VaultDeadlineExpired(uint64_t deadline) {
    return deadline != 0 && [[NSDate date] timeIntervalSince1970] * 1000.0 >= (double)deadline;
}

static NSAlert *AccountApprovalAlert(NSString *agent, NSString *label, NSString *origin, NSString *mail) {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = @"이 계정의 로그인을 허락할까요?";
    NSString *mailText = mail.length ? [NSString stringWithFormat:@"\n인증 메일: %@ · 1회", mail] : @"\n인증 메일: 사용 안 함";
    alert.informativeText = [NSString stringWithFormat:@"AI: %@\n계정: %@\n로그인 사이트: %@\n비밀번호: 1회%@\n승인은 최대 10분 동안 유효합니다.",agent,label,origin,mailText];
    [alert addButtonWithTitle:@"허락"];
    [alert addButtonWithTitle:@"거절"];
    return alert;
}

// LocalAuthentication can finish before AppKit restores the app's active state. Never issue a grant
// while another app is active, but allow the person to return to this app within a bounded window.
static void FinishAccountLoginApproval(uint64_t deadline, VaultCallback done, void *arg, unsigned remaining) {
    if (VaultDeadlineExpired(deadline)) { done(arg, Expired); return; }
    if (NSApp.isActive) { done(arg, Viewed); return; }
    if (!remaining) { done(arg, Cancelled); return; }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        FinishAccountLoginApproval(deadline, done, arg, remaining - 1);
    });
}

void AgentsToZAccountLoginApprove(const char *agentText, const char *labelText, const char *siteText, const char *mailText,
                                  uint64_t deadline, VaultCallback done, void *arg) {
    NSString *agent = agentText ? [NSString stringWithUTF8String:agentText] : nil;
    NSString *label = labelText ? [NSString stringWithUTF8String:labelText] : nil;
    NSString *site = siteText ? [NSString stringWithUTF8String:siteText] : nil;
    NSString *mail = mailText ? [NSString stringWithUTF8String:mailText] : nil;
    if (!agent || !label || !site || !mail) { done(arg, Invalid); return; }
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!NSApp.isActive) { done(arg, Cancelled); return; }
        if (VaultDeadlineExpired(deadline)) { done(arg, Expired); return; }
        NSAlert *alert = AccountApprovalAlert(agent,label,site,mail);
        if ([alert runModal] != NSAlertFirstButtonReturn) { done(arg, Cancelled); return; }
        if (!NSApp.isActive) { done(arg, Cancelled); return; }
        if (VaultDeadlineExpired(deadline)) { done(arg, Expired); return; }
        LAContext *authentication = [[LAContext alloc] init];
        if (![authentication canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication error:NULL]) { done(arg, Unavailable); return; }
        NSString *reason = [NSString stringWithFormat:@"%@ 계정의 %@ 로그인을 1회 허락합니다.",label,site];
        [authentication evaluatePolicy:LAPolicyDeviceOwnerAuthentication localizedReason:reason reply:^(BOOL okay, NSError *error) {
            [authentication invalidate];
            dispatch_async(dispatch_get_main_queue(), ^{
                if (!okay) { done(arg, error.code == LAErrorUserCancel || error.code == LAErrorSystemCancel ? Cancelled : Unavailable); return; }
                FinishAccountLoginApproval(deadline, done, arg, 100);
            });
        }];
    });
}

// Device authentication (Touch ID or the Mac password) and the keychain's own access prompt run in another process: while
// one is on screen this app is not active, and AppKit gives it focus back a moment after the prompt closes. Every vault
// operation waits for that return, bounded, and still shows or asks nothing while another app is in front. Checking only
// once stopped 「저장한 로그인 보기」 right after a successful authentication with 「앱이 비활성화되어」 (2026-11-23).
static const unsigned VaultFocusRetries = 50; // 100 ms apart: five seconds
static void WaitForVaultFocus(uint64_t deadline, unsigned retries, void (^ready)(int)) {
    if (VaultDeadlineExpired(deadline)) { ready(Expired); return; }
    if ([NSApp isActive]) { ready(Viewed); return; }
    if (!retries) { ready(FocusLost); return; }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        WaitForVaultFocus(deadline, retries - 1, ready);
    });
}

// One line per step in the system log: fixed words and a number, never a site, an account or a value.
// 「저장한 로그인 보기」 failed for days with nothing on record to say where it stopped (2026-11-24).
// Read it with: log show --last 10m --predicate 'process == "app" AND eventMessage BEGINSWITH "AgentsToZ vault:"'
static void VaultNote(NSString *operation, NSString *stage, int code) {
    static NSSet<NSString *> *known;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ known = [NSSet setWithArray:@[@"save", @"view", @"browse", @"remove", @"verify", @"purge", @"scope", @"list", @"unlink", @"gate"]]; });
    NSLog(@"AgentsToZ vault: %@ %@ %d", [known containsObject:operation] ? operation : @"other", stage, code);
}

/// A refusal made before anything here ran (the window or focus check, another vault window still open): its reason word.
void AgentsToZBrowserKeychainNote(const char *reason) {
    if (!reason) return;
    size_t length = strnlen(reason, 33);
    if (!length || length > 32) return;
    for (size_t i = 0; i < length; i++) if (!((reason[i] >= 'a' && reason[i] <= 'z') || reason[i] == '-')) return;
    VaultNote(@"gate", [NSString stringWithUTF8String:reason], 0);
}

/// 반납 점검 (src-tauri/src/device_return_check.rs): how many site logins the vault holds — a number, nothing else. Attributes
/// only: no authentication sheet, no secret leaves the keychain, and no site name leaves this function (it never builds the
/// list SavedSites shows after authentication). -1 when the default keychain cannot be opened or read.
int AgentsToZBrowserKeychainSiteCount(void) {
    @autoreleasepool {
        SecKeychainRef keychain = NULL;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        OSStatus status = SecKeychainCopyDefault(&keychain);
#pragma clang diagnostic pop
        if (status != errSecSuccess || !keychain) return -1;
        NSMutableDictionary *query = FileKeychainQuery(keychain);
        query[(__bridge id)kSecReturnAttributes] = @YES;
        query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitAll;
        CFTypeRef result = NULL;
        status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
        CFRelease(keychain);
        if (status == errSecItemNotFound) return 0;
        if (status != errSecSuccess || !result) return -1;
        id items = CFBridgingRelease(result);
        NSMutableSet<NSString *> *origins = [NSMutableSet set];
        if ([items isKindOfClass:[NSArray class]]) for (id item in (NSArray *)items) {
            id account = [item isKindOfClass:[NSDictionary class]] ? ((NSDictionary *)item)[(__bridge id)kSecAttrAccount] : nil;
            // Site logins only (keyed by origin); AI account and mail entries are not browser profile logins.
            if ([account isKindOfClass:[NSString class]] && [(NSString *)account hasPrefix:@"https://"]) [origins addObject:account];
        }
        return origins.count > 100000 ? 100000 : (int)origins.count;
    }
}

/// The profile counts behind 반납 점검's line (2026-12-12 review), for one keychain: per profile key how many site logins name it
/// (a login naming several counts under each; `*` is every profile), `unassigned` (an empty list: no profile uses it) and
/// `unrecorded` (no mirror attribute: saved before 2026-12-12 or by an older build — its list is only in the stored JSON, which
/// this never reads). Attributes only, like the count above: no authentication, no secret, no site name leaves this function.
static NSDictionary *ProfileCountsFromAttributes(SecKeychainRef keychain) {
    NSMutableDictionary *query = FileKeychainQuery(keychain);
    query[(__bridge id)kSecReturnAttributes] = @YES;
    query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitAll;
    CFTypeRef result = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
    NSMutableDictionary<NSString *, NSNumber *> *keys = [NSMutableDictionary dictionary];
    NSUInteger unassigned = 0, unrecorded = 0, otherKeys = 0;
    if (status == errSecItemNotFound) return @{@"keys": keys, @"unassigned": @0, @"unrecorded": @0, @"otherKeys": @0};
    if (status != errSecSuccess || !result) return nil;
    id items = CFBridgingRelease(result);
    NSMutableSet<NSString *> *seen = [NSMutableSet set];
    if ([items isKindOfClass:[NSArray class]]) for (id item in (NSArray *)items) {
        if (![item isKindOfClass:[NSDictionary class]]) continue;
        id account = ((NSDictionary *)item)[(__bridge id)kSecAttrAccount];
        if (![account isKindOfClass:[NSString class]] || ![(NSString *)account hasPrefix:@"https://"] || [seen containsObject:account]) continue;
        [seen addObject:account];
        id mirror = ((NSDictionary *)item)[(__bridge id)kSecAttrGeneric];
        id parsed = [mirror isKindOfClass:[NSData class]] && [(NSData *)mirror length] <= 8192
            ? [NSJSONSerialization JSONObjectWithData:mirror options:0 error:NULL] : nil;
        if (![parsed isKindOfClass:[NSArray class]]) { unrecorded++; continue; }
        NSMutableSet<NSString *> *named = [NSMutableSet set];
        for (id key in (NSArray *)parsed)
            if ([key isKindOfClass:[NSString class]] && [(NSString *)key length] && [(NSString *)key length] <= 80) [named addObject:key];
        if (!named.count) { unassigned++; continue; }
        for (NSString *key in named) {
            if (!keys[key] && keys.count >= 256) { otherKeys++; continue; }
            keys[key] = @(keys[key].unsignedIntegerValue + 1);
        }
    }
    return @{@"keys": keys, @"unassigned": @(unassigned), @"unrecorded": @(unrecorded), @"otherKeys": @(otherKeys)};
}

/// 반납 점검 (src-tauri/src/device_return_check.rs): ProfileCountsFromAttributes for the default keychain, as JSON written into
/// `out`. Its length, or -1 when the keychain cannot be read or the answer does not fit.
int AgentsToZBrowserKeychainProfileCounts(unsigned char *out, int capacity) {
    @autoreleasepool {
        if (!out || capacity <= 0) return -1;
        SecKeychainRef keychain = NULL;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        OSStatus status = SecKeychainCopyDefault(&keychain);
#pragma clang diagnostic pop
        if (status != errSecSuccess || !keychain) return -1;
        NSDictionary *counts = ProfileCountsFromAttributes(keychain);
        CFRelease(keychain);
        NSData *json = counts ? [NSJSONSerialization dataWithJSONObject:counts options:0 error:NULL] : nil;
        if (!json || json.length > (NSUInteger)capacity) return -1;
        memcpy(out, json.bytes, json.length);
        return (int)json.length;
    }
}

static const NSUInteger SavedSiteLimit = 200;
/// Unlinking a deleted profile walks every site login, not only the first page of the list.
static const NSUInteger UnlinkSiteLimit = 2000;
/// The sites that have a saved login: names only. Asking for attributes takes no secret out of the keychain.
/// `more` (optional) says the list was cut at `limit`.
static NSArray<NSString *> *SavedSites(SecKeychainRef keychain, NSUInteger limit, BOOL *more) {
    if (more) *more = NO;
    NSMutableDictionary *query = FileKeychainQuery(keychain);
    query[(__bridge id)kSecReturnAttributes] = @YES;
    query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitAll;
    CFTypeRef result = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
    if (status != errSecSuccess || !result) {
        if (status != errSecItemNotFound) NSLog(@"AgentsToZ vault: keychain list status %d", (int)status);
        return @[];
    }
    id items = CFBridgingRelease(result);
    NSMutableArray<NSString *> *sites = [NSMutableArray array];
    if ([items isKindOfClass:[NSArray class]]) for (id item in (NSArray *)items) {
        id account = [item isKindOfClass:[NSDictionary class]] ? ((NSDictionary *)item)[(__bridge id)kSecAttrAccount] : nil;
        // A site login is keyed by its origin. AI account and mail entries are managed on their own screens.
        if ([account isKindOfClass:[NSString class]] && [(NSString *)account hasPrefix:@"https://"] && [(NSString *)account length] <= 2048
            && ![sites containsObject:account]) [sites addObject:account];
    }
    [sites sortUsingSelector:@selector(caseInsensitiveCompare:)];
    if (sites.count <= limit) return sites;
    if (more) *more = YES;
    return [sites subarrayWithRange:NSMakeRange(0, limit)];
}

/// Which saved site to show. Asked in a native window after authentication, so the list never reaches the page.
static NSString *ChooseSavedSite(NSArray<NSString *> *sites, int *result) {
    NSAlert *alert = VaultAlert(@"저장한 웹사이트 로그인");
    alert.messageText = @"사이트를 검색하고 열어 볼 로그인을 선택하세요.";
    NSView *fields = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 360, 64)];
    NSSearchField *search = [[NSSearchField alloc] initWithFrame:NSMakeRect(0, 36, 360, 26)];
    search.placeholderString = @"사이트 검색";
    search.accessibilityLabel = @"사이트 검색";
    NSPopUpButton *choice = [[NSPopUpButton alloc] initWithFrame:NSMakeRect(0, 0, 360, 26) pullsDown:NO];
    choice.accessibilityLabel = @"검색 결과";
    [fields addSubview:search];
    [fields addSubview:choice];
    alert.accessoryView = fields;
    NSButton *open = [alert addButtonWithTitle:@"보기"];
    [alert addButtonWithTitle:@"닫기"];
    void (^applySearch)(void) = ^{
        NSString *query = [search.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        [choice removeAllItems];
        for (NSString *site in sites) {
            if (!query.length || [site localizedCaseInsensitiveContainsString:query]) [choice addItemWithTitle:site];
        }
        open.enabled = choice.numberOfItems > 0;
        choice.enabled = open.enabled;
        if (!open.enabled) [choice addItemWithTitle:@"검색 결과가 없습니다."];
    };
    applySearch();
    NSNotificationCenter *notifications = NSNotificationCenter.defaultCenter;
    id searchObserver = [notifications addObserverForName:NSControlTextDidChangeNotification
        object:search queue:nil usingBlock:^(NSNotification *note) { (void)note; applySearch(); }];
    // Like the login window, this one closes when the person leaves the app instead of waiting behind another app.
    __block BOOL left = NO;
    id focusObserver = [notifications addObserverForName:NSApplicationDidResignActiveNotification
        object:NSApp queue:[NSOperationQueue mainQueue] usingBlock:^(NSNotification *note) {
            (void)note;
            left = YES;
            if (NSApp.modalWindow == alert.window) [NSApp abortModal];
        }];
    [alert.window setInitialFirstResponder:search];
    NSModalResponse response = [alert runModal];
    [notifications removeObserver:focusObserver];
    [notifications removeObserver:searchObserver];
    NSString *selected = choice.titleOfSelectedItem;
    if (response != NSAlertFirstButtonReturn || !open.enabled || !selected || ![sites containsObject:selected]) {
        *result = left ? FocusLost : Cancelled;
        return nil;
    }
    return selected;
}

/// Reads one entry and shows it in the native window. Takes over `keychain` and releases it.
static void ReadAndShowLogin(SecKeychainRef keychain, NSString *account, NSString *title, uint64_t deadline, void (^finish)(NSString *, int)) {
    NSDictionary *stored = nil;
    int result = ReadLogin(keychain, account, &stored);
    CFRelease(keychain);
    if (result != Viewed) { finish(@"read", result); return; }
    // Reading can raise the keychain's 「allow access」 prompt (a new build is a new app to it).
    dispatch_async(dispatch_get_main_queue(), ^{
        WaitForVaultFocus(deadline, VaultFocusRetries, ^(int focus) {
            if (focus != Viewed) { finish(@"return-after-read", focus); return; }
            ShowLogin(title, stored);
            finish(@"shown", Viewed);
        });
    });
}

void AgentsToZBrowserKeychain(const char *site, const char *place, const char *verb, const char *profileJSON, uint64_t deadline, VaultCallback done, void *arg) {
    NSString *origin = [NSString stringWithUTF8String:site];
    NSString *slot = [NSString stringWithUTF8String:place];
    NSString *account = slot.length ? slot : origin;
    NSString *operation = [NSString stringWithUTF8String:verb];
    NSData *scopeData = profileJSON ? [[NSString stringWithUTF8String:profileJSON] dataUsingEncoding:NSUTF8StringEncoding] : nil;
    id profiles = scopeData.length ? [NSJSONSerialization JSONObjectWithData:scopeData options:0 error:NULL] : nil;
    // Every way out leaves one line saying which step ended it.
    void (^finish)(NSString *, int) = ^(NSString *stage, int code) { VaultNote(operation, stage, code); done(arg, code); };
    BOOL browse = [operation isEqualToString:@"browse"];
    if ([operation isEqualToString:@"verify"] && ![slot hasPrefix:@"mail:"]) { finish(@"shape", Invalid); return; }
    // 「browse」 names no entry: the person picks one of the saved sites in a native window, after authentication.
    if (browse && (slot.length || origin.length)) { finish(@"shape", Invalid); return; }
    if ([operation isEqualToString:@"purge"]) {
        // Deleting the person's own import files needs no authentication and reads nothing.
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ AgentsToZBrowserKeychainPurge(); finish(@"purge", Purged); });
        return;
    }
    dispatch_async(dispatch_get_main_queue(), ^{
        if (VaultDeadlineExpired(deadline)) { finish(@"start", Expired); return; }
        LAContext *authentication = [[LAContext alloc] init];
        NSError *cannot = nil;
        if (![authentication canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication error:&cannot]) {
            VaultNote(operation, @"cannot-authenticate", (int)cannot.code);
            done(arg, Unavailable);
            return;
        }
        NSString *reason = browse ? @"저장한 웹사이트 로그인을 확인합니다." : [operation isEqualToString:@"site-use"] ? [NSString stringWithFormat:@"%@에 저장한 로그인을 이 페이지에 채웁니다.", origin] : [operation isEqualToString:@"verify"] ? [NSString stringWithFormat:@"%@ 메일 서버 연결을 확인합니다.", [slot substringFromIndex:5]] : [slot hasPrefix:@"mail:"] ? [NSString stringWithFormat:@"%@ 이메일 계정 정보를 관리합니다.", [slot substringFromIndex:5]]
            : [NSString stringWithFormat:@"%@의 로그인 정보를 관리합니다.", origin];
        VaultNote(operation, @"authenticate", 0);
        [authentication evaluatePolicy:LAPolicyDeviceOwnerAuthentication localizedReason:reason reply:^(BOOL okay, NSError *error) {
            [authentication invalidate];
            if (!okay) {
                VaultNote(operation, @"authenticate-refused", (int)error.code);
                done(arg, error.code == LAErrorUserCancel || error.code == LAErrorSystemCancel ? Cancelled : Unavailable);
                return;
            }
            dispatch_async(dispatch_get_main_queue(), ^{
                if ([operation isEqualToString:@"verify"] || [operation isEqualToString:@"site-use"]) { VaultNote(operation, @"authenticated", 0); FinishAccountLoginApproval(deadline, done, arg, 100); return; }
                void (^continueOperation)(int) = ^(int focusResult) {
                if (focusResult != Viewed) { finish(@"return-after-authentication", focusResult); return; }
                // Authorization can finish after the person has opened another app.
                if (![NSApp isActive]) { finish(@"return-after-authentication", FocusLost); return; }
                if (VaultDeadlineExpired(deadline)) { finish(@"return-after-authentication", Expired); return; }
                NSDictionary *login = nil;
                if ([operation isEqualToString:@"save"]) {
                    int result = Invalid;
                    login = AskForLogin(origin, slot, &result);
                    if (!login) { finish(@"ask", result); return; }
                    if (VaultDeadlineExpired(deadline)) { finish(@"ask", Expired); return; }
                } else if ([operation isEqualToString:@"remove"]) {
                    NSAlert *alert = VaultAlert(origin);
                    alert.messageText = slot.length ? @"저장된 이 계정의 로그인을 지울까요?" : @"이 사이트의 저장된 로그인을 지울까요?";
                    [alert addButtonWithTitle:@"취소"];
                    [alert addButtonWithTitle:@"로그인 삭제"];
                    if ([alert runModal] != NSAlertSecondButtonReturn) { finish(@"confirm", Cancelled); return; }
                }
                dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                    if (VaultDeadlineExpired(deadline)) { finish(@"keychain", Expired); return; }
                    SecKeychainRef keychain = NULL;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
                    OSStatus keychainStatus = SecKeychainCopyDefault(&keychain);
#pragma clang diagnostic pop
                    if (keychainStatus != errSecSuccess || !keychain) { VaultNote(operation, @"keychain-open", (int)keychainStatus); done(arg, Unavailable); return; }
                    if (browse) {
                        NSArray<NSString *> *sites = SavedSites(keychain, SavedSiteLimit, NULL);
                        if (!sites.count) { CFRelease(keychain); finish(@"list", Missing); return; }
                        dispatch_async(dispatch_get_main_queue(), ^{
                            WaitForVaultFocus(deadline, VaultFocusRetries, ^(int focus) {
                                if (focus != Viewed) { CFRelease(keychain); finish(@"list", focus); return; }
                                int chosen = Cancelled;
                                NSString *picked = ChooseSavedSite(sites, &chosen);
                                if (!picked) { CFRelease(keychain); finish(@"choose", chosen); return; }
                                dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ ReadAndShowLogin(keychain, picked, picked, deadline, finish); });
                            });
                        });
                        return;
                    }
                    if ([operation isEqualToString:@"view"]) {
                        ReadAndShowLogin(keychain, account, [slot hasPrefix:@"mail:"] ? [slot substringFromIndex:5] : origin, deadline, finish);
                        return;
                    }
                    if (VaultDeadlineExpired(deadline)) { CFRelease(keychain); finish(@"keychain", Expired); return; }
                    if ([operation isEqualToString:@"scope"]) {
                        int applied = [profiles isKindOfClass:[NSArray class]] ? ScopeSiteLogin(keychain, origin, profiles) : Invalid;
                        CFRelease(keychain);
                        finish(@"scope", applied);
                        return;
                    }
                    int result = [operation isEqualToString:@"save"] ? SaveLogin(keychain, account, origin, login, profiles) : RemoveLogin(keychain, account);
                    CFRelease(keychain);
                    if (result != Saved) { finish(@"write", result); return; }
                    NSMutableArray<NSURL *> *files = [NSMutableArray array];
                    int written = WriteImports(origin, login, [login[@"apple"] boolValue], [login[@"google"] boolValue], files);
                    dispatch_async(dispatch_get_main_queue(), ^{
                        PresentImports(files, written);
                        finish(@"done", Saved | written);
                    });
                });
                };
                WaitForVaultFocus(deadline, VaultFocusRetries, continueOperation);
            });
        }];
    });
}

typedef void (*VaultDataCallback)(void *, int, const unsigned char *, size_t);

/// The profile keys a site login names, or nil when it names none (saved before profiles existed, or never linked).
static NSArray<NSString *> *LoginProfiles(NSDictionary *login) {
    id allowed = login[@"browserProfiles"];
    if (![allowed isKindOfClass:[NSArray class]]) return nil;
    NSMutableArray<NSString *> *keys = [NSMutableArray array];
    for (id key in (NSArray *)allowed)
        if ([key isKindOfClass:[NSString class]] && [(NSString *)key length] <= 80 && ![keys containsObject:key]) [keys addObject:key];
    return keys;
}

/// 「list」 after authentication: every saved site login's address and the profiles it names (null when none). Never a value.
static NSDictionary *ListLoginProfiles(SecKeychainRef keychain) {
    BOOL more = NO;
    NSMutableArray *logins = [NSMutableArray array];
    for (NSString *site in SavedSites(keychain, SavedSiteLimit, &more)) {
        NSDictionary *login = nil;
        if (ReadLogin(keychain, site, &login) != Viewed) { [logins addObject:@{@"origin": site, @"unreadable": @YES}]; continue; }
        NSArray *profiles = LoginProfiles(login);
        [logins addObject:@{@"origin": site, @"profiles": profiles ?: (id)[NSNull null]}];
    }
    return @{@"logins": logins, @"more": @(more)};
}

/// 「unlink」 after authentication: the profile key leaves every site login's list. A login left naming no profile keeps an
/// empty list; nothing is deleted here. A login that cannot be read might name the profile, so it counts as `failed`.
static NSDictionary *UnlinkLoginProfile(SecKeychainRef keychain, NSString *profile) {
    BOOL more = NO;
    NSUInteger updated = 0, emptied = 0, failed = 0;
    for (NSString *site in SavedSites(keychain, UnlinkSiteLimit, &more)) {
        NSDictionary *login = nil;
        if (ReadLogin(keychain, site, &login) != Viewed) { failed++; continue; }
        NSArray<NSString *> *profiles = LoginProfiles(login);
        if (![profiles containsObject:profile]) continue;
        NSMutableArray<NSString *> *kept = [profiles mutableCopy];
        [kept removeObject:profile];
        if (WriteLoginProfiles(keychain, site, login, kept) != Saved) { failed++; continue; }
        updated++;
        if (!kept.count) emptied++;
    }
    if (more) failed++;
    return @{@"updated": @(updated), @"emptied": @(emptied), @"failed": @(failed)};
}

/// Answers with a code and, when there is one, a JSON payload. The payload never holds a username or a password.
static void FinishProfiles(NSString *operation, NSString *stage, VaultDataCallback done, void *arg, int code, NSDictionary *payload) {
    VaultNote(operation, stage, code);
    NSData *json = payload ? [NSJSONSerialization dataWithJSONObject:payload options:0 error:NULL] : nil;
    done(arg, code, json.bytes, json.length);
}

/// Each AgentsToZ Browser profile has its keychain (2026-12-12). Two operations, each after device-owner authentication
/// (Touch ID or the Mac password), the same gate every other vault operation has:
/// - 「list」: every saved site login's address and the profiles it names (`profiles`, null when it names none). The screen
///   groups them by profile. Addresses and profile keys only — never a username or a password.
/// - 「unlink」: the person deleted a profile and chose to remove its data too. The profile key leaves every site login's list.
///   A login left naming no profile is kept, with an empty list (「연결된 프로필 없음」 on the screen), never deleted here.
void AgentsToZBrowserKeychainProfiles(const char *verb, const char *profileKey, uint64_t deadline, VaultDataCallback done, void *arg) {
    NSString *operation = verb ? [NSString stringWithUTF8String:verb] : @"";
    NSString *profile = profileKey ? [NSString stringWithUTF8String:profileKey] : @"";
    BOOL list = [operation isEqualToString:@"list"], unlink = [operation isEqualToString:@"unlink"];
    if (!operation || !profile || (!list && !unlink) || (list && profile.length) || (unlink && (!profile.length || [profile isEqualToString:@"*"]))) {
        FinishProfiles(operation ?: @"other", @"shape", done, arg, Invalid, nil);
        return;
    }
    dispatch_async(dispatch_get_main_queue(), ^{
        if (VaultDeadlineExpired(deadline)) { FinishProfiles(operation, @"start", done, arg, Expired, nil); return; }
        LAContext *authentication = [[LAContext alloc] init];
        NSError *cannot = nil;
        if (![authentication canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication error:&cannot]) {
            FinishProfiles(operation, @"cannot-authenticate", done, arg, Unavailable, nil);
            return;
        }
        NSString *reason = list ? @"저장한 웹사이트 로그인이 어느 프로필에 있는지 확인합니다." : @"삭제한 프로필을 저장한 웹사이트 로그인에서 뗍니다.";
        VaultNote(operation, @"authenticate", 0);
        [authentication evaluatePolicy:LAPolicyDeviceOwnerAuthentication localizedReason:reason reply:^(BOOL okay, NSError *error) {
            [authentication invalidate];
            if (!okay) {
                FinishProfiles(operation, @"authenticate-refused", done, arg,
                    error.code == LAErrorUserCancel || error.code == LAErrorSystemCancel ? Cancelled : Unavailable, nil);
                return;
            }
            // Like every other vault write: wait for the app to come back after the prompt, and stop if another app is in front
            // (2026-12-12 review) — before reading the list or changing any login.
            dispatch_async(dispatch_get_main_queue(), ^{
                WaitForVaultFocus(deadline, VaultFocusRetries, ^(int focus) {
                    if (focus != Viewed) { FinishProfiles(operation, @"return-after-authentication", done, arg, focus, nil); return; }
                    if (![NSApp isActive]) { FinishProfiles(operation, @"return-after-authentication", done, arg, FocusLost, nil); return; }
                    if (VaultDeadlineExpired(deadline)) { FinishProfiles(operation, @"return-after-authentication", done, arg, Expired, nil); return; }
                    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                        if (VaultDeadlineExpired(deadline)) { FinishProfiles(operation, @"keychain", done, arg, Expired, nil); return; }
                        SecKeychainRef keychain = NULL;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
                        OSStatus keychainStatus = SecKeychainCopyDefault(&keychain);
#pragma clang diagnostic pop
                        if (keychainStatus != errSecSuccess || !keychain) { FinishProfiles(operation, @"keychain-open", done, arg, Unavailable, nil); return; }
                        NSDictionary *payload = list ? ListLoginProfiles(keychain) : UnlinkLoginProfile(keychain, profile);
                        CFRelease(keychain);
                        if (!list) { FinishProfiles(operation, @"unlinked", done, arg, Saved, payload); return; }
                        // The list goes to the screen only while this app is in front. Reading each entry can raise the keychain's
                        // 「allow access」 prompt (a new build is a new app to it), so wait for focus to come back, bounded, as
                        // ReadAndShowLogin does — one check right after that prompt refused the list (2026-12-12 second review).
                        dispatch_async(dispatch_get_main_queue(), ^{
                            WaitForVaultFocus(deadline, VaultFocusRetries, ^(int focus) {
                                if (focus != Viewed) { FinishProfiles(operation, @"return-before-list", done, arg, focus, nil); return; }
                                FinishProfiles(operation, @"listed", done, arg, Viewed, payload);
                            });
                        });
                    });
                });
            });
        }];
    });
}
