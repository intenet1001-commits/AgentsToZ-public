import {afterAll,expect,test} from 'bun:test';
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {soundMatchedApp} from '../src/handsAppSound';
import {parseHandsCall} from '../src/liveHandsCommand';
import {findInstalledHandsAppByName} from '../src/macSetupEffects';
import fixture from './fixtures/hands-app-names.json';

// said: what a person calls apps that are installed. others: apps this code never listed. absent: words and apps that are not there.
// The names were written before the matching rules, so this measures them. Widen the lists; never drop a row to pass.
const root=realpathSync(mkdtempSync(join(tmpdir(),'atz-app-sound-'))),system=join(root,'System'),own=join(root,'Applications');
afterAll(()=>rmSync(root,{recursive:true,force:true}));
for(const app of fixture.apps)mkdirSync(join(app.system?system:own,app.name+'.app'),{recursive:true});
const labels=new Map(fixture.apps.map(app=>[app.name.normalize('NFC'),app.names as string[]]));
const find=async(name:string)=>{
  const found=await findInstalledHandsAppByName(name,[own,system],async paths=>paths.map(path=>labels.get(basename(path,'.app').normalize('NFC'))??[]),system+'/');
  return found.state==='found'?basename(found.path,'.app').normalize('NFC'):{near:(found.near??[]).map(x=>x.normalize('NFC'))};
};

test('installed apps are found by the Korean names people use',async()=>{
  const wrong:string[]=[],asked:string[]=[];let right=0;
  for(const [said,want] of fixture.said as [string,string][]){
    const got=await find(said);
    if(got===want)right++;
    else if(typeof got==='string')wrong.push(`${said} -> ${got}`);
    else asked.push(said);
  }
  expect(wrong).toEqual([]);
  // Two apps start with 카라비너, and 콘솔 or 설정 alone are places inside an app before they are an app.
  expect(right).toBeGreaterThanOrEqual(fixture.said.length-7);
  expect(asked.length).toBeLessThanOrEqual(7);
});

test('the Codex app is found although its file is named ChatGPT, and a real Codex.app wins',async()=>{
  expect(await find('코덱스')).toBe('ChatGPT');
  expect(await find('Codex')).toBe('ChatGPT');
  expect(parseHandsCall('코덱스 실행해줘')).toEqual({kind:'open-app',app:{installedName:'코덱스'}});
  const own=realpathSync(mkdtempSync(join(tmpdir(),'atz-codex-')));
  try{
    for(const app of ['Codex','ChatGPT'])mkdirSync(join(own,app+'.app'));
    const found=await findInstalledHandsAppByName('Codex',[own],async paths=>paths.map(path=>path.includes('ChatGPT')?['bundle:com.openai.codex']:[]));
    expect(found).toEqual({state:'found',path:join(own,'Codex.app')});
  }finally{rmSync(own,{recursive:true,force:true});}
});

test('apps nobody listed are found by sound alone',()=>{
  const apps=[...fixture.apps.map(app=>({names:[app.name,...app.names.filter(x=>!x.startsWith('bundle:'))],system:app.system})),
    ...(fixture.others as [string,string][]).map(([,name])=>({names:[name],system:false}))];
  const wrong:string[]=[];let right=0;
  for(const [said,want] of fixture.others as [string,string][]){
    const {found}=soundMatchedApp(said,apps);
    if(found!==undefined&&apps[found]!.names[0]===want)right++;
    else if(found!==undefined)wrong.push(`${said} -> ${apps[found]!.names[0]}`);
  }
  expect(wrong).toEqual([]);
  expect(right).toBeGreaterThanOrEqual(50);
});

test('a word that names no installed app opens nothing, and a listed app that is missing never opens a similar one',async()=>{
  const opened:string[]=[];let asked=0;
  for(const word of fixture.absent){const got=await find(word);if(typeof got==='string')opened.push(`${word} -> ${got}`);else if(got.near.length)asked++;}
  expect(opened).toEqual([]);
  expect(asked).toBeLessThan(fixture.absent.length/5);
  const only=realpathSync(mkdtempSync(join(tmpdir(),'atz-aside-')));
  try{
    mkdirSync(join(only,'Aside.app'));
    expect(await findInstalledHandsAppByName('엣지',[only],async paths=>paths.map(()=>[]))).toEqual({state:'missing'});
  }finally{rmSync(only,{recursive:true,force:true});}
});

test('our own apps are not taken for a call to 아젠투지, and a name may start with 안 or 왜',()=>{
  expect(parseHandsCall('아젠투지 컨트롤 열어')).toEqual({kind:'open-app',app:{installedName:'아젠투지 컨트롤'}});
  expect(parseHandsCall('아젠투지, 스크린 열어')).toEqual({kind:'open-app',app:{installedName:'스크린'}});
  expect(parseHandsCall('아젠투지 코덱스 열어')).toEqual({kind:'open-app',app:{installedName:'코덱스'}});
  expect(parseHandsCall('안키 열어')).toEqual({kind:'open-app',app:{installedName:'안키'}});
  for(const talk of ['왜 안 열어','안 열어','새 창 열어'])expect(parseHandsCall(talk)).toBeNull();
});

// Real Mac 2026-12-21 (v4894): 「프리뷰 열어줘」 and 「체스 게임 열어 줘」 answered 「찾지 못했습니다」 while the call's AI opened the app.
test('a macOS app called by the sound of its own file name, with no rival, opens; a declared alias still only asks',async()=>{
  expect(await find('프리뷰')).toBe('Preview');
  expect(await find('캘린더')).toBe('Calendar');
  // Photos declares 「gallery」; 갤러리 is a plain word, not Photos' name.
  expect(typeof await find('갤러리')).not.toBe('string');
  // Two apps sound alike: ask.
  expect(await find('클락')).toEqual({near:expect.arrayContaining(['Clock'])});
});

test('what kind of app it is, said after the name, is not part of the name',async()=>{
  expect(parseHandsCall('체스 게임 열어 줘')).toEqual({kind:'open-app',app:{installedName:'체스 게임'}});
  expect(await find('체스 게임')).toBe('Chess');
  expect(await find('Chess game')).toBe('Chess');
  expect(await find('계산기 앱')).toBe('Calculator');
  // Only a name that finds one app on its own: a word that names nothing stays missing.
  expect(typeof await find('카드 게임')).not.toBe('string');
});
