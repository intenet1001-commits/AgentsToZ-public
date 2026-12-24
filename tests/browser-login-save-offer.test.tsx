import {expect, test} from 'bun:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {BrowserLoginSaveOffer, LOGIN_SAVE_OFFER_COPY, loginSaveNotice, loginSaveOffer, loginSaveRequest, muteLoginOrigin, parseLoginSubmit, readMutedLoginOrigins} from '../src/browserLoginSaveOffer';
import type {NativeTab} from '../src/OwnedWorkroomBrowser';

const root = join(import.meta.dir, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const HUB = 'hub-profile-0123456789abcdef0123456789abcdef';
const tab = (extra: Partial<NativeTab> = {}): NativeTab => ({tab: 'main', url: 'https://www.naver.com/', human: true, profileKey: HUB, loginSubmit: {origin: 'https://nid.naver.com', seq: 2}, ...extra});
const memory = () => { const data = new Map<string, string>(); return {getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, data}; };

test('only a bare https origin and a positive counter come from the native mark', () => {
  expect(parseLoginSubmit({origin: 'https://nid.naver.com', seq: 1})).toEqual({origin: 'https://nid.naver.com', seq: 1});
  for (const bad of [null, 'x', {origin: 'http://nid.naver.com', seq: 1}, {origin: 'https://nid.naver.com/login', seq: 1}, {origin: 'https://a:b@nid.naver.com', seq: 1},
    {origin: 'https://nid.naver.com', seq: 0}, {origin: 'https://nid.naver.com', seq: 1.5}, {origin: 'https://nid.naver.com', seq: '1'}, {origin: `https://${'a'.repeat(300)}.com`, seq: 1}])
    expect(parseLoginSubmit(bad)).toBeNull();
});

test('the offer shows once per mark, in a person-held tab of a personal profile, and not for a muted site', () => {
  const none = {answered: new Map<string, number>(), muted: new Set<string>()};
  expect(loginSaveOffer({tab: tab(), profileKey: HUB, ...none})).toEqual({origin: 'https://nid.naver.com', seq: 2, tab: 'main', profileKey: HUB});
  expect(loginSaveOffer({tab: tab(), profileKey: 'agentstoz-browser-hub', ...none})).toBeNull(); // the tab is another profile's
  expect(loginSaveOffer({tab: tab({profileKey: undefined}), profileKey: 'chrome-linked-1', ...none})?.profileKey).toBe('chrome-linked-1');
  expect(loginSaveOffer({tab: tab({human: false}), profileKey: HUB, ...none})).toBeNull(); // the AI holds the tab
  expect(loginSaveOffer({tab: tab({closed: true}), profileKey: HUB, ...none})).toBeNull();
  expect(loginSaveOffer({tab: tab({profileKey: 'owned:workroom-1'}), profileKey: 'owned:workroom-1', ...none})).toBeNull(); // a Workroom's own browser
  expect(loginSaveOffer({tab: tab({loginSubmit: null}), profileKey: HUB, ...none})).toBeNull();
  expect(loginSaveOffer({tab: tab(), profileKey: HUB, answered: new Map([['main', 2]]), muted: new Set()})).toBeNull();
  expect(loginSaveOffer({tab: tab(), profileKey: HUB, answered: new Map([['main', 1]]), muted: new Set()})?.seq).toBe(2); // a later sign-in asks again
  expect(loginSaveOffer({tab: tab(), profileKey: HUB, answered: new Map(), muted: new Set(['https://nid.naver.com'])})).toBeNull();
  expect(loginSaveOffer({tab: undefined, profileKey: HUB, ...none})).toBeNull();
});

test('saving asks the native save window for this site and this profile only — no username or password in the request', () => {
  const request = loginSaveRequest({origin: 'https://nid.naver.com', seq: 2, tab: 'main', profileKey: HUB});
  expect(request).toEqual({operation: 'save', address: 'https://nid.naver.com', profileScope: [HUB]});
  expect(Object.keys(request).sort()).toEqual(['address', 'operation', 'profileScope']);
  expect(loginSaveNotice('saved', 'ko')).toBe(LOGIN_SAVE_OFFER_COPY.ko.saved);
  expect(loginSaveNotice('saved-apple-google', 'ko')).toBe(LOGIN_SAVE_OFFER_COPY.ko.savedImports);
  expect(loginSaveNotice('cancelled', 'en')).toBe(LOGIN_SAVE_OFFER_COPY.en.cancelled);
  expect(loginSaveNotice('unavailable', 'en')).toBe(LOGIN_SAVE_OFFER_COPY.en.failed);
});

test('「이 사이트는 묻지 않기」 keeps origins only, bounded, and survives a broken store', () => {
  const store = memory();
  muteLoginOrigin('https://nid.naver.com', store);
  muteLoginOrigin('not a site', store);
  expect([...readMutedLoginOrigins(store)]).toEqual(['https://nid.naver.com']);
  for (let i = 0; i < 230; i++) muteLoginOrigin(`https://s${i}.example.com`, store);
  const kept = readMutedLoginOrigins(store);
  expect(kept.size).toBe(200);
  expect(kept.has('https://s229.example.com')).toBe(true);
  store.setItem('agentstoz:browser-login-offer:muted:v1', '{broken');
  expect(readMutedLoginOrigins(store).size).toBe(0);
});

test('the bar says the login already stays, and renders nothing outside the Mac app or without a mark', () => {
  const html = renderToStaticMarkup(<BrowserLoginSaveOffer tabs={[tab()]} active="main" profileKey={HUB} profileName="천성" lang="ko" native/>);
  expect(html).toContain('data-testid="browser-login-save-offer-save"');
  expect(html).toContain('저장하지 않아도 「천성」 프로필에 유지됩니다');
  expect(html).toContain('Mac 보안 창');
  expect(renderToStaticMarkup(<BrowserLoginSaveOffer tabs={[tab()]} active="main" profileKey={HUB} profileName="천성" lang="ko" native={false}/>)).toBe('');
  expect(renderToStaticMarkup(<BrowserLoginSaveOffer tabs={[tab({loginSubmit: undefined})]} active="main" profileKey={HUB} profileName="천성" lang="ko" native/>)).toBe('');
});

test('the hub panel shows the bar for its visible tab, and the native status carries only origin and counter', () => {
  const panel = read('src/BrowserHubPanel.tsx');
  expect(panel).toContain('<BrowserLoginSaveOffer tabs={ownedPage?.tabs} active={ownedPage?.active} profileKey={profileKey}');
  const native = read('native/workroom-browser/src/lib.rs');
  expect(native).toContain('"loginSubmit":');
  expect(native).toContain('login_offer::submitted_sign_in(');
  const offer = read('native/workroom-browser/src/login_offer.rs');
  expect(offer).not.toMatch(/post_data|PostData|get_elements/);
});
