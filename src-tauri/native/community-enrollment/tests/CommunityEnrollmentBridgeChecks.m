#import <Foundation/Foundation.h>
#include <assert.h>
#include <stdint.h>
#include <stdatomic.h>
#include <unistd.h>
#include <sys/socket.h>
#include <arpa/inet.h>
#include <string.h>
extern NSData *ATZCommunityEnrollmentRequest(NSData *data, NSString *agentDeviceId);
extern NSData *ATZCommunityJoinTicketRequest(NSData *data);
// Deterministic protocol checks never call XPC, launch the listener, touch Keychain, approve or install anything.
int32_t agentstoz_control_request(const uint8_t *request, size_t length, uint8_t **response, size_t *size) { (void)request; (void)length; (void)response; (void)size; abort(); }
void agentstoz_control_response_free(uint8_t *response) { (void)response; abort(); }
int32_t agentstoz_community_join_ticket(const uint8_t *request, size_t length, uint8_t *response, size_t capacity, size_t *written) { (void)request; (void)length; (void)response; (void)capacity; (void)written; abort(); }
int32_t agentstoz_community_local_consent(const uint8_t *request, size_t length, uint8_t *response, size_t capacity, size_t *written) { (void)request; (void)length; (void)response; (void)capacity; (void)written; abort(); }
extern BOOL ATZIsScreenInviteOperation(id);
#ifdef ATZ_ENROLLMENT_CHECKS
extern void ATZTestScreenDispatch(int, NSData *, NSString *);
static dispatch_semaphore_t workerStarted, releaseWorker;
static atomic_bool reserved, closed;
static int fixtureToken;
void *agentstoz_phone_invite_prepare_open(const uint8_t *r, size_t l, const uint8_t *p, size_t n) {
    assert(n == 32 && l != 0 && r && p);
    atomic_store(&reserved, true);
    return &fixtureToken;
}
int32_t agentstoz_phone_invite_finish_open(void *p) {
    assert(p == &fixtureToken);
    dispatch_semaphore_signal(workerStarted);
    assert(dispatch_semaphore_wait(releaseWorker, dispatch_time(DISPATCH_TIME_NOW, 2*NSEC_PER_SEC)) == 0);
    return atomic_load(&closed) ? 0 : 1;
}
int32_t agentstoz_phone_invite_screen(const uint8_t *r, size_t l, const uint8_t *p, size_t n, uint8_t *d, size_t c, size_t *w) {
    NSDictionary *req = [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:r length:l] options:0 error:nil];
    assert([req[@"operation"] isEqual:@"phone-invite-close"] && atomic_load(&reserved));
    atomic_store(&closed, true);
    const char *ok = "{\"ok\":true}"; *w = strlen(ok); assert(*w <= c); memcpy(d, ok, *w); return 0;
}
static NSDictionary *DispatchResult(int fd) {
    uint32_t size = 0; assert(recv(fd, &size, 4, MSG_WAITALL) == 4);
    size = ntohl(size); assert(size > 0 && size < 256);
    uint8_t bytes[256]; assert(recv(fd, bytes, size, MSG_WAITALL) == size); close(fd);
    return [NSJSONSerialization JSONObjectWithData:[NSData dataWithBytes:bytes length:size] options:0 error:nil];
}
static void CheckCloseDuringOpen(void) {
    int opening[2], closing[2], busy[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, opening) == 0);
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, closing) == 0);
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, busy) == 0);
    workerStarted = dispatch_semaphore_create(0); releaseWorker = dispatch_semaphore_create(0);
    NSData *open = [@"{\"operation\":\"phone-invite-open\"}" dataUsingEncoding:NSUTF8StringEncoding];
    ATZTestScreenDispatch(opening[0], open, @"phone-invite-open");
    assert(atomic_load(&reserved)); // true before listener can accept the next socket
    assert(dispatch_semaphore_wait(workerStarted, dispatch_time(DISPATCH_TIME_NOW, 2*NSEC_PER_SEC)) == 0);
    ATZTestScreenDispatch(busy[0], open, @"phone-invite-open");
    char byte; assert(recv(busy[1], &byte, 1, 0) == 0); close(busy[1]);
    NSData *cancel = [@"{\"operation\":\"phone-invite-close\"}" dataUsingEncoding:NSUTF8StringEncoding];
    ATZTestScreenDispatch(closing[0], cancel, @"phone-invite-close");
    assert([DispatchResult(closing[1]) isEqual:(@{@"ok":@YES})]);
    dispatch_semaphore_signal(releaseWorker);
    assert([DispatchResult(opening[1]) isEqual:(@{@"ok":@NO})]);
    puts("bounded native dispatch: reservation before scheduling, concurrent open refused, close wins");
}
#else
int32_t agentstoz_phone_invite_screen(const uint8_t *r, size_t l, const uint8_t *p, size_t n, uint8_t *d, size_t c, size_t *w) { abort(); }
void *agentstoz_phone_invite_prepare_open(const uint8_t *r, size_t l, const uint8_t *p, size_t n) { abort(); }
int32_t agentstoz_phone_invite_finish_open(void *p) { abort(); }
#endif
static NSData *Translated(NSData *data) { return ATZCommunityEnrollmentRequest(data, @"33333333-3333-4333-8333-333333333333"); }
static NSData *Encoded(id value) { return [NSJSONSerialization dataWithJSONObject:value options:0 error:nil]; }
int main(void) {
    @autoreleasepool {
        NSString *profile = @"11111111-1111-4111-8111-111111111111", *device = @"22222222-2222-4222-8222-222222222222";
        NSDictionary *prepare = @{@"operation":@"prepare",@"profileId":profile,@"deviceId":device};
        NSData *request = Translated(Encoded(prepare)); assert(request);
        NSDictionary *native = [NSJSONSerialization JSONObjectWithData:request options:0 error:nil];
        assert([native[@"agentDeviceId"] isEqual:@"33333333-3333-4333-8333-333333333333"]);
        assert([native[@"v"] isEqual:@3] && [native[@"channel"] isEqual:@"management"] && [native[@"op"] isEqual:@"community-prepare"]);
        assert(!Translated(Encoded(@{@"operation":@1,@"profileId":profile,@"deviceId":device})));
        assert(!ATZCommunityEnrollmentRequest(Encoded(prepare), nil));
        NSMutableDictionary *spoofed = [prepare mutableCopy]; spoofed[@"agentDeviceId"] = profile;
        assert(!Translated(Encoded(spoofed)));
        NSMutableDictionary *forged = [prepare mutableCopy]; forged[@"channel"] = @"management";
        assert(!Translated(Encoded(forged)));
        for (NSString *operation in @[@"screen-start",@"input",@"sign",@"community-disable",@"community-authorize"]) {
            assert(!Translated(Encoded(@{@"operation":operation,@"profileId":profile,@"deviceId":device})));
        }
        NSData *disabled = Translated(Encoded(@{@"operation":@"disable"})); assert(disabled);
        NSDictionary *disableNative = [NSJSONSerialization JSONObjectWithData:disabled options:0 error:nil];
        assert(disableNative.count == 3 && [disableNative[@"op"] isEqual:@"community-disable"]);
        assert(!Translated(Encoded(@{@"operation":@"disable",@"deviceId":device})));
        NSString *signature = [@"" stringByPaddingToLength:86 withString:@"a" startingAtIndex:0];
        NSDictionary *install = @{@"operation":@"install",@"requestId":device,@"envelope":@{@"payload":@"fixture",@"signature":signature}};
        assert(Translated(Encoded(install)));
        assert(!Translated(Encoded(@{@"operation":@"install",@"requestId":device,@"envelope":@{@"payload":@"fixture",@"signature":signature,@"hostSignature":signature}})));
        assert(!Translated(Encoded(@{@"operation":@"prepare",@"profileId":@"not-a-uuid",@"deviceId":device})));
        // join-ticket: exactly profile, device and a lowercase hex digest; never through the Control translation.
        NSString *digest = [@"" stringByPaddingToLength:64 withString:@"a" startingAtIndex:0];
        NSDictionary *ticket = @{@"operation":@"join-ticket",@"profileId":profile,@"deviceId":device,@"digest":digest};
        NSDictionary *forwarded = [NSJSONSerialization JSONObjectWithData:ATZCommunityJoinTicketRequest(Encoded(ticket)) options:0 error:nil];
        assert([forwarded isEqual:(@{@"profileId":profile,@"deviceId":device,@"digest":digest})]);
        assert(!Translated(Encoded(ticket)));
        NSMutableDictionary *extra = [ticket mutableCopy]; extra[@"serviceRoleKey"] = @"x"; assert(!ATZCommunityJoinTicketRequest(Encoded(extra)));
        for (NSString *bad in @[@"AAAA", [digest uppercaseString], [digest substringToIndex:63], [[digest substringToIndex:63] stringByAppendingString:@"g"]]) {
            NSMutableDictionary *wrong = [ticket mutableCopy]; wrong[@"digest"] = bad; assert(!ATZCommunityJoinTicketRequest(Encoded(wrong)));
        }
        NSMutableDictionary *other = [ticket mutableCopy]; other[@"operation"] = @"prepare"; assert(!ATZCommunityJoinTicketRequest(Encoded(other)));
        NSMutableDictionary *badDevice = [ticket mutableCopy]; badDevice[@"deviceId"] = @"not-a-uuid"; assert(!ATZCommunityJoinTicketRequest(Encoded(badDevice)));
        for (NSString *op in @[@"phone-invite-open", @"phone-invite-check", @"phone-invite-consume", @"phone-invite-close"]) {
            assert(ATZIsScreenInviteOperation(op));
            assert(!Translated(Encoded(@{@"operation":op})));
            assert(!ATZCommunityJoinTicketRequest(Encoded(@{@"operation":op})));
        }
        for (id op in @[@"local-consent", @"join-ticket", @"install", @"community-invite-bind", @1])
            assert(!ATZIsScreenInviteOperation(op));
#if defined(ATZ_ENROLLMENT_CHECKS)
        CheckCloseDuringOpen();
#endif
        puts("community enrollment bridge protocol: PASS");
    }
    return 0;
}
