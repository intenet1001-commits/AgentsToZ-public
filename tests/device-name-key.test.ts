import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {deviceNameKey,deviceNameKeyCounts,deviceNameTwins,sameDeviceName} from '../src/deviceNameKey';
import {READING_STALE_MS,agoText,checkedLine,readingStale,staleSuffix} from '../src/readingFreshness';
import {communityDeviceLastSignal} from '../src/communityDeviceLiveness';
import {communityDeviceNameKey} from '../src/workroomDeviceLabel';
import {matchMention} from '../src/agentstozRoomRouter';

const source=(file:string)=>readFileSync(join(import.meta.dir,'..','src',file),'utf8');

describe('one comparison key for device names',()=>{
  test('spaces of every kind are ignored: the owner\'s two rows are one name',()=>{
    expect(deviceNameKey('아젠투지 2호')).toBe('아젠투지2호');
    expect(deviceNameKey('아젠투지2호')).toBe('아젠투지2호');
    expect(sameDeviceName('아젠투지 2호','아젠투지2호')).toBe(true);
    // Leading, trailing, doubled, tab, newline, no-break space, ideographic space, zero-width space and BOM.
    for(const name of ['  아젠투지 2호  ','아젠투지  2호','아젠투지\t2호','아젠투지\n2호','아젠투지 2호','아젠투지　2호','아젠투지​2호','﻿아젠투지2호','아젠‍투지 2 호'])
      expect(deviceNameKey(name)).toBe('아젠투지2호');
  });
  test('full-width and compatibility forms fold (NFKC)',()=>{
    expect(deviceNameKey('아젠투지２호')).toBe('아젠투지2호');
    expect(deviceNameKey('ＭａｃＢｏｏｋ　Ｐｒｏ')).toBe('macbookpro');
    expect(deviceNameKey('회사 ㎇ Mac')).toBe('회사gbmac');
    // A decomposed Hangul name (as a macOS file name gives it) is the same name as the composed one.
    expect(deviceNameKey('아젠투지'.normalize('NFD')+' 2호')).toBe('아젠투지2호');
    expect(deviceNameKey('Café'.normalize('NFD'))).toBe(deviceNameKey('Café'.normalize('NFC')));
  });
  test('letter case is ignored, the same way on every device',()=>{
    expect(deviceNameKey('AgentsToZ 2호')).toBe('agentstoz2호');
    expect(sameDeviceName('회사 MacBook Pro','회사 macbook pro')).toBe(true);
    expect(sameDeviceName('MAC mini','Mac Mini')).toBe(true);
    // Region-independent lower case: no toLocaleLowerCase (a Turkish-region phone would key 「I」 differently).
    expect(source('deviceNameKey.ts').replace(/\/\*[\s\S]*?\*\//g,'').replace(/\/\/.*$/gm,'')).not.toMatch(/toLocaleLowerCase/);
  });
  test('Korean and Latin mixes',()=>{
    expect(deviceNameKey('아젠투지 3호-회사')).toBe('아젠투지3호-회사');
    expect(deviceNameKey('집 iMac (거실)')).toBe('집imac(거실)');
    expect(sameDeviceName('AgentsToZ 1호','agentstoz1호')).toBe(true);
    // Punctuation is part of the name: 「3호-회사」 and 「3호 회사」 stay two names (only whitespace and case are ignored).
    expect(sameDeviceName('아젠투지3호-회사','아젠투지3호 회사')).toBe(false);
    expect(sameDeviceName('아젠투지2호','아젠투지20호')).toBe(false);
  });
  test('empty and unreadable names have an empty key and never match each other',()=>{
    for(const value of ['','   ','​　',null,undefined,42,{}])expect(deviceNameKey(value)).toBe('');
    expect(sameDeviceName('','')).toBe(false);
    expect(sameDeviceName('  ',null)).toBe(false);
    expect(sameDeviceName('2호','')).toBe(false);
  });
  test('the key is stable: keying a key changes nothing',()=>{
    for(const name of ['아젠투지 2호','ＭＡＣ　ｍｉｎｉ','İstanbul Mac','Straße 1호','ǅ Pro','ﬁle Server'])
      expect(deviceNameKey(deviceNameKey(name))).toBe(deviceNameKey(name));
  });
  test('counts and twins are by key, and keep the names as written',()=>{
    const names=['아젠투지 1호','아젠투지2호','아젠투지 2호','아젠투지3호-회사','','아젠투지 2호'];
    const counts=deviceNameKeyCounts(names);
    expect(counts.get('아젠투지2호')).toBe(3);
    expect(counts.get('아젠투지1호')).toBe(1);
    expect(counts.has('')).toBe(false);
    expect(deviceNameTwins('아젠투지 2 호',names)).toEqual(['아젠투지2호','아젠투지 2호']);
    expect(deviceNameTwins('새 Mac',names)).toEqual([]);
    expect(deviceNameTwins('',names)).toEqual([]);
  });
  test('a community member\'s name is keyed without its endpoint suffix',()=>{
    expect(communityDeviceNameKey('아젠투지 2호 / 아젠투지(OPS)')).toBe('아젠투지2호');
    expect(communityDeviceNameKey('아젠투지2호 / blog')).toBe('아젠투지2호');
    expect(communityDeviceNameKey('아젠투지2호')).toBe('아젠투지2호');
  });
  test('the screens that compare device names all use this one function',()=>{
    // A second, slightly different normalizer is how 「아젠투지2호」 and 「아젠투지 2호」 became two rows on one screen and one on another.
    for(const file of ['agentstozRoomRouter.ts','workroomCommunityMention.ts','workroomDeviceLabel.ts','RemoteFleetCard.tsx','remoteCommunityTwins.ts',
      'agentstozRooms.ts','communityDeviceTwins.ts','portalDeviceInventory.ts','deviceName.ts'])
      expect(source(file)).toMatch(/deviceNameKey|communityDeviceNameKey|deviceNameTwins|sameDeviceName/);
    // And none of them keeps a normalizer of its own beside it.
    for(const file of ['agentstozRoomRouter.ts','agentstozRooms.ts','communityDeviceTwins.ts','portalDeviceInventory.ts','remoteCommunityTwins.ts','RemoteFleetCard.tsx'])
      expect(source(file)).not.toMatch(/normalize\('NFK?C'\)[^;\n]*toLo(cale)?LowerCase/);
    // `@아젠투지２호` (full-width digit typed on a Korean keyboard) names the same device as 「아젠투지 2호」.
    const devices=[{name:'아젠투지 2호',short:'2호',seat:undefined},{name:'아젠투지3호-회사',short:'3호-회사',seat:undefined}];
    expect(matchMention('아젠투지２호',devices).map(d=>d.name)).toEqual(['아젠투지 2호']);
    expect(matchMention('ＡＧＥＮＴＳＴＯＺ',devices)).toEqual([]);
  });
});

describe('a reading of another device says its age',()=>{
  const now=Date.parse('2026-12-12T15:00:00.000Z');
  const clock=(at:number)=>new Date(at).toISOString().slice(11,16);
  test('the bound is the phone\'s own five-minute 「조용합니다」 line',()=>{
    expect(READING_STALE_MS).toBe(5*60_000);
    expect(source('remote-control-portal-main.tsx')).toContain('silentMs >= 5 * 60_000');
    expect(readingStale(now-READING_STALE_MS,now)).toBe(false);
    expect(readingStale(now-READING_STALE_MS-1,now)).toBe(true);
    for(const unknown of [null,undefined,Number.NaN])expect(readingStale(unknown,now)).toBe(false);
  });
  test('ages are relative: 방금, minutes, hours, days — never negative',()=>{
    expect(agoText(now-20_000,now)).toBe('방금');
    expect(agoText(now-7*60_000,now)).toBe('7분 전');
    expect(agoText(now-(2*3_600_000+34*60_000),now)).toBe('2시간 전');
    expect(agoText(now-47*3_600_000,now)).toBe('47시간 전');
    expect(agoText(now-3*86_400_000,now)).toBe('3일 전');
    expect(agoText(now+90_000,now)).toBe('방금');
  });
  test('a fresh reading keeps its clock time; an old one leads with its age (the owner\'s 「12:26 확인」 hours later)',()=>{
    expect(checkedLine(now-60_000,now,clock)).toEqual({text:'14:59 확인',stale:false});
    const read=Date.parse('2026-12-12T12:26:00.000Z');
    expect(checkedLine(read,now,clock)).toEqual({text:'2시간 전 확인 · 12:26',stale:true});
    expect(checkedLine(now-42*60_000,now,()=>'')).toEqual({text:'42분 전 확인',stale:true});
  });
  test('a value from an old reading carries its age; a fresh one carries nothing',()=>{
    expect(staleSuffix(now-30_000,now)).toBe('');
    expect(staleSuffix(now-42*60_000,now)).toBe(' (42분 전)');
    expect(staleSuffix(null,now)).toBe('');
  });
  test('「마지막 신호 N분 전」 from the heartbeat the list already carries; nothing known says nothing',()=>{
    const ago=(ms:number)=>new Date(now-ms).toISOString();
    expect(communityDeviceLastSignal(ago(20_000),now)).toBe('마지막 신호 방금');
    expect(communityDeviceLastSignal(ago(7*60_000),now)).toBe('마지막 신호 7분 전');
    expect(communityDeviceLastSignal(ago(5*3_600_000),now)).toBe('마지막 신호 5시간 전');
    for(const unknown of [null,undefined,'어제'])expect(communityDeviceLastSignal(unknown,now)).toBeNull();
  });
  test('the freshness module reads nothing: no fetch, no timer, no storage',()=>{
    const code=source('readingFreshness.ts').replace(/\/\*[\s\S]*?\*\//g,'').replace(/\/\/.*$/gm,'');
    expect(code).not.toMatch(/fetch|setInterval|setTimeout|localStorage|import /);
  });
});
