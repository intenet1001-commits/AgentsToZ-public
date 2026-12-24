import assert from 'node:assert/strict';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('..',import.meta.url));
const vite=await createServer({configFile:false,root,server:{host:'127.0.0.1',port:0,fs:{allow:[root,realpathSync(`${root}/node_modules`)]}}});await vite.listen();
const address=vite.httpServer.address(),url=`http://127.0.0.1:${address.port}/tests/fixtures/mail-accounts.html`;
try{for(const engine of [chromium,webkit]){const browser=await engine.launch();try{
 const page=await browser.newPage({viewport:{width:390,height:850}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(url);
 const panel=page.getByTestId('mail-accounts-panel');await panel.getByText('등록된 메일 계정이 없습니다.').waitFor();
 assert.equal(await page.evaluate(()=>window.mailFixture.calls.filter(x=>x.args?.body?.operation==='registry-list').length),1,'Multiple account controls share their initial lookup');
 await panel.getByLabel('메일 주소').fill('fixture@naver.com');await panel.getByText(/IMAP\/SMTP/).waitFor();
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'The setup fits a narrow window');
 if(engine===chromium)await page.screenshot({path:'/tmp/atz-mail-onboarding-fixture.png',fullPage:true});
 assert.equal(await panel.locator('input[type=password]').count(),0);
 await panel.getByRole('button',{name:'보안 창에서 등록·연결 확인'}).evaluate(button=>{button.click();button.click();});await panel.getByRole('status').getByText(/메일 서버 연결을 확인했습니다/).waitFor();
 await panel.getByText(/서버 연결 확인됨/).waitFor();
 await page.getByLabel('Codex 인증 메일').selectOption('fixture@naver.com');await page.getByText(/실제 로그인 시 다시 승인합니다/).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.mailFixture.bindings),[{agent:'codex',accountId:'host-default',address:'fixture@naver.com'}]);
 await panel.getByRole('button',{name:'삭제'}).click();await page.waitForFunction(()=>window.mailFixture.addresses.length===0);
 assert.deepEqual(await page.evaluate(()=>window.mailFixture.bindings),[]);assert.deepEqual(await page.evaluate(()=>window.mailFixture.keychain),['save','remove']);
 await page.goto(url+'?unavailable');await panel.getByLabel('메일 주소').fill('fixture@naver.com');await panel.getByRole('button',{name:'보안 창에서 등록·연결 확인'}).click();await panel.getByRole('status').getByText(/저장했지만 메일 서버에 연결하지 못했습니다/).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.mailFixture.addresses),['fixture@naver.com']);assert.deepEqual(await page.evaluate(()=>window.mailFixture.keychain),['save']);
 await panel.getByRole('button',{name:'연결 다시 확인'}).click();await panel.getByRole('status').getByText('메일 서버 연결을 확인했습니다.').waitFor();
 assert.deepEqual(await page.evaluate(()=>window.mailFixture.keychain),['save','verify'],'rechecking uses the saved credential without asking to save it again');
 await page.goto(url+'?unknown');await panel.getByLabel('메일 주소').fill('fixture@naver.com');await panel.getByRole('button',{name:'보안 창에서 등록·연결 확인'}).click();await panel.getByRole('status').getByText(/등록을 마치지 못했습니다.*다시 누르면 이 메일함의 키를 새로 저장합니다/).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.mailFixture.addresses),[]);assert.deepEqual(await page.evaluate(()=>window.mailFixture.keychain),['save']);
 for(const [mode,message] of [['not-focused',/아젠투지 창을 한 번 클릭한 뒤 다시 눌러 주세요.*아무것도 저장·변경되지 않았습니다/],['invalid',/앱 비밀번호 칸이 비어 있어 저장하지 않았습니다/]]){
  await page.goto(url+'?'+mode);await panel.getByLabel('메일 주소').fill('fixture@naver.com');await panel.getByRole('button',{name:'보안 창에서 등록·연결 확인'}).click();
  await panel.getByRole('status').getByText(message).waitFor();assert.deepEqual(await page.evaluate(()=>window.mailFixture.addresses),[],mode+' registers nothing');
 }
 await page.goto(url+'?focus-lost');await panel.getByLabel('메일 주소').fill('fixture@naver.com');
 await panel.getByRole('button',{name:'보안 창에서 등록·연결 확인'}).click();await panel.getByText(/키는 아직 저장되지 않았습니다/).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.mailFixture.addresses),[]);
 await page.goto(url+'?guided');await panel.getByText('등록된 메일 계정이 없습니다.').waitFor();
 await panel.getByLabel('등록할 이메일 주소').fill('first@naver.com\nsecond@gmail.com\nfirst@naver.com');
 await panel.getByRole('button',{name:'하나씩 등록 시작'}).click();await panel.getByText(/first@naver.com · 등록할 메일함 2개 남음/).waitFor();
 for(const [index,mail] of ['first@naver.com','second@gmail.com'].entries()){
  await panel.getByRole('button',{name:'앱 비밀번호가 준비됐어요'}).click();
  await panel.getByRole('button',{name:'보안 창에서 등록·연결 확인'}).click();
  await page.waitForFunction(expected=>window.mailFixture.addresses.includes(expected),mail);
  assert.equal((await page.evaluate(()=>window.mailFixture.keychain)).length,index+1);
 }
 await panel.getByLabel('등록할 이메일 주소').waitFor();
 await page.goto(url+'?en');await page.getByText('No mail accounts registered.').waitFor();await page.getByLabel('Email address').fill('fixture@gmail.com');await page.getByText('Set up Gmail').waitFor();await page.getByText('Open official guide').waitFor();
 assert.deepEqual(errors,[]);
}finally{await browser.close();}}}finally{await vite.close();}
