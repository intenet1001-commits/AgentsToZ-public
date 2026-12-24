#import <Foundation/Foundation.h>
#import <ServiceManagement/ServiceManagement.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

// 「로그인할 때 자동으로 열기」 for this app (SMAppService.mainApp, macOS 13+), the same switch AgentsToZ Screen uses
// (native/screen-control/Sources/ScreenHost/ScreenService.swift). The codes are shared with src/work_mode/login_item.rs.
enum { LoginItemUnsupported = 0, LoginItemOff = 1, LoginItemOn = 2, LoginItemApproval = 3, LoginItemFailed = -1 };

/// Only an installed app bundle has a login item of its own. `tauri dev` and `cargo test` run a bare executable,
/// which must never register itself in the person's Login Items.
static BOOL InstalledApp(void) {
    NSBundle *bundle = NSBundle.mainBundle;
    return [bundle.bundleURL.pathExtension isEqualToString:@"app"] && bundle.bundleIdentifier.length > 0;
}

static int32_t CurrentStatus(void) API_AVAILABLE(macos(13.0)) {
    switch (SMAppService.mainAppService.status) {
        case SMAppServiceStatusEnabled: return LoginItemOn;
        case SMAppServiceStatusRequiresApproval: return LoginItemApproval;
        default: return LoginItemOff;
    }
}

int32_t agentstoz_login_item_status(void) {
    @autoreleasepool {
        if (!InstalledApp()) return LoginItemUnsupported;
        if (@available(macOS 13.0, *)) return CurrentStatus();
        return LoginItemUnsupported;
    }
}

/// Registers or unregisters, then reports what the system says now. A failure that still leaves the wanted result
/// (already registered, waiting for the person's approval, already gone) is not an error: the state says it all.
int32_t agentstoz_login_item_set(bool on, char *message, size_t capacity) {
    @autoreleasepool {
        if (capacity > 0) message[0] = '\0';
        if (!InstalledApp()) return LoginItemUnsupported;
        if (@available(macOS 13.0, *)) {
            NSError *error = nil;
            SMAppService *service = SMAppService.mainAppService;
            BOOL done = on ? [service registerAndReturnError:&error] : [service unregisterAndReturnError:&error];
            int32_t status = CurrentStatus();
            if (done || (on ? status != LoginItemOff : status == LoginItemOff)) return status;
            NSString *reason = error.localizedDescription ?: @"unknown";
            if (capacity > 0) strlcpy(message, reason.UTF8String ?: "unknown", capacity);
            return LoginItemFailed;
        }
        return LoginItemUnsupported;
    }
}

/// System Settings › General › Login Items. Apple's call reports nothing back, so the caller says it only asked.
bool agentstoz_login_item_open_settings(void) {
    @autoreleasepool {
        if (!InstalledApp()) return false;
        if (@available(macOS 13.0, *)) {
            dispatch_async(dispatch_get_main_queue(), ^{ [SMAppService openSystemSettingsLoginItems]; });
            return true;
        }
        return false;
    }
}
