import assert from 'node:assert/strict';
import {chromium,webkit} from 'playwright';

const built=await Bun.build({entrypoints:['tests/fixtures/authorization-status.tsx'],target:'browser',format:'esm',define:{'process.env.NODE_ENV':'"development"'}});
if(!built.success)throw Error(built.logs.join('\n'));
const js=built.outputs.find(file=>file.path.endsWith('.js'));
const css=built.outputs.find(file=>file.path.endsWith('.css'));
const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch(request){
  switch(new URL(request.url).pathname){
    case '/app.js':return new Response(js,{headers:{'Content-Type':'text/javascript'}});
    case '/app.css':return new Response(css,{headers:{'Content-Type':'text/css'}});
    default:return new Response('<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type="module" src="/app.js"></script>',{headers:{'Content-Type':'text/html'}});
  }
}});

try{
  for(const [name,engine] of Object.entries({chromium,webkit})){
    const browser=await engine.launch();
    try{
      const page=await browser.newPage({viewport:{width:375,height:800}});
      await page.route('**/*',route=>new URL(route.request().url()).origin===server.url.origin?route.continue():route.abort());
      await page.goto(server.url.toString());
      await page.getByTestId('appearance-settings').click();
      const tab=page.getByRole('tab',{name:'기능 허용'});
      await tab.waitFor();
      assert.deepEqual(await page.evaluate(()=>window.calls),[]);
      await tab.click();
      const panel=page.getByTestId('authorization-status');
      const jev=panel.getByRole('checkbox',{name:/Jev 전송에 동의하고/});
      const tavily=panel.getByRole('checkbox',{name:/Tavily 다시 켜기 · 기존 동의 유지/});
      const gemini=panel.getByRole('checkbox',{name:'Gemini Live 음성 전송에 동의'});
      await jev.waitFor();
      assert.match(await panel.getByRole('region',{name:'AgentsToZ Control'}).innerText(),/손쉬운 사용\s+허용\s+macOS 화면 기록\s+허용 안 됨/);
      assert.match(await panel.getByRole('region',{name:'아젠투지 호출'}).innerText(),/OpenAI Realtime\s+음성 허용 · 텍스트 허용\s+Gemini Live\s+음성 허용 안 됨 · 텍스트 허용/);
      assert.match(await panel.innerText(),/음성 세션 기록 저장 설정\s+꺼짐/);
      const readCalls=()=>page.evaluate(()=>window.calls.filter(call=>call.command!=='external_ai_owner_enable_selected'));
      const read=[
        {command:'computer_use_native',args:{operation:'status'}},
        {command:'agent_runtime_request',args:{path:'/api/agent-runtime/external-ai',method:'POST',body:{}}},
      ];
      assert.deepEqual(await readCalls(),read,'opening the tab reads authorized local status once');
      const approve=panel.getByTestId('authorization-apply');
      assert.ok(await approve.isDisabled());
      const jevConsentVersion=await page.evaluate(()=>window.jevConsentVersion);
      if(jevConsentVersion>=4)await panel.getByText(/자동 에포트가 켜진 워크룸/).waitFor();
      await panel.getByRole('button',{name:'허용 가능한 기능 모두 선택'}).click();
      assert.ok(await jev.isChecked());
      assert.ok(await tavily.isChecked());
      assert.ok(await gemini.isChecked());
      const voiceSettings=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('portmanager-voice-preferences')));
      const originalVoiceSettings=await voiceSettings();
      assert.deepEqual(await readCalls(),read);
      assert.match(await approve.innerText(),/본인 확인/);
      await page.evaluate(()=>{window.cancel=true;});
      await approve.click();
      await panel.getByText('본인 확인을 완료하지 못했습니다.').waitFor();
      assert.ok(await jev.isChecked());
      assert.ok(await tavily.isChecked());
      assert.ok(await gemini.isChecked(),'cancellation preserves what the person picked');
      assert.deepEqual(await voiceSettings(),originalVoiceSettings,'cancellation saves no local voice consent');
      const preflight=read[1];
      assert.deepEqual(await readCalls(),[...read,preflight]);
      await page.evaluate(()=>{window.cancel=false;});
      await approve.click();
      await panel.getByText('Jev · 변경 저장됨').waitFor();
      await panel.getByText('Tavily · 변경 결과 미확인').waitFor();
      await panel.getByText('Gemini Live 음성 · 동의 저장됨').waitFor();
      await panel.getByTestId('authorization-external-jev').getByText('켜짐',{exact:true}).waitFor();
      assert.equal(await jev.count(),0,'an already enabled service is no longer selectable');
      assert.deepEqual(await voiceSettings(),{...originalVoiceSettings,consent:{...originalVoiceSettings.consent,gemini:true}});
      const confirm={command:'external_ai_owner_enable_selected',args:{writes:[
        {service:'jev',operation:'on',args:{consentVersion:jevConsentVersion,expectedRevision:'1111111111111111',expectedEpoch:8}},
        {service:'tavily',operation:'arm',args:{consentVersion:1,expectedRevision:'2222222222222222',expectedEpoch:9}},
      ]}};
      assert.deepEqual(await page.evaluate(()=>window.calls.filter(call=>call.command==='external_ai_owner_enable_selected')),[confirm,confirm]);
      assert.deepEqual(await readCalls(),[...read,preflight,preflight,...read],'review checks before each sheet and uses a new view after an uncertain result');
      assert.doesNotMatch(await panel.innerText(),/PRIVATE/);
      assert.ok(await approve.isDisabled());

      await page.evaluate(()=>{window.cancel=true;});
      await tavily.check();
      await approve.click();
      await panel.getByText('본인 확인을 완료하지 못했습니다.').waitFor();
      assert.ok(await tavily.isChecked());
      assert.deepEqual(await readCalls(),[...read,preflight,preflight,...read,preflight]);
      assert.deepEqual(await page.evaluate(()=>window.calls.filter(call=>call.command==='external_ai_owner_enable_selected').at(-1).args.writes.map(write=>write.service)),['tavily']);
      await page.evaluate(()=>{window.external[1].keys=[{state:'unchecked'}];});
      const refresh=panel.getByRole('button',{name:'상태 새로고침'});
      await refresh.click();
      await panel.getByTestId('authorization-external-tavily').getByText('재시작 후 일시 정지').waitFor();
      assert.equal(await tavily.count(),0,'an unchecked key cannot be selected');
      await page.evaluate(()=>{window.failExternal=true;});
      await refresh.click();
      await panel.getByTestId('authorization-external-jev').getByText('확인할 수 없음').waitFor();
      assert.equal(await panel.getByRole('checkbox').count(),0,'failed refresh clears permission to select');
      assert.doesNotMatch(await panel.innerText(),/PRIVATE/);

      // Accounts remains mounted in a hidden panel while the permission review is open.
      await page.goto(server.url+'?accounts');
      await page.getByTestId('appearance-settings').click();
      const accounts=page.getByRole('tab',{name:'계정',exact:true});
      await accounts.click();
      const jevAccount=page.getByRole('region',{name:'Jev',exact:true});
      const enableJev=jevAccount.getByRole('button',{name:'Jev 라우팅 켜기'});
      await enableJev.waitFor({timeout:3000});
      await tab.click();
      await jev.check();
      await approve.click();
      await panel.getByText('Jev · 변경 저장됨').waitFor();
      await accounts.click();
      await jevAccount.getByText(/Jev 라우팅 켜짐/).waitFor({timeout:2500});
      assert.equal(await enableJev.count(),0,'Accounts must not offer to approve Jev again');
      const ownerCalls=()=>page.evaluate(()=>window.calls.filter(({command})=>command.startsWith('external_ai_owner_')));
      assert.equal((await ownerCalls()).length,1);

      // A restart keeps the consent but requires one owner confirmation.
      await tab.click();
      await page.evaluate(()=>Object.assign(window.external[0],{state:'paused-after-restart',armed:false}));
      await accounts.click();
      const resumeJev=jevAccount.getByRole('button',{name:'Jev 라우팅 다시 켜기'});
      await resumeJev.waitFor();
      assert.match(await jevAccount.innerText(),/재시작 후 일시 정지.*기존 동의/);
      await resumeJev.click();
      await jevAccount.getByText(/Jev 라우팅 켜짐/).waitFor();
      assert.deepEqual((await ownerCalls()).slice(1),[{command:'external_ai_owner_write',args:{write:{...confirm.args.writes[0],operation:'arm'}}}]);

      // Two choices reviewed, but Jev has since been enabled. Only Tavily
      // should reach the real verification command, still with its old tuple.
      await page.evaluate(()=>{window.acceptTavily=true;Object.assign(window.external[0],{state:'paused-after-restart',armed:false});});
      await tab.click();
      const resume=panel.getByRole('checkbox',{name:/Jev 다시 켜기 · 기존 동의 유지/});
      await resume.check();
      await tavily.check();
      await page.evaluate(()=>Object.assign(window.external[0],{state:'on',armed:true}));
      await approve.click();
      await panel.getByText('Jev · 이미 켜짐').waitFor();
      await panel.getByText('Tavily · 변경 저장됨').waitFor();
      assert.deepEqual((await ownerCalls()).slice(2),[{command:confirm.command,args:{writes:[confirm.args.writes[1]]}}]);

      // No owner sheet or implicit voice approval when the only selected
      // external service is already active.
      const pauseJev=async()=>{
        await page.evaluate(()=>Object.assign(window.external[0],{state:'paused-after-restart',armed:false}));
        await refresh.click();
        await resume.check();
      };
      await pauseJev();
      await gemini.check();
      const voiceBefore=await voiceSettings();
      await page.evaluate(()=>Object.assign(window.external[0],{state:'on',armed:true}));
      await approve.click();
      await panel.getByText(/대화 동의를 저장하려면/).waitFor();
      assert.equal((await ownerCalls()).length,3);
      assert.deepEqual(await voiceSettings(),voiceBefore);
      await panel.getByTestId('authorization-external-jev').getByText('켜짐',{exact:true}).waitFor();

      // A button left over from a previous key list is never silently rebound.
      await pauseJev();
      await page.evaluate(()=>{window.external[0].revision='eeeeeeeeeeeeeeee';});
      await approve.click();
      await panel.getByText(/현재 상태를 확인하고 다시 선택/).waitFor();
      await resume.waitFor();
      assert.ok(!await resume.isChecked());
      assert.equal((await ownerCalls()).length,3);

      // While the last status read is outstanding the user can leave the
      // panel. A late reply must not pop an unexpected owner sheet.
      await resume.check();
      await page.evaluate(()=>{window.deferRead=true;});
      await approve.click();
      await page.waitForFunction(()=>!!window.releaseRead);
      await page.getByRole('tab',{name:'일반'}).click();
      await page.evaluate(()=>{window.deferRead=false;window.releaseRead();});
      await tab.click();
      await resume.waitFor();
      assert.equal((await ownerCalls()).length,3);

      // A stale Accounts card is also harmless before any tab switch.
      await accounts.click();
      await resumeJev.waitFor();
      await page.evaluate(()=>Object.assign(window.external[0],{state:'on',armed:true}));
      await resumeJev.click();
      await jevAccount.getByText(/이미 켜져 있어/).waitFor();
      await jevAccount.getByText(/Jev 라우팅 켜짐/).waitFor();
      assert.equal((await ownerCalls()).length,3);

      await page.goto(server.url+'?en&legacy');
      await page.getByTestId('appearance-settings').click();
      await page.getByRole('tab',{name:'Feature permissions'}).click();
      await panel.getByRole('checkbox',{name:/enable Jev/}).waitFor();
      assert.match(await panel.getByRole('region',{name:'AgentsToZ Control'}).innerText(),/macOS Screen Recording\s+Check separately/);
      await panel.getByRole('checkbox',{name:'Agree to Gemini Live voice transfer'}).check();
      await panel.getByRole('button',{name:'Apply selected permissions',exact:true}).click();
      await panel.getByText('Gemini Live Voice · Consent saved').waitFor();
      assert.deepEqual(await voiceSettings(),{consent:{openai:true,gemini:true},textConsent:{gemini:false},record:false});
      assert.deepEqual(await page.evaluate(()=>window.calls),read,'voice-only approval uses the existing local preferences');
      await panel.getByRole('button',{name:'Open Computer Use'}).click();
      assert.equal(await page.evaluate(()=>window.computerUseOpened),true);

      await page.goto(server.url+'?windows');
      await page.getByTestId('appearance-settings').click();
      await page.getByRole('tab',{name:'일반'}).waitFor();
      assert.equal(await page.getByRole('tab',{name:'기능 허용'}).count(),0);
      assert.deepEqual(await page.evaluate(()=>window.calls),[]);
      console.log(`PASS ${name}: local permission review, one selected-service confirmation, tab returns, stale choices, partial and canceled results, and older Control`);
    }finally{await browser.close();}
  }
}finally{server.stop(true);}
