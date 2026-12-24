/* Node-API v1. This addon protects the inherited socket and verifies its Main peer; it grants no input or keychain authority. */
#define NAPI_VERSION 1
#include <node_api.h>
#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#include <bsm/libbsm.h>
#include <libproc.h>
#include <string.h>
#include <sys/un.h>
#include <fcntl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>
#include <pthread.h>
#include <stdio.h>
#include "peer_pin.h"

/* Each inherited descriptor has a separate one-shot pin. The reserve must have exactly the same Main audit token. */
static peer_pin main_pin = {0}, community_pin = {0};
static pthread_mutex_t main_pin_lock = PTHREAD_MUTEX_INITIALIZER;
typedef enum {
    VERIFY_OK, VERIFY_PEER_TOKEN, VERIFY_PEER_PIN, VERIFY_PROCESS_PATH, VERIFY_ALLOCATION,
    VERIFY_GUEST, VERIFY_REQUIREMENT, VERIFY_SIGNATURE, VERIFY_PROCESS_CHANGED, VERIFY_TOKEN_CHANGED
} verify_result;
static verify_result verified_main(int descriptor, const peer_pin *expected, audit_token_t *verified);
/* Fixed, non-sensitive labels only: never log tokens, PIDs, paths, OSStatus values or credentials. */
static const char *verify_label(verify_result result) {
    switch (result) {
        case VERIFY_OK: return "ok";
        case VERIFY_PEER_TOKEN: return "peer-token";
        case VERIFY_PEER_PIN: return "peer-pin";
        case VERIFY_PROCESS_PATH: return "process-path";
        case VERIFY_ALLOCATION: return "allocation";
        case VERIFY_GUEST: return "guest";
        case VERIFY_REQUIREMENT: return "requirement";
        case VERIFY_SIGNATURE: return "signature";
        case VERIFY_PROCESS_CHANGED: return "process-changed";
        case VERIFY_TOKEN_CHANGED: return "token-changed";
    }
    return "unknown";
}

static int socket_descriptor(napi_env env, napi_callback_info info) {
    size_t count = 1; napi_value value; int32_t descriptor = -1; struct stat status;
    if (napi_get_cb_info(env, info, &count, &value, NULL, NULL) != napi_ok || count != 1 ||
        napi_get_value_int32(env, value, &descriptor) != napi_ok || descriptor < 3 ||
        fstat(descriptor, &status) != 0 || !S_ISSOCK(status.st_mode)) {
        napi_throw_error(env, "invalid-private-socket", "A live inherited socket is required."); return -1;
    }
    return descriptor;
}
static napi_value prepare_link(napi_env env, napi_callback_info info, peer_pin *pin, bool reserve) {
    int descriptor = socket_descriptor(env, info); if (descriptor < 0) return NULL;
    int flags = fcntl(descriptor, F_GETFD);
    if (flags < 0 || fcntl(descriptor, F_SETFD, flags | FD_CLOEXEC) < 0) {
        napi_throw_error(env, "private-socket-unsafe", "Cannot prevent private socket inheritance."); return NULL;
    }
    flags = fcntl(descriptor, F_GETFD);
    if (flags < 0 || (flags & FD_CLOEXEC) == 0) {
        napi_throw_error(env, "private-socket-unsafe", "Cannot prevent private socket inheritance."); return NULL;
    }
    pthread_mutex_lock(&main_pin_lock);
    if (!peer_pin_begin(pin, descriptor)) {
        pthread_mutex_unlock(&main_pin_lock);
        napi_throw_error(env, "private-socket-already-prepared", "The private socket was already prepared."); return NULL;
    }
    audit_token_t token = {0};
    verify_result initial = verified_main(descriptor, NULL, &token);
    if (reserve && initial == VERIFY_OK && !peer_pin_same_main(&main_pin, descriptor, &token))
        initial = VERIFY_PEER_PIN;
    if (initial != VERIFY_OK) fprintf(stderr, "[ComputerUseMainVerification] %s %s\n",
        reserve ? "prepare-reserve" : "prepare", verify_label(initial));
    peer_pin_commit(pin, &token, initial == VERIFY_OK);
    pthread_mutex_unlock(&main_pin_lock);
    napi_value result; napi_get_boolean(env, true, &result); return result;
}
static napi_value prepare(napi_env env, napi_callback_info info) {
    return prepare_link(env, info, &main_pin, false);
}
static napi_value prepare_community(napi_env env, napi_callback_info info) {
    return prepare_link(env, info, &community_pin, true);
}
/* LOCAL_PEERTOKEN reflects the peer socket's last accessor, not an immutable socket owner.
 * Pin only after the first Security check; compare with that token on all subsequent checks.
 * This cannot prove who held or transferred the endpoint before the first check. */
static verify_result verified_main(int descriptor, const peer_pin *expected_pin, audit_token_t *verified) {
    audit_token_t token = {0}, after = {0}; socklen_t len = sizeof(token), after_len = sizeof(after);
    if (getsockopt(descriptor, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &len) != 0 || len != sizeof(token)) return VERIFY_PEER_TOKEN;
    if (expected_pin && !peer_pin_matches(expected_pin, descriptor, &token)) return VERIFY_PEER_PIN;
    pid_t pid = audit_token_to_pid(token);
    char path[PROC_PIDPATHINFO_MAXSIZE] = {0}, after_path[PROC_PIDPATHINFO_MAXSIZE] = {0};
    const char *expected = "/Applications/AgentsToZ_byCS.app/Contents/MacOS/app";
    if (pid <= 1 || proc_pidpath(pid, path, sizeof(path)) <= 0 || strcmp(path, expected) != 0) return VERIFY_PROCESS_PATH;
    CFDataRef data = CFDataCreate(kCFAllocatorDefault, (const UInt8 *)&token, sizeof(token));
    if (!data) return VERIFY_ALLOCATION;
    const void *keys[] = {kSecGuestAttributeAudit}; const void *values[] = {data};
    CFDictionaryRef attrs = CFDictionaryCreate(kCFAllocatorDefault, keys, values, 1,
        &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    SecCodeRef code = NULL; SecRequirementRef requirement = NULL;
    OSStatus result = attrs ? SecCodeCopyGuestWithAttributes(NULL, attrs, kSecCSDefaultFlags, &code) : errSecAllocate;
    verify_result reason = !attrs ? VERIFY_ALLOCATION : result != errSecSuccess ? VERIFY_GUEST : VERIFY_OK;
    if (result == errSecSuccess) {
        result = SecRequirementCreateWithString(CFSTR("anchor apple generic and identifier \"com.intenet.agentstozbycs\" and certificate leaf[subject.OU] = \"DA8QKAQ2C9\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"), kSecCSDefaultFlags, &requirement);
        if (result != errSecSuccess) reason = VERIFY_REQUIREMENT;
    }
    if (result == errSecSuccess) {
        result = SecCodeCheckValidity(code, kSecCSStrictValidate, requirement);
        if (result != errSecSuccess) reason = VERIFY_SIGNATURE;
    }
    if (requirement) CFRelease(requirement); if (code) CFRelease(code); if (attrs) CFRelease(attrs); CFRelease(data);
    if (reason != VERIFY_OK) return reason;
    if (proc_pidpath(pid, after_path, sizeof(after_path)) <= 0 || strcmp(after_path, expected) != 0) return VERIFY_PROCESS_CHANGED;
    if (getsockopt(descriptor, SOL_LOCAL, LOCAL_PEERTOKEN, &after, &after_len) != 0 || after_len != sizeof(after) || memcmp(&token, &after, sizeof(token)) != 0) return VERIFY_TOKEN_CHANGED;
    if (verified) *verified = token;
    return VERIFY_OK;
}
static napi_value verify_main(napi_env env, napi_callback_info info) {
    int descriptor = socket_descriptor(env, info); if (descriptor < 0) return NULL;
    pthread_mutex_lock(&main_pin_lock);
    verify_result result = main_pin.pinned && main_pin.descriptor == descriptor
        ? verified_main(descriptor, &main_pin, NULL) : VERIFY_PEER_PIN;
    /* The JS link closes on the first failed recheck. Only log a recheck after a successful initial proof. */
    static bool reported_recheck = false;
    if (main_pin.pinned && result != VERIFY_OK && !reported_recheck) {
        reported_recheck = true;
        fprintf(stderr, "[ComputerUseMainVerification] recheck %s\n", verify_label(result));
    }
    pthread_mutex_unlock(&main_pin_lock);
    napi_value value; napi_get_boolean(env, result == VERIFY_OK, &value); return value;
}
static napi_value verify_community(napi_env env, napi_callback_info info) {
    int descriptor = socket_descriptor(env, info); if (descriptor < 0) return NULL;
    pthread_mutex_lock(&main_pin_lock);
    bool verified = community_pin.pinned && community_pin.descriptor == descriptor
        && verified_main(descriptor, &community_pin, NULL) == VERIFY_OK;
    pthread_mutex_unlock(&main_pin_lock);
    napi_value value; napi_get_boolean(env, verified, &value); return value;
}
/* The Workroom browser's DevTools link is a second inherited socket. It only needs close-on-exec before any child can
 * spawn; it has no Main pin and never reads or changes the computer-use one. One descriptor, once per process. */
static bool devtools_protected = false;
static pthread_mutex_t devtools_lock = PTHREAD_MUTEX_INITIALIZER;
static napi_value protect(napi_env env, napi_callback_info info) {
    int descriptor = socket_descriptor(env, info); if (descriptor < 0) return NULL;
    pthread_mutex_lock(&devtools_lock);
    /* Any validated attempt consumes the guard: a refused descriptor is never retried with another one. */
    bool first = !devtools_protected; devtools_protected = true;
    int flags = first ? fcntl(descriptor, F_GETFD) : -1;
    bool safe = first && flags >= 0 && fcntl(descriptor, F_SETFD, flags | FD_CLOEXEC) == 0 &&
        (flags = fcntl(descriptor, F_GETFD)) >= 0 && (flags & FD_CLOEXEC) != 0;
    pthread_mutex_unlock(&devtools_lock);
    if (!first) { napi_throw_error(env, "private-socket-already-protected", "The private socket was already protected."); return NULL; }
    if (!safe) { napi_throw_error(env, "private-socket-unsafe", "Cannot prevent private socket inheritance."); return NULL; }
    napi_value result; napi_get_boolean(env, true, &result); return result;
}
static napi_value stop(napi_env env, napi_callback_info info) {
    int descriptor = socket_descriptor(env, info); if (descriptor < 0) return NULL;
    /* Wakes a pending async read before JS closes the descriptor. No retry and no replacement connection. */
    (void)shutdown(descriptor, SHUT_RDWR);
    napi_value result; napi_get_undefined(env, &result); return result;
}
static napi_value initialize(napi_env env, napi_value exports) {
    napi_value fn;
    if (napi_create_function(env, "verifiedMain", NAPI_AUTO_LENGTH, verify_main, NULL, &fn) != napi_ok ||
        napi_set_named_property(env, exports, "verifiedMain", fn) != napi_ok ||
        napi_create_function(env, "prepare", NAPI_AUTO_LENGTH, prepare, NULL, &fn) != napi_ok ||
        napi_set_named_property(env, exports, "prepare", fn) != napi_ok ||
        napi_create_function(env, "prepareCommunity", NAPI_AUTO_LENGTH, prepare_community, NULL, &fn) != napi_ok ||
        napi_set_named_property(env, exports, "prepareCommunity", fn) != napi_ok ||
        napi_create_function(env, "verifiedCommunity", NAPI_AUTO_LENGTH, verify_community, NULL, &fn) != napi_ok ||
        napi_set_named_property(env, exports, "verifiedCommunity", fn) != napi_ok ||
        napi_create_function(env, "protect", NAPI_AUTO_LENGTH, protect, NULL, &fn) != napi_ok ||
        napi_set_named_property(env, exports, "protect", fn) != napi_ok ||
        napi_create_function(env, "stop", NAPI_AUTO_LENGTH, stop, NULL, &fn) != napi_ok ||
        napi_set_named_property(env, exports, "stop", fn) != napi_ok) return NULL;
    return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, initialize)
