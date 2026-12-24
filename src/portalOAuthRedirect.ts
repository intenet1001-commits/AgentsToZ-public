import { isLocalWeb } from './lib/env';

export function resolvePortalOAuthRedirect(
  origin: string,
  pathname: string,
  localWeb: boolean,
): string {
  const targetPath = localWeb && pathname.startsWith('/') ? pathname : '/';
  return new URL(targetPath, origin).toString();
}

/** Preserve /portal.html in source development; hosted portal auth returns to root. */
export function portalOAuthRedirectUrl(): string {
  return resolvePortalOAuthRedirect(window.location.origin, window.location.pathname, isLocalWeb());
}

/** Hosted sign-in is scoped to an exact HTTPS origin supplied by the operator. */
export function resolveHostedPortalOrigin(input: string): string | null {
  try {
    const url = new URL(input.trim());
    return url.protocol === 'https:' && !url.username && !url.password
      && url.pathname === '/' && !url.search && !url.hash ? url.origin : null;
  } catch {
    return null;
  }
}

/** The setup field also accepts the public Workroom URL shown in the browser. */
export function resolvePortalSetupOrigin(input: string): string | null {
  const address = input.trim();
  if (/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.vercel\.app\/?$/i.test(address)) {
    return resolveHostedPortalOrigin('https://' + address);
  }
  const workroomAddress = address.match(/^(https:\/\/[^/?#]+)\/remote\/?$/i);
  return resolveHostedPortalOrigin(workroomAddress?.[1] ?? address);
}
