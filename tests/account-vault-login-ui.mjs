import assert from 'node:assert/strict';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright';
const vite=await createServer({configFile:false,server:{host:'127.0.0.1',port:0}});await vite.listen();
const address=vite.httpServer.address(),url=`http://127.0.0.1:${address.port}/tests/fixtures/vault-login-card.html`;
try{for(const engine of [chromium,webkit]){const browser=await engine.launch();try{
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(url);
 const card=page.getByTestId('workroom-vault-login-card');await card.waitFor();
 assert.match(await card.innerText(),/auth\.openai\.com/);assert.match(await card.innerText(),/fixture@naver\.com/);assert.equal(await card.locator('input').count(),0);
 await card.getByRole('button',{name:'검토하고 허락'}).click();await card.getByRole('status').getByText(/승인했습니다/).waitFor();
 assert.equal(await page.evaluate(()=>window.vaultLoginFixture.approvalCalls),1);assert.equal(await page.evaluate(()=>window.vaultLoginFixture.login.state),'approved');
 await page.waitForFunction(()=>window.vaultLoginFixture.opened===1,{timeout:10000});assert.equal(await page.locator('body').innerText().then(t=>t.includes('state=fixture')),false);
 await page.evaluate(()=>{const f=window.vaultLoginFixture;f.use={...f.login,requestId:'c'.repeat(64),loginRequestId:f.login.requestId,operation:'credential-fill',state:'pending'};});
 await page.waitForFunction(()=>window.vaultLoginFixture.use?.state==='filled',{timeout:10000});assert.equal(await page.evaluate(()=>window.vaultLoginFixture.fillCalls),1);
 await page.evaluate(()=>{const f=window.vaultLoginFixture;f.use={...f.login,requestId:'d'.repeat(64),loginRequestId:f.login.requestId,operation:'mail-code',state:'pending'};});
 await page.waitForFunction(()=>window.vaultLoginFixture.use?.state==='link-opened',{timeout:10000});await card.getByRole('status').getByText(/인증 링크를 브라우저에서 열었습니다/).waitFor();
 assert.equal(await page.evaluate(()=>window.vaultLoginFixture.fillCalls),2);
 await page.goto(url);await card.getByRole('button',{name:'거절'}).click();await card.getByRole('status').getByText('로그인 요청을 거절했습니다.').waitFor();assert.equal(await page.evaluate(()=>window.vaultLoginFixture.approvalCalls),0);
 await page.goto(url+'?unknown');await card.getByRole('button',{name:'검토하고 허락'}).click();await card.getByRole('status').getByText('승인 결과를 확인하지 못했습니다.').waitFor();assert.equal(await page.evaluate(()=>window.vaultLoginFixture.login.state),'unknown');
 // Another keychain window is still open: nothing was approved, the card says so and the same request can be tried again.
 await page.goto(url+'?busy');await card.getByRole('button',{name:'검토하고 허락'}).click();await card.getByRole('status').getByText(/다른 키체인 창이 아직 열려 있습니다/).waitFor();
 assert.equal(await page.evaluate(()=>window.vaultLoginFixture.login.state),'pending');
 await card.getByRole('button',{name:'검토하고 허락'}).click();await card.getByRole('status').getByText(/승인했습니다/).waitFor();
 assert.equal(await page.evaluate(()=>window.vaultLoginFixture.approvalCalls),2);assert.equal(await page.evaluate(()=>window.vaultLoginFixture.login.state),'approved');
 assert.deepEqual(errors,[]);
}finally{await browser.close();}}}finally{await vite.close();}
