/** Automated project fixture only: a fresh browser, a synthetic management route, no user browser/profile or API. */
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const origin=process.argv[2];
if(!origin||new URL(origin).hostname!=='127.0.0.1'||new URL(origin).port==='3001')throw Error('Owned fixture origin required');
const module=await fetch(origin+'/src/HandsAllowListSection.tsx').then(r=>r.text()),main=await fetch(origin+'/src/main.tsx').then(r=>r.text());
const react=module.match(/"([^"\n]*\/deps\/react\.js[^"\n]*)"/)?.[1]??main.match(/"([^"\n]*\/deps\/react\.js[^"\n]*)"/)?.[1],dom=main.match(/"([^"\n]*\/deps\/react-dom_client\.js[^"\n]*)"/)?.[1];
assert(react&&dom);
// The Hands 「다시 묻지 마」 section of the Computer Use panel (src/HandsAllowListSection.tsx): it lists what the person said
// yes to, adds only by their click with the chosen period, removes, shows why a question was skipped, and speaks every app language.
const html=`<!doctype html><meta charset="utf-8"><title>Hands allow list fixture</title><div id="root"></div><script type="module">
import RefreshRuntime from '/@react-refresh';RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
import React from ${JSON.stringify(react)};import ReactDOM from ${JSON.stringify(dom)};import '/src/index.css';
const {HandsAllowListSection}=await import('/src/HandsAllowListSection.tsx');
window.fixtureCalls=[];let entries=[],confirmations=[{id:'c1',at:Date.now(),app:'Sketch',bundleId:'com.bohemiancoding.sketch3',role:'button',label:'Revert',dialog:true}];
const skips=[{at:Date.now(),app:'Finder',bundleId:'com.apple.finder',role:'button',label:'Move to Trash',reason:'verified:finder-trash'}];
const request=async body=>{window.fixtureCalls.push(body);
  if(body.operation==='hands-allow-add'){const c=confirmations.find(x=>x.id===body.confirmationId);entries=[...entries,{...c,id:'00000000-0000-4000-8000-00000000000a',createdAt:Date.now(),expiresAt:body.days===null?null:Date.now()+body.days*86400000}];}
  if(body.operation==='hands-allow-remove')entries=entries.filter(e=>e.id!==body.id);
  return {success:true,available:true,unreadable:false,entries,confirmations,skips,days:[7,30,90],defaultDays:30};};
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(HandsAllowListSection,{request}));</script>`;
const browser=await chromium.launch({headless:true});
try{
  const page=await browser.newPage({viewport:{width:390,height:850}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin!==origin)return route.abort();if(url.pathname.startsWith('/api/'))throw Error('fixture must not reach an API');return route.continue();});
  await page.route('**/__hands_allow_fixture__*',route=>route.fulfill({status:200,contentType:'text/html',body:html}));
  await page.goto(origin+'/__hands_allow_fixture__');
  const section=page.getByTestId('hands-allow-list');
  await section.getByRole('heading',{name:'핸즈 · 다시 묻지 않을 버튼'}).waitFor();
  await section.getByText('Sketch · 「Revert」 · 대화상자',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.fixtureCalls.some(c=>c.operation!=='hands-allow-status')),false,'opening the panel adds nothing');
  await section.getByRole('combobox',{name:'기간'}).selectOption('90');
  await section.getByRole('button',{name:'다시 묻지 않기'}).click();
  await section.getByText('다시 묻지 않게 했습니다.').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.fixtureCalls.find(c=>c.operation==='hands-allow-add')),{operation:'hands-allow-add',confirmationId:'c1',days:90},'only the confirmation and the period go to the route');
  await section.getByText(/Sketch · 「Revert」 · 대화상자 · .+까지/).waitFor();
  await section.getByText('묻지 않고 누른 것').click();
  await section.getByText(/Finder · 「Move to Trash」 · 확인된 안전 · 휴지통으로 이동/).waitFor();
  await section.getByRole('button',{name:'지우기'}).click();
  await section.getByText('지웠습니다. 다음부터 다시 묻습니다.').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.fixtureCalls.find(c=>c.operation==='hands-allow-remove')),{operation:'hands-allow-remove',id:'00000000-0000-4000-8000-00000000000a'});
  for(const [lang,title] of [['en','Hands · Buttons not to ask about again'],['ja','Hands · 確認しないボタン'],['zh-CN','Hands · 不再询问的按钮'],['es','Hands · Botones sobre los que no volver a preguntar'],['fr','Hands · Boutons à ne plus demander'],['de','Hands · Tasten ohne erneute Rückfrage']]){
    await page.evaluate(lang=>{localStorage.setItem('portmanager-lang',lang);window.dispatchEvent(new CustomEvent('agentstoz:language',{detail:lang}));},lang);
    await section.getByRole('heading',{name:title}).waitFor();
  }
  assert.deepEqual(errors,[]);
  console.log('hands allow list UI: ok');
}finally{await browser.close();}
