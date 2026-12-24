import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BROWSER_KEYCHAIN_BROWSE, browserKeychainRefusal, browserKeychainViewRequest } from '../src/browserKeychainRefusal';

const root = join(import.meta.dir, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

test('「저장한 로그인 보기」 with an empty address opens the saved-site list instead of being a dead button', () => {
  expect(browserKeychainViewRequest('', null)).toBe('browse');
  expect(browserKeychainViewRequest('   ', null)).toBe('browse');
  expect(browserKeychainViewRequest('https://example.com', 'https://example.com')).toBe('view');
  // Something typed that is not a site is said to be wrong, not silently swapped for the list.
  expect(browserKeychainViewRequest('not a site', null)).toBe('invalid');
  const form = read('src/BrowserHubAccess.tsx');
  const view = form.slice(form.indexOf('data-testid="browser-hub-keychain-view"') - 120, form.indexOf('data-testid="browser-hub-keychain-view"') + 320);
  // The view button is off only while a request runs; save and delete still need a site.
  expect(view).toContain('disabled={busy} data-testid="browser-hub-keychain-view"');
  expect(view).toContain('browserKeychainViewRequest(address,origin)');
  expect(form).toContain("address: operation === 'browse' ? '' : origin");
  expect(form).toContain("disabled={busy||!origin} onClick={()=>void manage('save')}");
  expect(form).toContain("disabled={busy||!origin} onClick={()=>void manage('remove')}");
  expect(form).toContain('data-testid="browser-hub-keychain-browse-hint"');
  expect(form).toContain("data-testid=\"browser-hub-keychain-library\" onClick={()=>void manage('browse')}");
  for (const lang of ['ko', 'en'] as const) { expect(BROWSER_KEYCHAIN_BROWSE[lang].hint.length).toBeGreaterThan(20); expect(BROWSER_KEYCHAIN_BROWSE[lang].none.length).toBeGreaterThan(10); }
});

test('each refusal says its own reason, and an unknown one falls back to the general sentence', () => {
  for (const lang of ['ko', 'en'] as const) {
    const sentences = ['untrusted-window', 'not-focused', 'busy'].map(reason => browserKeychainRefusal(reason, lang));
    for (const sentence of sentences) expect(typeof sentence).toBe('string');
    expect(new Set(sentences).size).toBe(3);
  }
  expect(browserKeychainRefusal('not-focused', 'ko')).toContain('앞에 있지 않아');
  for (const other of ['unavailable', 'invalid', 'toString', '__proto__', '', undefined, null, 7, {}]) expect(browserKeychainRefusal(other, 'ko')).toBeNull();
  const form = read('src/BrowserHubAccess.tsx');
  expect(form).toContain("browserKeychainRefusal(reason, lang === 'ko' ? 'ko' : 'en') ?? t.unavailable");
  expect(form).not.toContain("setError(reason === 'invalid' ? t.badLogin : t.unavailable)");
  // The AI account buttons showed nothing at all for a view that stopped after authentication.
  const buttons = read('src/AgentVaultButtons.tsx');
  expect(buttons).toContain("browserKeychainRefusal(error, 'ko') ?? NOTICE[String(error)]");
  expect(buttons).toMatch(/focusLost: '[^']+'/);
  expect(buttons).toMatch(/expired: '[^']+'/);
});

test('a Workroom card refused before the Mac window opened says why and keeps its request, instead of an unknown result', () => {
  // 'busy' and the window checks return before the native window is asked for anything (src-tauri/src/browser_keychain.rs).
  const rust = read('src-tauri/src/browser_keychain.rs');
  expect(rust).toContain('if BUSY.swap(true, Ordering::AcqRel) { super::note("busy"); return Err("busy"); }');
  expect(rust).toContain('if BUSY.swap(true,Ordering::AcqRel){return Err("busy");}');
  const save = read('src/WorkroomVaultCard.tsx'), approve = read('src/WorkroomVaultLoginCard.tsx');
  for (const [card, operation] of [[save, 'release'], [approve, 'login-release']] as const) {
    expect(card).toContain("browserKeychainRefusal(error, 'ko')");
    expect(card).toContain(`operation:'${operation}'`);
  }
  // Only a named refusal gives the request back: any other native error is still an unknown result, never reopened.
  expect(save).toContain("result='unknown'");
  expect(approve).toContain(":'unknown'");
});

test('the native side lists names only, asks after authentication, and logs steps without a site or a value', () => {
  const rust = read('src-tauri/src/browser_keychain.rs');
  expect(rust).toContain('if !matches!(operation,"save"|"view"|"browse"|"remove"|"purge"|"verify"){return false;}');
  expect(rust).toContain('if operation=="browse"&&(!slot.is_empty()||verify_mail){return false;}');
  expect(rust).toContain('if operation=="browse"{return address.is_empty().then(String::new);}');
  // The window and focus check still comes first, and a refusal there is noted by its reason word only.
  expect(rust.indexOf('if let Err(reason)=window_gate(trusted, focused){note(reason);return Err(reason);}')).toBeGreaterThan(0);
  expect(rust.indexOf('window_gate(trusted, focused)')).toBeLessThan(rust.indexOf('operation_origin(&operation,&address)'));
  // Still one command: no second, unauthenticated way to read the list from the page.
  expect(rust.match(/#\[tauri::command\]/g)?.length).toBe(1);

  const native = read('src-tauri/native/browser-keychain/BrowserKeychain.m');
  const list = native.slice(native.indexOf('static NSArray<NSString *> *SavedSites('), native.indexOf('static NSString *ChooseSavedSite('));
  expect(list).toContain('kSecReturnAttributes');
  expect(list).not.toContain('kSecReturnData');
  expect(list).toContain('hasPrefix:@"https://"');
  // The list is built only inside the authenticated part of the operation, and shown in a native window.
  const operation = native.slice(native.indexOf('void AgentsToZBrowserKeychain(const char *site'), native.indexOf('typedef void (*VaultDataCallback)'));
  // Two authenticated uses (2026-12-12): 「browse」 shows names in a native window; 「list」/「unlink」 of the per-profile keychain
  // (AgentsToZBrowserKeychainProfiles) reads them after its own device-owner authentication. No other caller.
  expect(native.match(/SavedSites\(/g)?.length).toBe(4);
  expect(operation.indexOf('evaluatePolicy:LAPolicyDeviceOwnerAuthentication')).toBeLessThan(operation.indexOf('SavedSites(keychain, SavedSiteLimit, NULL)'));
  expect(operation.indexOf('SavedSites(keychain, SavedSiteLimit, NULL)')).toBeLessThan(operation.indexOf('ChooseSavedSite(sites, &chosen)'));
  // The two helpers read the list; the exported operation calls them only after device-owner authentication.
  const helpers = native.slice(native.indexOf('static NSDictionary *ListLoginProfiles('), native.indexOf('void AgentsToZBrowserKeychainProfiles('));
  expect(helpers.match(/SavedSites\(/g)?.length).toBe(2);
  const profiles = native.slice(native.indexOf('void AgentsToZBrowserKeychainProfiles('));
  expect(profiles.indexOf('evaluatePolicy:LAPolicyDeviceOwnerAuthentication')).toBeGreaterThan(0);
  expect(profiles.indexOf('evaluatePolicy:LAPolicyDeviceOwnerAuthentication')).toBeLessThan(profiles.indexOf('ListLoginProfiles(keychain)'));
  expect(native.match(/ListLoginProfiles\(|UnlinkLoginProfile\(/g)?.length).toBe(4);
  // What reaches the page from 「list」 is an address and a profile list; 「unlink」 never deletes a login.
  expect(helpers).toContain('@{@"origin": site, @"profiles": profiles ?: (id)[NSNull null]}');
  expect(helpers + profiles).not.toMatch(/@"username"|@"password"|SecItemDelete|RemoveLogin\(/);
  for (const match of profiles.matchAll(/FinishProfiles\([^,]+, (@"[^"]*"|[a-zA-Z]+), /g)) expect(match[1]).toMatch(/^@"[a-z-]+"$/);
  expect(operation).toContain('if (browse && (slot.length || origin.length)) { finish(@"shape", Invalid); return; }');
  // Step notes: the operation word is checked against a fixed set and the step is always a literal in the source.
  expect(native).toContain('NSLog(@"AgentsToZ vault: %@ %@ %d", [known containsObject:operation] ? operation : @"other", stage, code);');
  const notes = [...native.matchAll(/VaultNote\(([^,]+), ([^,]+), /g)].filter(match => match[1] !== 'NSString *operation');
  expect(notes.length).toBeGreaterThan(5);
  for (const match of notes) {
    if (match[1] === '@"gate"') continue; // the reason word from Rust, checked character by character just above
    expect(match[2]).toMatch(/^(@"[a-z-]+"|stage)$/);
  }
  for (const match of native.matchAll(/finish\((@"[^"]*"|[a-zA-Z]+), /g)) expect(match[1]).toMatch(/^@"[a-z-]+"$/);
  expect(native).toContain("if (!((reason[i] >= 'a' && reason[i] <= 'z') || reason[i] == '-')) return;");
  // No log line carries a site, an account or a stored value.
  for (const line of native.split('\n').filter(text => text.includes('NSLog('))) expect(line).not.toMatch(/origin|account|slot|login|username|password|site\b/);
});

test('반납 점검 counts site logins from attributes only and answers a number — never the list, a secret or a sheet', () => {
  const native = read('src-tauri/native/browser-keychain/BrowserKeychain.m');
  const count = native.slice(native.indexOf('int AgentsToZBrowserKeychainSiteCount(void)'), native.indexOf('static const NSUInteger SavedSiteLimit'));
  expect(count).toContain('kSecReturnAttributes');
  expect(count).not.toContain('kSecReturnData');
  expect(count).not.toContain('evaluatePolicy');
  expect(count).not.toContain('SavedSites(');
  expect(count).not.toContain('NSLog(');
  // The Tauri command lives outside browser_keychain.rs (still one command there) and answers counts only.
  const rust = read('src-tauri/src/device_return_check.rs');
  expect(rust).toContain('fn AgentsToZBrowserKeychainSiteCount() -> c_int;');
  expect(rust).toContain('if window.label() != "main" { return Err("invalid"); }');
  expect(rust.match(/#\[tauri::command\]/g)?.length).toBe(1);
});
