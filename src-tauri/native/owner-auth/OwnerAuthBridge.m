#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>
#include <stdint.h>

// The Mac owner's own confirmation (Touch ID, Watch or the Mac password) before a change only a person may make — moving a
// community seat (src/community_seat_write.rs). It never runs on the main thread: the caller blocks in a worker until the
// system sheet answers or the deadline passes. The codes are shared with that file.
enum { OwnerAuthOk = 0, OwnerAuthCancelled = 1, OwnerAuthUnavailable = 2, OwnerAuthFailed = 3, OwnerAuthTimedOut = 4, OwnerAuthWrongThread = 5 };

static int32_t owner_authenticate(const char *reason_utf8, uint32_t timeout_seconds, LAPolicy policy, BOOL biometricOnly) {
    if ([NSThread isMainThread]) return OwnerAuthWrongThread;
    NSString *reason = reason_utf8 ? [NSString stringWithUTF8String:reason_utf8] : nil;
    if (reason.length == 0 || reason.length > 200) return OwnerAuthFailed;
    LAContext *context = [[LAContext alloc] init];
    // No 「암호 사용」 button where only Touch ID or a Watch counts.
    if (biometricOnly) context.localizedFallbackTitle = @"";
    NSError *cannot = nil;
    if (![context canEvaluatePolicy:policy error:&cannot]) return OwnerAuthUnavailable;
    dispatch_semaphore_t answered = dispatch_semaphore_create(0);
    __block int32_t result = OwnerAuthFailed;
    [context evaluatePolicy:policy localizedReason:reason reply:^(BOOL okay, NSError *error) {
        if (okay) result = OwnerAuthOk;
        else if (error.code == LAErrorUserCancel || error.code == LAErrorSystemCancel || error.code == LAErrorAppCancel
                 || error.code == LAErrorUserFallback) result = OwnerAuthCancelled;
        else if (error.code == LAErrorBiometryNotAvailable || error.code == LAErrorPasscodeNotSet) result = OwnerAuthUnavailable;
        else result = OwnerAuthFailed;
        dispatch_semaphore_signal(answered);
    }];
    uint32_t seconds = timeout_seconds == 0 || timeout_seconds > 300 ? 120 : timeout_seconds;
    if (dispatch_semaphore_wait(answered, dispatch_time(DISPATCH_TIME_NOW, (int64_t)seconds * NSEC_PER_SEC)) != 0) {
        // The sheet is withdrawn; a late answer is not taken.
        [context invalidate];
        return OwnerAuthTimedOut;
    }
    [context invalidate];
    return result;
}

int32_t agentstoz_owner_authenticate(const char *reason_utf8, uint32_t timeout_seconds) {
    return owner_authenticate(reason_utf8, timeout_seconds, LAPolicyDeviceOwnerAuthentication, NO);
}

// Touch ID or an Apple Watch only — no Mac password (widening a Screen-registered device's Workroom scope, owner decision 12;
// src/screen_workroom_scope.rs). Older macOS without the policy answers «unavailable». The SDK's macro, not the enum name: the
// name is deprecated from macOS 15 (renamed «…OrCompanion», the same value 4), which -Werror would refuse.
int32_t agentstoz_owner_authenticate_biometric(const char *reason_utf8, uint32_t timeout_seconds) {
    if (@available(macOS 10.15, *)) {
        return owner_authenticate(reason_utf8, timeout_seconds, (LAPolicy)kLAPolicyDeviceOwnerAuthenticationWithBiometricsOrWatch, YES);
    }
    return OwnerAuthUnavailable;
}
