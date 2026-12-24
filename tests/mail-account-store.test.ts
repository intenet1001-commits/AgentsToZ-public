import {afterEach,describe,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MailAccountStore} from '../src/mailAccountStore';
import {mailAccountGuide} from '../src/mailAccountGuide';
import {handleMailAccounts} from '../src/accountVaultApi';

const roots:string[]=[];
const store=()=>{const root=mkdtempSync(join(tmpdir(),'atz-mail-registry-'));roots.push(root);return new MailAccountStore(root);};
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});

describe('mail account onboarding metadata',()=>{
 test('guides only the providers the native IMAP reader supports',()=>{
  for(const address of ['a@gmail.com','a@naver.com','a@daum.net','a@hanmail.net','a@icloud.com'])expect(mailAccountGuide(address)).not.toBeNull();
  expect(mailAccountGuide('a@outlook.com')).toBeNull();expect(mailAccountGuide('a@kakao.com')).toBeNull();
  expect(mailAccountGuide('a@naver.com')?.steps.join(' ')).toContain('IMAP');
 });
 test('opens the Google account chooser before the app password page without putting the mailbox in the URL',()=>{
  for(const address of ['a@gmail.com','b@gmail.com','b@googlemail.com']){
   const setup=new URL(mailAccountGuide(address)!.setupUrl);
   expect(setup.origin+setup.pathname).toBe('https://accounts.google.com/AccountChooser');
   expect([...setup.searchParams.entries()]).toEqual([['continue','https://myaccount.google.com/apppasswords']]);
  }
 });
 test('stores addresses and explicit bindings only, preserves multiple linked subscriptions, and unlinks on removal',async()=>{
  const s=store();expect(s.read().addresses).toEqual([]);
  await Promise.all([s.change('register',{address:'one@naver.com'}),s.change('register',{address:'two@gmail.com'})]);
  await s.change('bind',{agent:'codex',accountId:'host-default',address:'one@naver.com'});
  await s.change('bind',{agent:'claude',accountId:'host-default',address:'one@naver.com'});
  expect(s.lookup('codex','host-default')).toBe('one@naver.com');expect(s.lookup('claude','host-default')).toBe('one@naver.com');
  const raw=readFileSync(s.file,'utf8');expect(raw).not.toMatch(/"(?:password|secret|code)"/i);expect(statSync(s.file).mode&0o077).toBe(0);
  await s.change('remove',{address:'one@naver.com'});expect(s.read().addresses).toEqual(['two@gmail.com']);expect(s.read().bindings).toEqual([]);
 });
 test('rejects unsupported, unnormalized and unregistered addresses without changing the file',async()=>{
  const s=store();await s.change('register',{address:'one@naver.com'});const before=readFileSync(s.file,'utf8');
  await expect(s.change('register',{address:'ONE@naver.com'})).rejects.toThrow();
  await expect(s.change('register',{address:'one@outlook.com'})).rejects.toThrow();
  await expect(s.change('bind',{agent:'codex',accountId:'host-default',address:'other@naver.com'})).rejects.toThrow();
  expect(readFileSync(s.file,'utf8')).toBe(before);
 });
 test('management route requires the local capability and refuses secrets or unknown accounts',async()=>{
  const s=store(), options={store:s,accountExists:(agent:string,id:string)=>agent==='codex'&&id==='host-default'};
  const call=(body:object,authorized=true)=>handleMailAccounts(new Request('http://127.0.0.1/api/agent-runtime/mail-accounts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),authorized,options);
  expect((await call({operation:'registry-list'},false)).status).toBe(403);
  expect((await call({operation:'registry-register',address:'one@naver.com',password:'fixture-secret'})).status).toBe(400);
  expect((await call({operation:'registry-register',address:'one@naver.com'})).status).toBe(200);
  expect((await call({operation:'registry-bind',agent:'claude',accountId:'host-default',address:'one@naver.com'})).status).toBe(400);
  expect((await call({operation:'registry-bind',agent:'codex',accountId:'host-default',address:'one@naver.com'})).status).toBe(200);
  expect(s.lookup('codex','host-default')).toBe('one@naver.com');
 });
});
