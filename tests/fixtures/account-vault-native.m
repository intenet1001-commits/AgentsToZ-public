// Disposable AppKit fixture: no Keychain, network, real credentials, or authentication dialog.
#import <objc/runtime.h>
#import "../../src-tauri/native/browser-keychain/BrowserKeychain.m"

static BOOL checked = NO;
static BOOL activeFixture = NO;
static BOOL FakeActive(id self, SEL selector) { (void)self; (void)selector; return activeFixture; }
static void CaptureApproval(void *arg, int result) { *(int *)arg = result; }
static void CheckSecret(void *arg, const unsigned char *bytes, size_t length) {
    BOOL *matched = arg;
    *matched = length == 16 && memcmp(bytes, "fixture-password", length) == 0;
}
static BOOL CheckDisposableKeychain(void) {
    NSString *directory = [NSTemporaryDirectory() stringByAppendingPathComponent:[[NSUUID UUID] UUIDString]];
    if (![[NSFileManager defaultManager] createDirectoryAtPath:directory withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions:@0700} error:NULL]) return NO;
    NSString *path = [directory stringByAppendingPathComponent:@"fixture.keychain"];
    SecKeychainRef keychain = NULL;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    OSStatus created = SecKeychainCreate(path.fileSystemRepresentation, 7, "fixture", NO, NULL, &keychain);
#pragma clang diagnostic pop
    if (created != errSecSuccess || !keychain) { [[NSFileManager defaultManager] removeItemAtPath:directory error:NULL]; return NO; }
    NSDictionary *value = @{@"username":@"fixture@naver.com", @"password":@"fixture-password"};
    int saved = SaveLogin(keychain, @"mail:fixture@naver.com", @"https://naver.com", value, nil);
    NSDictionary *read = nil;
    int viewed = ReadLogin(keychain, @"mail:fixture@naver.com", &read);
    BOOL matched = NO;
    int mailUse = ReadPasswordForUse(keychain, @"mail:fixture@naver.com", @"", CheckSecret, &matched);
    int agentSaved = SaveLogin(keychain, @"agent:codex:host-default", @"https://auth.openai.com", value, nil);
    BOOL agentMatched = NO, wrongMatched = NO;
    int agentUse = ReadPasswordForUse(keychain, @"agent:codex:host-default", @"https://auth.openai.com", CheckSecret, &agentMatched);
    int wrongOrigin = ReadPasswordForUse(keychain, @"agent:codex:host-default", @"https://other.example", CheckSecret, &wrongMatched);
    // 「저장한 로그인 보기」 with no address: the list holds the saved sites only, never an AI account or mail entry.
    NSArray<NSString *> *none = SavedSites(keychain, SavedSiteLimit, NULL);
    int siteB = SaveLogin(keychain, @"https://b.example", @"https://b.example", value, nil);
    int siteA = SaveLogin(keychain, @"https://a.example", @"https://a.example", value, nil);
    NSArray<NSString *> *sites = SavedSites(keychain, SavedSiteLimit, NULL);
    BOOL listed = none.count == 0 && siteA == Saved && siteB == Saved && [sites isEqualToArray:@[@"https://a.example", @"https://b.example"]];
    BOOL cut = NO;
    listed = listed && [SavedSites(keychain, 1, &cut) isEqualToArray:@[@"https://a.example"]] && cut;
    // 2026-12-12, each profile has its keychain. A save from a profile names it; a later save from another profile adds that one
    // and never narrows; 「*」 only when chosen. 「list」 holds addresses and profile keys; 「unlink」 keeps an emptied login.
    NSString *work = @"hub-profile-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", *side = @"hub-profile-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    NSDictionary *stored = nil;
    BOOL scoped = SaveLogin(keychain, @"https://work.example", @"https://work.example", value, @[work]) == Saved
        && ReadLogin(keychain, @"https://work.example", &stored) == Viewed && [stored[@"browserProfiles"] isEqualToArray:@[work]]
        && SaveLogin(keychain, @"https://work.example", @"https://work.example", value, @[side]) == Saved
        && ReadLogin(keychain, @"https://work.example", &stored) == Viewed && [stored[@"browserProfiles"] isEqualToArray:@[work, side]]
        && SaveLogin(keychain, @"https://only.example", @"https://only.example", value, @[work]) == Saved
        && SaveLogin(keychain, @"https://shared.example", @"https://shared.example", value, @[@"*"]) == Saved
        && SaveLogin(keychain, @"https://shared.example", @"https://shared.example", value, @[work]) == Saved
        && ReadLogin(keychain, @"https://shared.example", &stored) == Viewed && [stored[@"browserProfiles"] isEqualToArray:@[@"*"]]
        && SaveLogin(keychain, @"https://a.example", @"https://a.example", value, nil) == Saved
        && ReadLogin(keychain, @"https://a.example", &stored) == Viewed && !stored[@"browserProfiles"];
    NSDictionary *before = ListLoginProfiles(keychain);
    NSDictionary *expectedBefore = @{@"more": @NO, @"logins": @[
        @{@"origin": @"https://a.example", @"profiles": [NSNull null]}, @{@"origin": @"https://b.example", @"profiles": [NSNull null]},
        @{@"origin": @"https://only.example", @"profiles": @[work]}, @{@"origin": @"https://shared.example", @"profiles": @[@"*"]},
        @{@"origin": @"https://work.example", @"profiles": @[work, side]}]};
    NSData *beforeJSON = [NSJSONSerialization dataWithJSONObject:before options:0 error:NULL];
    NSString *beforeText = [[NSString alloc] initWithData:beforeJSON encoding:NSUTF8StringEncoding];
    BOOL listedProfiles = [before isEqualToDictionary:expectedBefore] && ![beforeText containsString:@"fixture-password"] && ![beforeText containsString:@"fixture@naver.com"];
    NSDictionary *unlinked = UnlinkLoginProfile(keychain, work);
    NSDictionary *after = ListLoginProfiles(keychain);
    NSDictionary *only = nil;
    BOOL unlinkKept = [unlinked isEqualToDictionary:@{@"updated": @2, @"emptied": @1, @"failed": @0}]
        && [after[@"logins"] containsObject:@{@"origin": @"https://only.example", @"profiles": @[]}]
        && [after[@"logins"] containsObject:@{@"origin": @"https://work.example", @"profiles": @[side]}]
        && [after[@"logins"] containsObject:@{@"origin": @"https://shared.example", @"profiles": @[@"*"]}]
        && ReadLogin(keychain, @"https://only.example", &only) == Viewed && [only[@"password"] isEqualToString:@"fixture-password"];
    // 2026-12-12 review: 반납 점검 counts site logins per profile from the mirrored attribute alone. A login saved before the
    // mirror existed (only the stored JSON names its profiles) is `unrecorded`, never read for its profiles.
    NSMutableDictionary *legacy = [ItemQuery(keychain, @"https://legacy.example") mutableCopy];
    [legacy removeObjectForKey:(__bridge id)kSecMatchSearchList];
    legacy[(__bridge id)kSecUseKeychain] = (__bridge id)keychain;
    legacy[(__bridge id)kSecValueData] = [NSJSONSerialization dataWithJSONObject:@{@"username": @"fixture-user", @"password": @"fixture-password", @"browserProfiles": @[side]} options:0 error:NULL];
    OSStatus legacyAdded = SecItemAdd((__bridge CFDictionaryRef)legacy, NULL);
    NSDictionary *counts = ProfileCountsFromAttributes(keychain);
    NSData *countsJSON = counts ? [NSJSONSerialization dataWithJSONObject:counts options:0 error:NULL] : nil;
    NSString *countsText = countsJSON ? [[NSString alloc] initWithData:countsJSON encoding:NSUTF8StringEncoding] : @"";
    BOOL counted = legacyAdded == errSecSuccess
        && [counts isEqualToDictionary:@{@"keys": @{side: @1, @"*": @1}, @"unassigned": @3, @"unrecorded": @1, @"otherKeys": @0}]
        && ![countsText containsString:@"example"] && ![countsText containsString:@"fixture"];
    if (!counted) fprintf(stderr, "profile counts failed: %s\n", countsText.UTF8String);
    int removed = RemoveLogin(keychain, @"mail:fixture@naver.com");
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    SecKeychainDelete(keychain);
#pragma clang diagnostic pop
    CFRelease(keychain);
    [[NSFileManager defaultManager] removeItemAtPath:directory error:NULL];
    if (!scoped) fprintf(stderr, "scoped save failed\n");
    if (!listedProfiles) fprintf(stderr, "profile list failed\n");
    if (!unlinkKept) fprintf(stderr, "unlink failed\n");
    return listed && scoped && listedProfiles && unlinkKept && counted && saved == Saved && viewed == Viewed && removed == Removed && mailUse == Viewed && matched
        && agentSaved == Saved && agentUse == Viewed && agentMatched && wrongOrigin == Invalid && !wrongMatched
        && [read[@"username"] isEqualToString:@"fixture@naver.com"] && [read[@"password"] isEqualToString:@"fixture-password"];
}
static NSModalResponse CheckMailForm(NSAlert *alert, SEL selector) {
    (void)selector;
    NSTextField *user = nil;
    NSSecureTextField *password = nil;
    for (NSView *field in alert.accessoryView.subviews) {
        if ([field isKindOfClass:[NSSecureTextField class]]) password = (NSSecureTextField *)field;
        else if ([field isKindOfClass:[NSTextField class]]) user = (NSTextField *)field;
    }
    checked = user && password && !user.editable && user.selectable && [user.stringValue isEqualToString:@"fixture@naver.com"];
    password.stringValue = @"fixture-password";
    return NSAlertFirstButtonReturn;
}
static NSModalResponse CheckSiteForm(NSAlert *alert, SEL selector) {
    (void)selector;
    NSTextField *user = nil; NSSecureTextField *password = nil; NSUInteger unchecked = 0;
    for (NSView *field in alert.accessoryView.subviews) {
        if ([field isKindOfClass:[NSSecureTextField class]]) password = (NSSecureTextField *)field;
        else if ([field isKindOfClass:[NSTextField class]]) user = (NSTextField *)field;
        else if ([field isKindOfClass:[NSButton class]] && [(NSButton *)field state] == NSControlStateValueOff) unchecked++;
    }
    checked = user && password && unchecked == 2; user.stringValue = @"fixture-user"; password.stringValue = @"fixture-password";
    return NSAlertFirstButtonReturn;
}
static NSModalResponse PickSecondSite(NSAlert *alert, SEL selector) {
    (void)selector;
    NSSearchField *search = nil;
    NSPopUpButton *choice = nil;
    for (NSView *field in alert.accessoryView.subviews) {
        if ([field isKindOfClass:[NSSearchField class]]) search = (NSSearchField *)field;
        else if ([field isKindOfClass:[NSPopUpButton class]]) choice = (NSPopUpButton *)field;
    }
    checked = search && choice && choice.numberOfItems == 2 && [[choice itemTitleAtIndex:0] isEqualToString:@"https://a.example"]
        && [[choice itemTitleAtIndex:1] isEqualToString:@"https://b.example"] && alert.buttons.count == 2;
    NSNotificationCenter *notifications = NSNotificationCenter.defaultCenter;
    search.stringValue = @"missing.example";
    [notifications postNotificationName:NSControlTextDidChangeNotification object:search];
    checked = checked && !choice.enabled && !alert.buttons.firstObject.enabled;
    search.stringValue = @"B.EXAMPLE";
    [notifications postNotificationName:NSControlTextDidChangeNotification object:search];
    checked = checked && choice.enabled && alert.buttons.firstObject.enabled && choice.numberOfItems == 1
        && [choice.titleOfSelectedItem isEqualToString:@"https://b.example"];
    return NSAlertFirstButtonReturn;
}
static NSModalResponse CloseChooser(NSAlert *alert, SEL selector) { (void)alert; (void)selector; return NSAlertSecondButtonReturn; }
int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSAlert *approval = AccountApprovalAlert(@"codex", @"fixture-account", @"https://auth.openai.com", @"fixture@naver.com");
        if (![approval.informativeText containsString:@"fixture-account"] || ![approval.informativeText containsString:@"https://auth.openai.com"]
            || ![approval.informativeText containsString:@"fixture@naver.com"] || approval.buttons.count != 2) return 4;
        uint64_t now = (uint64_t)([[NSDate date] timeIntervalSince1970] * 1000.0);
        if (VaultDeadlineExpired(0) || !VaultDeadlineExpired(now - 1000) || VaultDeadlineExpired(now + 60000)) return 2;
        Method activeMethod = class_getInstanceMethod([NSApplication class], @selector(isActive));
        IMP originalActive = method_setImplementation(activeMethod, (IMP)FakeActive);
        int outcome = 0;
        activeFixture = NO; FinishAccountLoginApproval(now + 60000, CaptureApproval, &outcome, 0); if (outcome != Cancelled) return 5;
        activeFixture = YES; outcome = 0; FinishAccountLoginApproval(now + 60000, CaptureApproval, &outcome, 0); if (outcome != Viewed) return 6;
        outcome = 0; FinishAccountLoginApproval(now - 1000, CaptureApproval, &outcome, 0); if (outcome != Expired) return 7;
        activeFixture = NO; outcome = 0; FinishAccountLoginApproval(now + 60000, CaptureApproval, &outcome, 5);
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 50 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ activeFixture = YES; });
        NSDate *until = [NSDate dateWithTimeIntervalSinceNow:2];
        while (!outcome && [until timeIntervalSinceNow] > 0) [[NSRunLoop mainRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
        if (outcome != Viewed) return 8;
        // Every vault operation waits for focus to come back after authentication: a late return goes on, none stops.
        __block int focus = 0;
        activeFixture = NO; WaitForVaultFocus(now + 60000, 5, ^(int value) { focus = value; });
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 150 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ activeFixture = YES; });
        until = [NSDate dateWithTimeIntervalSinceNow:2];
        while (!focus && [until timeIntervalSinceNow] > 0) [[NSRunLoop mainRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
        if (focus != Viewed) return 10;
        focus = 0; activeFixture = NO; WaitForVaultFocus(now + 60000, 2, ^(int value) { focus = value; });
        until = [NSDate dateWithTimeIntervalSinceNow:2];
        while (!focus && [until timeIntervalSinceNow] > 0) [[NSRunLoop mainRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
        if (focus != FocusLost) return 11;
        focus = 0; WaitForVaultFocus(now - 1000, 5, ^(int value) { focus = value; });
        if (focus != Expired) return 12;
        if (VaultFocusRetries * 100 < 3000) return 13;
        method_setImplementation(activeMethod, originalActive);
        Method method = class_getInstanceMethod([NSAlert class], @selector(runModal));
        IMP original = method_setImplementation(method, (IMP)CheckMailForm);
        int result = 0;
        NSDictionary *login = AskForLogin(@"https://naver.com", @"mail:fixture@naver.com", &result);
        if (!checked || ![login[@"username"] isEqualToString:@"fixture@naver.com"]
            || ![login[@"password"] isEqualToString:@"fixture-password"]
            || [login[@"apple"] boolValue] || [login[@"google"] boolValue]) return 1;
        checked=NO; method_setImplementation(method,(IMP)CheckSiteForm);
        NSDictionary *site=AskForLogin(@"https://example.test", @"", &result);
        method_setImplementation(method, original);
        if (!checked || [site[@"apple"] boolValue] || [site[@"google"] boolValue]) return 9;
        checked = NO; method_setImplementation(method, (IMP)PickSecondSite);
        int chosen = 0;
        NSString *picked = ChooseSavedSite(@[@"https://a.example", @"https://b.example"], &chosen);
        if (!checked || ![picked isEqualToString:@"https://b.example"]) { method_setImplementation(method, original); return 14; }
        method_setImplementation(method, (IMP)CloseChooser);
        chosen = 0; picked = ChooseSavedSite(@[@"https://a.example"], &chosen);
        method_setImplementation(method, original);
        if (picked || chosen != Cancelled) return 15;
        // A refusal note takes a lower-case reason word only; anything else is dropped without a line.
        AgentsToZBrowserKeychainNote("not-focused"); AgentsToZBrowserKeychainNote("https://a.example"); AgentsToZBrowserKeychainNote(NULL);
        return CheckDisposableKeychain() ? 0 : 3;
    }
}
