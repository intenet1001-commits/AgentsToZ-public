import {expect,test} from 'bun:test';
import {mobileHostErrorDetail,mobileHostKeepsLink,relayEndReason} from '../src/communityMobileControlHost';
import {NativeCommunityMobileIdentityError} from '../src/communityMobileNativeIdentity';
import {CommunityAccessClientError} from '../src/communityAccessClient';
import {ComputerUseLinkError} from '../src/computerUseMainLink';

test('mobile host log detail keeps our codes and never an arbitrary error message', () => {
  expect(mobileHostErrorDetail(new Error('AUTH_DEVICE_MISMATCH'))).toBe('AUTH_DEVICE_MISMATCH');
  expect(mobileHostErrorDetail(new TypeError('token abc.def leaked https://x'))).toBe('TypeError');
  expect(mobileHostErrorDetail(new Error('lowercase secret'))).toBe('Error');
  expect(mobileHostErrorDetail('raw string')).toBe('string');
});

test('a refused native request keeps the helper code in the log detail', () => {
  expect(mobileHostErrorDetail(new Error('NATIVE_COMPONENT_REFUSED_SIGNED_MAIN_REQUIRED_FOR_A_LONG_HELPER_CODE_NAME'))).toBe('NATIVE_COMPONENT_REFUSED_SIGNED_MAIN_REQUIRED_FOR_A_LONG_HELPER_CODE_NAME');
});

// 2026-12-06 F1 hardening: which refresh failures leave a connected phone link up. Identity, policy and unknown errors end it.
// NATIVE_REFRESH_MISMATCH ends it too (review D3): the superseded race no longer produces it, so it means an answer from
// Control that cannot happen (no boolean `installed`, or another lease's revision or expiry).
test('only failures that say nothing about this Mac keep a connected phone link', () => {
  for(const kept of [new CommunityAccessClientError('SERVICE_UNAVAILABLE','unknown'),
    new CommunityAccessClientError('RESPONSE_UNCONFIRMED','unknown'),new ComputerUseLinkError('busy',true),new ComputerUseLinkError('queue-timeout',true),
    new ComputerUseLinkError('outcome-unknown',false)])expect(mobileHostKeepsLink(kept)).toBe(true);
  for(const ended of ['NATIVE_REFRESH_MISMATCH','NATIVE_CONTEXT_CHANGED','NATIVE_IDENTITY_ENDED','NATIVE_KEY_EPOCH_CHANGED','NATIVE_CAPABILITY_DENIED','NATIVE_MAIN_REQUIRED',
    'NATIVE_PRINCIPAL_MISMATCH','NATIVE_INVALID_CONTEXT','NATIVE_ENROLLMENT_REQUIRED','NATIVE_COMPONENT_REFUSED_COMMUNITY_NOT_AUTHORIZED'])
    expect(mobileHostKeepsLink(new NativeCommunityMobileIdentityError(ended))).toBe(false);
  for(const ended of [new CommunityAccessClientError('DEVICE_REVOKED','refused'),new ComputerUseLinkError('main-changed',true),new ComputerUseLinkError('unavailable',true),
    new Error('AUTH_NOT_PERMITTED'),new Error('NATIVE_REFRESH_MISMATCH'),new TypeError('fetch failed'),Object.assign(new Error('x'),{code:'busy'}),null,'busy'])
    expect(mobileHostKeepsLink(ended)).toBe(false);
});

test('the relay end reason in the log is the relay client\'s own code or a fixed word', () => {
  expect(relayEndReason('RENEWAL_FAILED')).toBe('RENEWAL_FAILED');expect(relayEndReason('LEASE_EXPIRED')).toBe('LEASE_EXPIRED');
  expect(relayEndReason('token abc')).toBe('UNSPECIFIED');expect(relayEndReason(undefined)).toBe('UNSPECIFIED');expect(relayEndReason('X'.repeat(60))).toBe('UNSPECIFIED');
});
