import { describe, expect, test } from 'bun:test';
import { resolveHostedPortalOrigin, resolvePortalOAuthRedirect, resolvePortalSetupOrigin } from '../src/portalOAuthRedirect';

describe('portal OAuth return path', () => {
  test('keeps the source portal entrypoint without query or fragment', () => {
    expect(resolvePortalOAuthRedirect('http://127.0.0.1:9000', '/portal.html', true))
      .toBe('http://127.0.0.1:9000/portal.html');
  });

  test('keeps the deployed portal callback on its canonical root', () => {
    expect(resolvePortalOAuthRedirect('https://portal.example', '/portal.html', false))
      .toBe('https://portal.example/');
  });
});

test('setup accepts a copied Workroom address or Vercel hostname as the portal home', () => {
  expect(resolvePortalSetupOrigin(' https://portal.example/remote/ ')).toBe('https://portal.example');
  expect(resolvePortalSetupOrigin('https://portal.example/remote')).toBe('https://portal.example');
  expect(resolvePortalSetupOrigin('portal-qa.vercel.app')).toBe('https://portal-qa.vercel.app');
  expect(resolvePortalSetupOrigin('portal-qa.vercel.app/')).toBe('https://portal-qa.vercel.app');
  expect(resolvePortalSetupOrigin('https://portal.example/')).toBe('https://portal.example');
  expect(resolveHostedPortalOrigin('https://portal.example/remote/')).toBeNull();
  for (const address of [
    'http://portal.example/remote/',
    'https://portal.example/remote/project',
    'https://portal.example/remote/#pairing',
    'https://portal.example/remote/?code=callback',
    'https://user:password@portal.example/remote/',
    'portal-qa.vercel.app.unrelated.example',
    'portal.example',
  ]) {
    expect(resolvePortalSetupOrigin(address)).toBeNull();
  }
});

test('the setup wizard gives each provider the exact deployed address', () => {
  const origin = resolveHostedPortalOrigin(' https://my-portal.vercel.app/ ');
  expect(origin).toBe('https://my-portal.vercel.app');
  expect(resolvePortalOAuthRedirect(origin!, '/', false)).toBe('https://my-portal.vercel.app/');
  expect(resolveHostedPortalOrigin('https://portal.example')).toBe('https://portal.example');
  for (const address of ['http://portal.example', 'https://portal.example/setup',
    'https://portal.example/?code=callback', 'https://portal.example/#session',
    'https://user:password@portal.example']) {
    expect(resolveHostedPortalOrigin(address)).toBeNull();
  }
});
