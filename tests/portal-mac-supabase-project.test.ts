import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { keepMacSupabaseProject, keepStoredSupabaseProject } from '../src/portalMacSupabaseProject';

const mac = { supabaseUrl: 'https://mac-project.supabase.co', supabaseAnonKey: 'sb_publishable_mac' };
const build = { url: 'https://dev-env-project.supabase.co', key: 'sb_publishable_dev' };
const page = (fields: { supabaseUrl?: string; supabaseAnonKey?: string }) => ({ items: [{ id: 'b1' }], deviceId: 'd1', ...fields });

describe("a bookmarks-page save keeps this Mac's Supabase project (2026-11-23)", () => {
  test("the dev build's own project never replaces the one this Mac uses", () => {
    // What the page wrote on 11-23: its build's .env URL and key over this Mac's.
    const saved = keepMacSupabaseProject(page({ supabaseUrl: build.url, supabaseAnonKey: build.key }), mac, build);
    expect(saved).toEqual(page(mac));
  });

  test('a project the person typed is saved, and a Mac with no project yet takes the build\'s', () => {
    const typed = page({ supabaseUrl: 'https://typed.supabase.co', supabaseAnonKey: 'sb_publishable_typed' });
    expect(keepMacSupabaseProject(typed, mac, build)).toBe(typed);
    const first = page({ supabaseUrl: build.url, supabaseAnonKey: build.key });
    expect(keepMacSupabaseProject(first, {}, build)).toBe(first);
    expect(keepMacSupabaseProject(first, { supabaseUrl: '  ' }, build)).toBe(first);
  });

  test('nothing changes when the build has no project or it is already this Mac\'s', () => {
    const same = page({ supabaseUrl: mac.supabaseUrl, supabaseAnonKey: 'sb_publishable_rotated' });
    expect(keepMacSupabaseProject(same, mac, { url: mac.supabaseUrl, key: 'x' })).toBe(same);
    const plain = page({ supabaseUrl: build.url });
    expect(keepMacSupabaseProject(plain, mac, {})).toBe(plain);
    expect(keepMacSupabaseProject(plain, mac, { url: '' })).toBe(plain);
  });

  test("the page's local-API save goes through it, and the app and deployed paths are unchanged", () => {
    const source = readFileSync(join(import.meta.dir, '..', 'src/PortalManager.tsx'), 'utf8');
    const save = source.slice(source.indexOf('async save(data: PortalData'), source.indexOf('async openUrl('));
    const guard = save.indexOf('keepMacSupabaseProject(safeData, authoritative');
    expect(guard).toBeGreaterThan(save.indexOf("invoke<unknown>('save_portal'"));
    expect(guard).toBeGreaterThan(save.indexOf('if (isDeployedWeb())'));
    expect(save.slice(guard)).toContain('body: JSON.stringify(macData)');
    expect(save.slice(guard)).not.toContain('JSON.stringify(safeData)');
  });
});

describe('a save that is not the settings form keeps the project on disk (2026-11-23, 18:09 → 22:56)', () => {
  const retired = { supabaseUrl: 'https://retired.supabase.co', supabaseAnonKey: 'sb_publishable_retired' };
  test('a page that read the retired project before the file was put back does not write it again', () => {
    // v3054's in-app page opened at 18:03 on the retired project; portal.json was restored at 18:09; its next save
    // (a push, a sync, a restore) carried the old address and key.
    expect(keepStoredSupabaseProject(page(retired), mac)).toEqual(page(mac));
    expect(keepStoredSupabaseProject(page({ supabaseUrl: mac.supabaseUrl, supabaseAnonKey: retired.supabaseAnonKey }), mac)).toEqual(page(mac));
    // A save without the fields does not drop them either.
    expect(keepStoredSupabaseProject(page({}), mac)).toEqual(page(mac));
  });
  test('the person typing a new address, a Mac with no project, and an address without a key yet go through', () => {
    const typed = page({ supabaseUrl: 'https://typed.supabase.co', supabaseAnonKey: 'sb_publishable_typed' });
    expect(keepStoredSupabaseProject(typed, mac, true)).toBe(typed);
    expect(keepStoredSupabaseProject(typed, {})).toBe(typed);
    expect(keepStoredSupabaseProject(typed, { supabaseUrl: ' ' })).toBe(typed);
    const keyed = page({ supabaseUrl: mac.supabaseUrl, supabaseAnonKey: 'sb_publishable_new' });
    expect(keepStoredSupabaseProject(keyed, { supabaseUrl: mac.supabaseUrl })).toBe(keyed);
    const same = page(mac);
    expect(keepStoredSupabaseProject(same, mac)).toBe(same);
  });
  test('the app and the local API both save through it; only the form, after the person typed, passes the change', () => {
    const source = readFileSync(join(import.meta.dir, '..', 'src/PortalManager.tsx'), 'utf8');
    const save = source.slice(source.indexOf('async save(data: PortalData'), source.indexOf('async openUrl('));
    const kept = save.indexOf('keepStoredSupabaseProject(data, authoritative');
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(save.indexOf("invoke<unknown>('save_portal'"));
    expect(kept).toBeLessThan(save.indexOf('if (isDeployedWeb())'));
    expect(save).toContain('preservePortalLocalMetadata(kept, authoritative)');
    // Only saveSettings asks for a change, and only with what the person typed.
    expect(source.match(/supabaseProjectChange: supabaseEdited\.current/g)?.length).toBe(1);
    const settings = source.slice(source.indexOf('async function saveSettings()'), source.indexOf('// ── Filtered items'));
    expect(settings).toContain('persist(next, { supabaseProjectChange: supabaseEdited.current })');
    expect(source).toContain('onChange={e => { supabaseEdited.current = true; setSbUrl(e.target.value); }}');
    expect(source).toContain('onChange={e => { supabaseEdited.current = true; setSbKey(e.target.value); }}');
  });
});
