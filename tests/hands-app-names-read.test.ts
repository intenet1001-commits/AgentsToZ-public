import {afterEach,expect,test} from 'bun:test';
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {findInstalledHandsAppByName,listInstalledHandsApps,readInstalledHandsAppNames,resetHandsAppNames} from '../src/macSetupEffects';

/**
 * The names installed apps give themselves are read in one osascript with a budget. On this Mac (macOS 26.7) Spotlight's
 * metadata for every app under /System never answers (mdls hangs too), so the whole read ran out and every name that is not
 * a file name (옵시디언, 엑셀, 시스템 설정, any misheard name) came back 「missing」: the call said it could not find Obsidian.
 */
const dirs:string[]=[];
afterEach(()=>{resetHandsAppNames();for(const d of dirs.splice(0))rmSync(d,{recursive:true,force:true});});
function apps(...names:string[]){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'call-hands-')));dirs.push(dir);
  for(const name of names)mkdirSync(join(dir,name+'.app'));
  return dir;
}

test('a Spotlight read that never answers no longer loses every Korean and usual app name',async()=>{
  const root=apps('Obsidian','Obsidian Web Clipper','Microsoft Excel'),asked:string[]=[];
  let now=0;
  // Spotlight hangs (as mdls does for /System apps on macOS 26): the read with it times out, the plain one answers.
  const run=async(_program:string,args:string[],timeout:number)=>{
    asked.push(args[4]+':'+timeout);
    if(args[4]==='spotlight')throw Error('ETIMEDOUT');
    return JSON.stringify(args.slice(5).map(()=>[]));
  };
  const read=(paths:readonly string[])=>readInstalledHandsAppNames(run,paths,()=>now);
  expect(await findInstalledHandsAppByName('옵시디언',[root],read)).toEqual({state:'found',path:join(root,'Obsidian.app')});
  expect(await findInstalledHandsAppByName('오브시디언',[root],read)).toMatchObject({state:'found',path:join(root,'Obsidian.app'),heard:true});
  expect(await findInstalledHandsAppByName('엑셀',[root],read)).toEqual({state:'found',path:join(root,'Microsoft Excel.app')});
  // Spotlight was asked once, then held; what was read is kept per app, so nothing is read again.
  expect(asked).toEqual(['spotlight:3000','plain:6000']);
  // A newly installed app is the only one read, still without Spotlight while it is held, and with it again later.
  mkdirSync(join(root,'Figma.app'));now+=60_000;
  expect(await findInstalledHandsAppByName('피그마',[root],read)).toEqual({state:'found',path:join(root,'Figma.app')});
  expect(asked.slice(2)).toEqual(['plain:6000']);
  mkdirSync(join(root,'Telegram.app'));now+=11*60_000;
  expect(await findInstalledHandsAppByName('텔레그램',[root],read)).toEqual({state:'found',path:join(root,'Telegram.app')});
  expect(asked.slice(3)).toEqual(['spotlight:3000','plain:6000']);
});
test('many apps are read a few dozen at a time, and a chunk that fails is read again next time',async()=>{
  const root=apps(...Array.from({length:70},(_,i)=>'App '+i),'Obsidian');let fail=true;const sizes:number[]=[];
  const run=async(_program:string,args:string[])=>{
    const chunk=args.slice(5);sizes.push(chunk.length);
    if(fail&&chunk.some(path=>path.endsWith('Obsidian.app')))throw Error('ETIMEDOUT');
    return JSON.stringify(chunk.map(()=>[]));
  };
  const read=(paths:readonly string[])=>readInstalledHandsAppNames(run,paths);
  expect(await findInstalledHandsAppByName('옵시디언',[root],read)).toEqual({state:'missing'});
  expect(Math.max(...sizes)).toBe(32);
  fail=false;sizes.length=0;
  expect(await findInstalledHandsAppByName('옵시디언',[root],read)).toEqual({state:'found',path:join(root,'Obsidian.app')});
  expect(sizes.reduce((a,b)=>a+b,0)).toBeLessThan(33);
});
test('only a failed plain read still leaves the name unread',async()=>{
  const root=apps('Obsidian');
  const read=(paths:readonly string[])=>readInstalledHandsAppNames(async()=>{throw Error('ETIMEDOUT');},paths);
  expect(await findInstalledHandsAppByName('옵시디언',[root],read)).toEqual({state:'missing'});
});
test('the installed list names each app once, with its own other names, and narrows to what was heard',async()=>{
  const root=apps('Obsidian','Obsidian Web Clipper','Calculator','Notion','Slack');
  const read=async(paths:readonly string[])=>paths.map(path=>path.endsWith('Calculator.app')?['Calculator','계산기','Calculator.app','bundle:com.apple.calculator']:[]);
  expect(await listInstalledHandsApps(undefined,[root],read)).toContainEqual({name:'Calculator',also:['계산기']});
  expect((await listInstalledHandsApps('오브시디언',[root],read)).map(a=>a.name)).toContain('Obsidian');
  expect((await listInstalledHandsApps('노션',[root],read)).map(a=>a.name)).toEqual(['Notion']);
  expect((await listInstalledHandsApps('계산기',[root],read)).map(a=>a.name)).toEqual(['Calculator']);
  expect(await listInstalledHandsApps('없는앱이름',[root],read)).toEqual([]);
});

test.if(process.platform==='darwin')('the real script reads a system app\'s own Korean name without Spotlight, in time',async()=>{
  const run=(program:string,args:string[],timeout:number)=>new Promise<string>((ok,no)=>execFile(program,args,{timeout},(error,out)=>error?no(error):ok(out)));
  const started=Date.now();
  const [calculator]=await readInstalledHandsAppNames(run,['/System/Applications/Calculator.app']) as string[][];
  expect(calculator).toContain('계산기');expect(calculator).toContain('bundle:com.apple.calculator');
  expect(Date.now()-started).toBeLessThan(6000);
},15_000);
