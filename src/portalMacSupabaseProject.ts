/**
 * Which Supabase project a bookmarks-page save may write into this Mac's portal.json.
 *
 * A dev page (vite on this Mac's local API, src/PortalManager.tsx) is built with its checkout's `.env`, and the page
 * prefers that build's VITE_SUPABASE_URL/ANON_KEY so a browser session matches the project it signed in to. Those name
 * the page's project, not this Mac's. Saving them made portal.json point at another project while the stored
 * service_role key still belonged to the first, so every server-side call failed with "Invalid API key" and this Mac
 * dropped out of the community for hours, twice (2026-10-18 and 2026-11-23, both from a checkout whose `.env` still
 * named the retired project).
 *
 * So while this Mac already has a project, a save that only carries the build's own URL keeps the stored URL and key.
 * A URL the person typed (anything other than the build's) is saved as before, and a Mac with no project yet still
 * takes the build's.
 */
export interface SupabaseProjectFields {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
}

export function keepMacSupabaseProject<T extends SupabaseProjectFields>(
  next: T,
  stored: SupabaseProjectFields,
  build: { url?: string; key?: string },
): T {
  const buildUrl = build.url?.trim();
  const storedUrl = stored.supabaseUrl?.trim();
  if (!buildUrl || !storedUrl || storedUrl === buildUrl) return next;
  if (next.supabaseUrl?.trim() !== buildUrl) return next;
  return { ...next, supabaseUrl: stored.supabaseUrl, supabaseAnonKey: stored.supabaseAnonKey };
}

/**
 * Every save except the settings form's own keeps the project already on disk (2026-11-23, the second time that day).
 * v3054's in-app bookmarks page opened at 18:03, while portal.json still named the retired project. The file was put
 * back at 18:09, and that page's next save wrote the old address and key again; later versions read them from disk, and
 * this Mac was out of the community until 23:29. Push, sync, restore and the first load carry the address the page read
 * when it opened, which need not be this Mac's any more. Only the person typing a new address in the settings form
 * (`change`) moves it; a Mac with no project yet takes the page's.
 */
export function keepStoredSupabaseProject<T extends SupabaseProjectFields>(next: T, stored: SupabaseProjectFields, change = false): T {
  const storedUrl = stored.supabaseUrl?.trim();
  if (change || !storedUrl) return next;
  // A Mac that has an address but no key yet may take the page's key for that same address.
  if (!stored.supabaseAnonKey && next.supabaseUrl?.trim() === storedUrl) return next;
  if (next.supabaseUrl === stored.supabaseUrl && next.supabaseAnonKey === stored.supabaseAnonKey) return next;
  return { ...next, supabaseUrl: stored.supabaseUrl, supabaseAnonKey: stored.supabaseAnonKey };
}
