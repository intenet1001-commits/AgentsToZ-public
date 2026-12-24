import assert from 'node:assert/strict';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright';
const vite=await createServer({configFile:false,server:{host:'127.0.0.1',port:0}});
await vite.listen();
const address=vite.httpServer.address(),url=`http://127.0.0.1:${address.port}/tests/fixtures/vault-card.html`;
try {
  for(const engine of [chromium,webkit]) {
    const browser=await engine.launch();
    try {
      const page=await browser.newPage({viewport:{width:1100,height:800}}), errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      await page.goto(url);
      const card=page.getByTestId('workroom-vault-card');await card.waitFor();
      assert.match(await card.innerText(),/example\.test/);
      assert.equal(await card.locator('input').count(),0,'no credentials enter webview controls');
      await card.getByRole('button',{name:'보안 창에서 입력'}).click();
      await card.getByRole('status').getByText(/키체인에 저장했습니다/).waitFor();
      assert.equal(await page.evaluate(()=>window.vaultFixture.nativeCalls),1);
      assert.equal(await page.evaluate(()=>window.vaultFixture.request.state),'saved');
      await page.goto(url+'?mail');
      await card.getByRole('button',{name:'보안 창에서 메일 등록·연결 확인',exact:true}).click();
      await card.getByRole('status').getByText(/키체인에 저장했습니다/).waitFor();
      assert.equal(await page.evaluate(()=>window.vaultFixture.mailRegistrations),1,'a mail saved from a Workroom becomes available in the same account registry');
      await page.goto(url);
      await card.getByRole('button',{name:'취소'}).click();
      await card.getByRole('status').getByText('요청을 취소했습니다.').waitFor();
      assert.equal(await page.evaluate(()=>window.vaultFixture.nativeCalls),0);
      await page.goto(url+'?unknown');
      await card.getByRole('button',{name:'보안 창에서 입력'}).click();
      await card.getByRole('status').getByText('저장 결과를 확인하지 못했습니다.').waitFor();
      assert.equal(await page.evaluate(()=>window.vaultFixture.request.state),'unknown');
      // Another keychain window is still open: nothing was saved, the card says so and the same request can be tried again.
      await page.goto(url+'?busy');
      await card.getByRole('button',{name:'보안 창에서 입력'}).click();
      await card.getByRole('status').getByText(/다른 키체인 창이 아직 열려 있습니다/).waitFor();
      assert.equal(await page.evaluate(()=>window.vaultFixture.request.state),'pending');
      assert.equal(await card.getByRole('status').getByText(/확인하지 못했습니다/).count(),0);
      await card.getByRole('button',{name:'보안 창에서 입력'}).click();
      await card.getByRole('status').getByText(/키체인에 저장했습니다/).waitFor();
      assert.equal(await page.evaluate(()=>window.vaultFixture.nativeCalls),2);
      assert.equal(await page.evaluate(()=>window.vaultFixture.request.state),'saved');
      assert.deepEqual(errors,[]);
    } finally {await browser.close();}
  }
} finally {await vite.close();}
