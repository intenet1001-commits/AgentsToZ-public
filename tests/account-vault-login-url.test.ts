import {expect,test} from 'bun:test';
import {AccountLoginUrlCapture} from '../src/accountVaultLoginUrl';
const bytes=(s:string)=>new TextEncoder().encode(s);

test('the official login URL is delivered only once after the complete split output',()=>{
 const urls:string[]=[];const capture=new AccountLoginUrlCapture('codex',url=>urls.push(url));
 capture.push(bytes('Open https://auth.openai.com/authorize?state='));
 expect(urls).toEqual([]);
 capture.push(bytes('fixture-state&code_challenge=fixture\n'));
 expect(urls).toEqual(['https://auth.openai.com/authorize?state=fixture-state&code_challenge=fixture']);
 capture.push(bytes('https://auth.openai.com/second\n'));expect(urls).toHaveLength(1);
});
test('an untrusted host and an oversized stream cannot produce a login URL',()=>{
 const urls:string[]=[];const capture=new AccountLoginUrlCapture('claude',url=>urls.push(url));
 capture.push(bytes('https://claude.ai.attacker.test/login\n'));
 capture.push(bytes('x'.repeat(65537)));
 capture.push(bytes(' https://claude.ai/login\n'));capture.finish();expect(urls).toEqual([]);
});
test('a complete URL at EOF is accepted, but deceptive user-info and non-HTTPS are refused',()=>{
 const urls:string[]=[];const capture=new AccountLoginUrlCapture('codex',url=>urls.push(url));
 capture.push(bytes('http://auth.openai.com/\nhttps://auth.openai.com@evil.test/\nhttps://auth.openai.com/login'));capture.finish();
 expect(urls).toEqual(['https://auth.openai.com/login']);
});
test('completed output is discarded while a split URL remains available',()=>{
 const urls:string[]=[];const capture=new AccountLoginUrlCapture('codex',url=>urls.push(url));
 for(let i=0;i<100;i++)capture.push(bytes('waiting for the login prompt\n'));
 capture.push(bytes('https://auth.openai.com/author'));
 capture.push(bytes('ize?state=fixture\n'));
 expect(urls).toEqual(['https://auth.openai.com/authorize?state=fixture']);
});
test('Claude CLI authorization may start on claude.com but a lookalike host is refused',()=>{
 const urls:string[]=[];const capture=new AccountLoginUrlCapture('claude',url=>urls.push(url));
 capture.push(bytes('https://claude.com.attacker.test/authorize\nhttps://claude.com/oauth/authorize?state=fixture\n'));
 expect(urls).toEqual(['https://claude.com/oauth/authorize?state=fixture']);
});
