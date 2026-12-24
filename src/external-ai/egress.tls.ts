/**
 * Test-only door to the fixed-TLS wrapper of `egress.ts` (비평 9): it takes a URL, never a service or a host override,
 * so the TLS test can aim it at a local self-signed server. Nothing outside `tests/` may import this file (a static test
 * checks it); production code reaches the network only through `externalAiSend`.
 */
export {testOnlyFetchWithFixedTls as fetchWithFixedTls} from './egress';
