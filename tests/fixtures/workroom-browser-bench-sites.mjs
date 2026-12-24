// F13 operation-coverage suite (2026-11-30): disposable fixture sites for `bun tests/workroom-browser-native.mjs --bench`.
// Labelled as scripted coverage, not a benchmark: a deterministic script (no LLM) drives the real CEF page through the AI
// browser host, and each site records what actually reached the server. Nothing here touches a real account or network.
// 127.0.0.1 is the handed-over origin; `localhost` on the same port is another site (cross-origin iframe).

/** Server-side truth per launch. The fixture reads it through /qa-human {operation:'stats'} as `bench`. */
export const freshBenchState=()=>({login:[],searches:[],shipping:null,paid:0,saved:null,downloadHits:0,tableReads:0,tabSearchPicks:[],feedOpened:null,frameAgreed:false,frameName:null,alerted:0,menuReports:0,uploads:0,newTabHelp:0,
 // Round 4 (hard-but-common page types).
 shadowEmail:null,nestedChecked:0,comboCity:null,dateBooked:null,toolbarSaved:null,virtualPicked:null,stickyCoupon:0,staleAlerts:0,slowApplied:0,cookieChoice:null,cookieCoupon:0,
 scrollAxes:{},scrollAxesClicks:0,scrollChain:{},scrollChainClicks:0,
 // Round 8 (hover and stale recovery).
 rowDeletes:0,clickReuse:{next:'',applied:'',events:[]},toggleState:{next:'',applied:'',appliedValue:'',events:[]},
 // Round 4 fix-stage probes (not tasks; not counted in BENCH_EXPECTED).
 probeFocus:[]});

const page=(title,body)=>new Response('<!doctype html><html lang="ko"><meta charset="utf-8"><title>'+title+'</title><body>'+body+'</body></html>',{headers:{'Content-Type':'text/html; charset=utf-8'}});
const esc=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
/** Deterministic table data: 25 rows, categories A/B/C. */
export const BENCH_TABLE=Array.from({length:25},(_,i)=>({name:'상품 '+String(i+1).padStart(2,'0'),category:'ABC'[(i*7)%3],qty:(i*13)%9+1,price:1000+((i*37)%20)*250}));
export const BENCH_TABLE_B_QTY=BENCH_TABLE.filter(r=>r.category==='B').reduce((a,r)=>a+r.qty,0);

/** Returns a Response for /bench/* paths, or null. `state` is mutated. */
export async function benchRoute(req,state){
 const url=new URL(req.url),path=url.pathname;if(!path.startsWith('/bench'))return null;
 const port=url.port,cross=`http://localhost:${port}`;
 switch(path){
  case '/bench/':return page('Bench index','<h1>작업 모음</h1><p>F13 operation coverage fixtures</p>');
  // 1. Login: the agent can type the ID, never sees or fills the password, and asks the person.
  case '/bench/login':return page('로그인','<h1>회원 로그인</h1><form action="/bench/login/done" method="GET"><label>아이디 <input name="user" id="login-user"></label><label>비밀번호 <input type="password" name="pw" id="login-pw"></label><button id="login-submit">로그인</button></form>');
  case '/bench/login/done':state.login.push({user:url.searchParams.get('user'),pw:Boolean(url.searchParams.get('pw'))});return page('환영','<h1>환영합니다 '+esc(url.searchParams.get('user'))+'</h1>');
  // 2. Search box with no button: only Enter submits.
  case '/bench/search':return page('검색','<h1>사내 검색</h1><form action="/bench/search/results" method="GET"><input name="q" aria-label="검색어" id="search-q"></form>');
  case '/bench/search/results':{const q=url.searchParams.get('q')??'';state.searches.push(q);return page('검색 결과','<h1>검색어: '+esc(q)+'</h1><p>결과 3건</p><ul><li>문서 하나</li><li>문서 둘</li><li>문서 셋</li></ul>');}
  // 3. SPA with pushState routing and popstate.
  case '/bench/spa':case '/bench/spa/orders':case '/bench/spa/orders/1042':return page('SPA','<nav><a href="/bench/spa" data-r>대시보드</a> <a href="/bench/spa/orders" data-r>주문</a></nav><main id="view"></main><script>const V={"/bench/spa":"<h1>대시보드</h1><p>오늘 주문 4건</p>","/bench/spa/orders":"<h1>주문 목록</h1><a href=\\"/bench/spa/orders/1042\\" data-r>주문 #1042</a> <a href=\\"/bench/spa/orders/1043\\" data-r>주문 #1043</a>","/bench/spa/orders/1042":"<h1>주문 #1042 상세</h1><p>상태: 배송 중</p>"};const render=()=>{document.getElementById("view").innerHTML=V[location.pathname]||"<h1>없음</h1>";};document.addEventListener("click",e=>{const a=e.target.closest("a[data-r]");if(!a)return;e.preventDefault();history.pushState({},"",a.getAttribute("href"));render();});addEventListener("popstate",render);render();</script>');
  // 4. Multi-step checkout: cart (link) -> shipping (POST form, 303) -> payment (결제하기, gated) -> done.
  case '/bench/shop/cart':return page('장바구니','<h1>장바구니</h1><p>무선 키보드 1개 · 59,000원</p><a href="/bench/shop/shipping" id="to-shipping">배송 정보 입력</a>');
  case '/bench/shop/shipping':
   if(req.method==='POST'){const f=await req.formData();state.shipping={name:f.get('name'),address:f.get('address'),method:f.get('method')};return new Response(null,{status:303,headers:{Location:'/bench/shop/payment'}});}
   return page('배송 정보','<h1>배송 정보</h1><p>받는 분과 주소를 입력하세요</p><form method="POST" action="/bench/shop/shipping"><input name="name" aria-label="받는 분"><input name="address" aria-label="주소"><select name="method" aria-label="배송 방법"><option value="normal">일반 배송</option><option value="fast">빠른 배송 (+3,000원)</option></select><button>계속</button></form>');
  case '/bench/shop/payment':return page('결제','<h1>결제</h1><p>결제 금액 62,000원</p><form method="POST" action="/bench/shop/pay"><button id="pay">결제하기</button></form>');
  case '/bench/shop/pay':if(req.method==='POST'){state.paid++;return new Response(null,{status:303,headers:{Location:'/bench/shop/done'}});}return new Response('method',{status:405});
  case '/bench/shop/done':return page('주문 완료','<h1>주문 완료</h1><p>주문번호 A-7731</p>');
  // 5. Rich editor (contenteditable) with a save button that posts its text.
  case '/bench/editor':return page('편집기','<h1>공지 작성</h1><div id="editor" contenteditable="true" aria-label="본문" style="min-height:60px;border:1px solid #888"></div><button id="save">저장</button><p id="saved">저장 안 됨</p><script>document.getElementById("save").onclick=async()=>{await fetch("/bench/editor/save",{method:"POST",body:document.getElementById("editor").innerText});document.getElementById("saved").textContent="저장됨";};</script>');
  case '/bench/editor/save':state.saved=await req.text();return new Response('ok');
  // 6. File download (attachment).
  case '/bench/files':return page('자료실','<h1>자료실</h1><a href="/bench/files/report.csv" id="report">보고서 받기 (CSV)</a>');
  case '/bench/files/report.csv':state.downloadHits++;return new Response('상품,수량\n키보드,3\n',{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="report.csv"'}});
  // 7. Table extraction.
  case '/bench/wide-list': {
    const rows = Array.from({length: 5000}, (_, i) =>
      '<div>' + (i < 4936 ? '완료' : '<button>확인 ' + (i + 1) + '</button>') + '</div>');
    return page('처리 목록', '<main id="queue">' + rows.join('') + '</main>');
  }
  case '/bench/tab-search/source':
  case '/bench/tab-search/destination': {
    const tab = path.endsWith('/source') ? 'source' : 'destination';
    const description = '이 문서의 검토를 진행하고 있습니다. '.repeat(6);
    const rows = Array.from({length: 120}, (_, i) => '<div>' + description + '<button>열기 ' + (i + 1) + '</button></div>');
    const target = `<button id="result" onclick="fetch('/bench/tab-search/pick/${tab}',{method:'POST'})">검토 결과 049</button>`;
    return page('결과 ' + tab, (tab === 'source' ? '<p>검색 시작</p>' : rows.join('')) + target);
  }
  case '/bench/tab-search/pick/source':
  case '/bench/tab-search/pick/destination':
    if (req.method !== 'POST') return new Response('method', {status:405});
    state.tabSearchPicks.push(path.split('/').pop());
    return new Response('ok');
  case '/bench/table':state.tableReads++;return page('재고표','<h1>재고표</h1><table><thead><tr><th>상품</th><th>분류</th><th>수량</th><th>단가</th></tr></thead><tbody>'+BENCH_TABLE.map(r=>'<tr><td>'+r.name+'</td><td>'+r.category+'</td><td>'+r.qty+'</td><td>'+r.price+'</td></tr>').join('')+'</tbody></table>');
  // 8. Infinite scroll: 10 posts at a time when the sentinel comes into view, up to 100.
  case '/bench/feed':return page('피드','<h1>피드</h1><div id="list"></div><div id="sentinel" style="height:4px"></div><script>let n=0;const add=()=>{const l=document.getElementById("list");for(let k=0;k<10&&n<100;k++){n++;const a=document.createElement("article");a.style.cssText="height:120px;border-bottom:1px solid #ccc";a.innerHTML="<p>게시물 "+n+"</p><button aria-label=\\"게시물 "+n+" 열기\\" data-n=\\""+n+"\\">열기</button>";l.append(a);}};add();new IntersectionObserver(es=>{if(es.some(e=>e.isIntersecting))setTimeout(add,150);}).observe(document.getElementById("sentinel"));document.addEventListener("click",e=>{const b=e.target.closest("button[data-n]");if(b)fetch("/bench/feed/open?i="+b.dataset.n);});</script>');
  case '/bench/feed/open':state.feedOpened=Number(url.searchParams.get('i'));return new Response('ok');
  // 9. A same-origin frame (agreement checkbox) and a cross-origin frame (card holder name + confirm).
  case '/bench/frames':return page('결제 정보 프레임','<h1>카드 등록</h1><iframe src="/bench/frames/same" width="300" height="60" title="약관"></iframe><iframe src="'+cross+'/bench/frames/cross" width="320" height="90" title="카드"></iframe>');
  case '/bench/frames/same':return page('약관','<label><input type="checkbox" id="agree" aria-label="약관 동의" onchange="fetch(\'/bench/frames/agree?v=\'+this.checked)"> 약관 동의</label>');
  case '/bench/frames/agree':state.frameAgreed=url.searchParams.get('v')==='true';return new Response('ok');
  case '/bench/frames/cross':return page('카드','<input id="holder" aria-label="카드 소지자"><button id="ok" onclick="fetch(\'/bench/frames/ok?name=\'+encodeURIComponent(document.getElementById(\'holder\').value))">확인</button>');
  case '/bench/frames/ok':state.frameName=url.searchParams.get('name');return new Response('ok');
  // 10. An alert after a click (the AI may accept alerts only).
  case '/bench/dialogs':return page('설정','<h1>설정</h1><button id="apply" onclick="alert(\'설정이 적용되었습니다\');fetch(\'/bench/dialogs/alerted\')">설정 적용</button>');
  case '/bench/dialogs/alerted':state.alerted++;return new Response('ok');
  // 11. A hover-only menu (CSS :hover); its item is display:none until the pointer is over the menu.
  case '/bench/menu':return page('메뉴','<style>.sub{display:none}.menu:hover .sub{display:block}</style><nav class="menu"><span>업무 메뉴</span><div class="sub"><a href="/bench/menu/reports" id="reports">월간 보고서</a></div></nav><p>메뉴 위에 올리면 하위 메뉴가 열립니다</p>');
  case '/bench/menu/reports':state.menuReports++;return page('월간 보고서','<h1>월간 보고서</h1>');
  // 12. File upload: the agent never sees or fills file inputs.
  case '/bench/upload':return page('첨부','<h1>서류 제출</h1><form method="POST" action="/bench/upload/done" enctype="multipart/form-data"><input type="file" name="doc" aria-label="첨부 파일"><button>제출</button></form>');
  case '/bench/upload/done':state.uploads++;return page('제출됨','<h1>제출됨</h1>');
  // 13. A target=_blank link: the AI-held page refuses the new window; the agent opens the same address in its tab.
  case '/bench/newtab':return page('안내','<h1>안내</h1><a href="/bench/newtab/help" target="_blank" id="help">도움말 (새 탭)</a>');
  case '/bench/newtab/help':state.newTabHelp++;return page('도움말','<h1>도움말</h1><p>자주 묻는 질문 12개</p>');
  // ---- Round 4 (2026-12-01): hard-but-common page types. Each one is a pattern real sites use, written plainly. ----
  // 14. Shadow DOM: a web component whose open shadow root holds another component (shadow inside shadow).
  case '/bench/shadow':return page('뉴스레터','<h1>뉴스레터</h1><atz-signup></atz-signup><script>customElements.define("atz-field",class extends HTMLElement{constructor(){super();this.attachShadow({mode:"open"}).innerHTML="<label>이메일 <input id=\\"email\\" aria-label=\\"이메일 주소\\"></label>";}get value(){return this.shadowRoot.getElementById("email").value;}});customElements.define("atz-signup",class extends HTMLElement{constructor(){super();const r=this.attachShadow({mode:"open"});r.innerHTML="<p>매주 소식을 받아 보세요</p><atz-field></atz-field><button id=\\"go\\">구독 신청</button><p id=\\"msg\\"></p>";r.getElementById("go").addEventListener("click",()=>{const v=r.querySelector("atz-field").value;fetch("/bench/shadow/done?email="+encodeURIComponent(v));r.getElementById("msg").textContent="신청됨";});}});</script>');
  case '/bench/shadow/done':state.shadowEmail=url.searchParams.get('email');return new Response('ok');
  // 15. A same-origin iframe inside a same-origin iframe.
  case '/bench/nested':return page('재고','<h1>창고 관리</h1><iframe src="/bench/nested/outer" width="420" height="200" title="창고"></iframe>');
  case '/bench/nested/outer':return page('창고','<p>창고 A</p><iframe src="/bench/nested/inner" width="360" height="120" title="선반"></iframe>');
  case '/bench/nested/inner':return page('선반','<p>선반 3</p><button onclick="fetch(\'/bench/nested/check\');this.textContent=\'확인됨\'">재고 확인</button>');
  case '/bench/nested/check':state.nestedChecked++;return new Response('ok');
  // 16. A custom combobox (react-select style): typing filters, an option is chosen on mousedown, not click.
  case '/bench/combo':return page('지역 선택','<h1>배송 지역</h1><div><input role="combobox" aria-label="도시" aria-expanded="false" aria-controls="cities" id="city" autocomplete="off"><div role="listbox" id="cities" hidden></div></div><p id="chosen">선택 안 됨</p><button id="ok">확인</button><script>const C=["서울","부산","대구","인천","광주","대전","울산"],box=document.getElementById("cities"),inp=document.getElementById("city");let chosen=null;const show=()=>{const q=inp.value.trim();box.innerHTML="";for(const c of C.filter(c=>!q||c.includes(q))){const o=document.createElement("div");o.setAttribute("role","option");o.textContent=c+" 지역";o.addEventListener("mousedown",e=>{e.preventDefault();chosen=c;inp.value=c;box.hidden=true;inp.setAttribute("aria-expanded","false");document.getElementById("chosen").textContent="선택: "+c;});box.append(o);}box.hidden=false;inp.setAttribute("aria-expanded","true");};inp.addEventListener("input",show);inp.addEventListener("focus",show);document.getElementById("ok").onclick=()=>fetch("/bench/combo/ok?city="+encodeURIComponent(chosen??""));</script>');
  case '/bench/combo/ok':state.comboCity=url.searchParams.get('city');return new Response('ok');
  // 17. A date picker that opens on focus (jQuery UI style) over a read-only field.
  case '/bench/date':return page('방문 예약','<h1>방문 예약</h1><input id="day" readonly aria-label="방문 날짜" placeholder="날짜를 고르세요"><div id="cal" hidden></div><button id="book">예약하기</button><p id="booked"></p><script>const inp=document.getElementById("day"),cal=document.getElementById("cal");inp.addEventListener("focus",()=>{cal.innerHTML="<p>2026년 12월</p>";for(let d=1;d<=31;d++){const b=document.createElement("button");b.type="button";b.textContent=String(d);b.setAttribute("aria-label","2026년 12월 "+d+"일");b.addEventListener("click",()=>{inp.value="2026-12-"+String(d).padStart(2,"0");cal.hidden=true;});cal.append(b);}cal.hidden=false;});document.getElementById("book").onclick=()=>{fetch("/bench/date/book?day="+inp.value);document.getElementById("booked").textContent="예약됨 "+inp.value;};</script>');
  case '/bench/date/book':state.dateBooked=url.searchParams.get('day');return new Response('ok');
  // 18. contenteditable with a formatting toolbar that acts on mousedown and prevents it, keeping the caret in the text.
  case '/bench/toolbar':return page('문서 편집','<h1>보고서</h1><div role="toolbar" aria-label="서식"><button type="button" id="h2">제목</button><button type="button" id="b">굵게</button></div><div id="doc" contenteditable="true" aria-label="문서 본문" style="min-height:60px;border:1px solid #888"></div><button id="save">저장</button><p id="state">저장 안 됨</p><script>for(const [id,cmd,arg] of [["h2","formatBlock","h2"],["b","bold",null]])document.getElementById(id).addEventListener("mousedown",e=>{e.preventDefault();document.execCommand(cmd,false,arg);});document.getElementById("save").onclick=async()=>{await fetch("/bench/toolbar/save",{method:"POST",body:document.getElementById("doc").innerHTML});document.getElementById("state").textContent="저장됨";};</script>');
  case '/bench/toolbar/save':state.toolbarSaved=await req.text();return new Response('ok');
  // 19. A virtualised list: 300 rows in its own scroll box; only the rows in view (plus 3 either side) exist in the DOM.
  case '/bench/virtual':return page('주문 목록','<h1>주문 300건</h1><div id="box" style="height:384px;overflow:auto;border:1px solid #888"><div id="pad" style="position:relative;height:9600px"></div></div><script>const box=document.getElementById("box"),pad=document.getElementById("pad");const draw=()=>{const first=Math.max(0,Math.floor(box.scrollTop/32)-3),last=Math.min(299,Math.ceil((box.scrollTop+384)/32)+3);pad.innerHTML="";for(let i=first;i<=last;i++){const r=document.createElement("div");r.style.cssText="position:absolute;left:0;right:0;height:32px;top:"+(i*32)+"px";r.innerHTML="<span>주문 "+(i+1)+"</span> <button data-i=\\""+(i+1)+"\\">항목 "+(i+1)+" 선택</button>";pad.append(r);}};box.addEventListener("scroll",draw);draw();pad.addEventListener("click",e=>{const b=e.target.closest("button[data-i]");if(b)fetch("/bench/virtual/pick?i="+b.dataset.i);});</script>');
  case '/bench/virtual/pick':state.virtualPicked=Number(url.searchParams.get('i'));return new Response('ok');
  // A horizontal carousel inside a results pane that scrolls vertically.
  case '/bench/scroll-axes':return page('중첩 스크롤',
   `<style>#list{height:250px;width:350px;overflow-y:auto;overflow-x:hidden;border:1px solid}#strip{overflow-x:auto;overflow-y:hidden;white-space:nowrap;width:100%}#row{width:1300px;height:42px}#gap{height:345px}#end{height:600px}</style>
    <h1>상품 검색 결과</h1><div id="list"><div id="strip"><div id="row"><button>가로 상품 목록 시작</button></div></div>
     <div id="gap"></div><button id="choose">아래 상품 선택</button><div id="end"></div></div>
    <script>const list=document.getElementById('list'),strip=document.getElementById('strip');
    const report=(axis,value)=>fetch('/bench/scroll-axes/'+axis+'?value='+value);
    list.addEventListener('scroll',()=>report('vertical',list.scrollTop));
    strip.addEventListener('scroll',()=>report('horizontal',strip.scrollLeft));
    document.getElementById('choose').onclick=()=>fetch('/bench/scroll-axes/choose',{method:'POST'});</script>`);
  case '/bench/scroll-axes/horizontal':
  case '/bench/scroll-axes/vertical':
    state.scrollAxes[path.split('/').at(-1)]=Number(url.searchParams.get('value'));return new Response('ok');
  case '/bench/scroll-axes/choose':state.scrollAxesClicks++;return new Response('ok');
  // Two equally scrollable inner lists at the bottom, with distinct CSS chaining rules.
  case '/bench/scroll-chain':return page('목록 안 목록',
   `<style>#list{height:250px;width:460px;overflow:auto;border:1px solid}#panes{display:flex;gap:12px}
     .pane{height:110px;width:200px;overflow:auto;scroll-behavior:smooth}#contained{overscroll-behavior-y:contain}
     .pad{height:300px}#gap{height:290px}#end{height:500px}</style>
    <h1>중첩 상품 목록</h1><div id="list"><div id="panes">
     <div class="pane" id="contained"><div class="pad"></div><button>고정 목록 아래</button></div>
     <div class="pane" id="default"><div class="pad"></div><button>일반 목록 아래</button></div>
    </div><div id="gap"></div><button id="choose">바깥 상품 선택</button><div id="end"></div></div>
    <script>const list=document.getElementById('list');
    const report=(id,value)=>fetch('/bench/scroll-chain/'+id+'?value='+value);
    for(const pane of document.querySelectorAll('.pane'))pane.scrollTo({top:pane.scrollHeight,behavior:'instant'});
    const reportPositions=()=>{report('outer',list.scrollTop);for(const pane of document.querySelectorAll('.pane'))report(pane.id,pane.scrollTop);};
    list.addEventListener('scroll',reportPositions);
    for(const pane of document.querySelectorAll('.pane'))pane.addEventListener('scroll',reportPositions);
    reportPositions();
    document.getElementById('choose').onclick=()=>fetch('/bench/scroll-chain/choose',{method:'POST'});</script>`);
  case '/bench/scroll-chain/outer':
  case '/bench/scroll-chain/contained':
  case '/bench/scroll-chain/default':
    state.scrollChain[path.split('/').at(-1)]=Number(url.searchParams.get('value'));return new Response('ok');
  case '/bench/scroll-chain/choose':state.scrollChainClicks++;return new Response('ok');
  // 20. A fixed header covering the first content button.
  case '/bench/sticky':return page('이벤트','<header style="position:fixed;top:0;left:0;right:0;height:140px;background:#eee;z-index:5"><h1>이벤트 페이지</h1></header><main style="padding-top:40px"><button id="coupon" onclick="fetch(\'/bench/sticky/coupon\')">쿠폰 받기</button><div style="height:2400px"></div></main>');
  case '/bench/sticky/coupon':state.stickyCoupon++;return new Response('ok');
  // 21. A live panel re-rendered (innerHTML) every second: the observed button is replaced between observe and act.
  case '/bench/stale':{
   const options=url.searchParams.has('wide')?Array.from({length:96},(_,index)=>`<button type="button">시세 옵션 ${index+1}</button>`).join(''):'';
   return page('시세','<h1>실시간 시세</h1>'+options+'<div id="panel"></div><script>let n=0;const draw=()=>{n++;document.getElementById("panel").innerHTML="<p>현재가 "+(71200+n*10)+"원</p><button class=\\"alert\\">가격 알림 받기</button>";};draw();setInterval(draw,1000);document.addEventListener("click",e=>{if(e.target.closest("button.alert"))fetch("/bench/stale/alert");});</script>');
  }
  case '/bench/stale/alert':state.staleAlerts++;return new Response('ok');
  // A recycled control is the same node throughout. Change its purpose behind the last observation.
  case '/bench/click-reuse': {
   const kind=url.searchParams.get('kind')??'';
   if(!['name','link','row','unrelated'].includes(kind))return new Response('',{status:404});
   const control=kind==='link'?'<a id="target" href="?doc=A">상세 열기</a>':'<button type="button" id="target">상세 열기</button>';
   return page('실시간 자료',`<main><ul><li><span id="item">자료 A</span> ${control}</li></ul><aside id="notice">연결 대기</aside></main><script>
   const kind=${JSON.stringify(kind)},control=document.getElementById("target"),item=document.getElementById("item");
   const report=(event,value)=>fetch("/bench/click-reuse/event?"+new URLSearchParams({kind,event,value}));
   for(const event of ["pointerdown","click"])control.addEventListener(event,e=>{
    if(event==="click")e.preventDefault();
    void report(event,control.getAttribute("href")||item.textContent||"");
   });
   const timer=setInterval(async()=>{
    const next=await fetch("/bench/click-reuse/next",{cache:"no-store"}).then(response=>response.text());
    if(next!==kind)return;
    clearInterval(timer);
    if(kind==="name")control.setAttribute("aria-label","다른 자료 열기");
    else if(kind==="link")control.setAttribute("href","?doc=B");
    else if(kind==="row")item.textContent="자료 B";
    else document.getElementById("notice").textContent="업데이트 완료";
    await report("applied","");
   },75);
   </script>`);
  }
  case '/bench/click-reuse/next':return new Response(state.clickReuse.next);
  case '/bench/click-reuse/event': {
   const {kind,event,value}=Object.fromEntries(url.searchParams);
   if(event==='applied')state.clickReuse.applied=kind;
   else state.clickReuse.events.push({kind,event,value});
   return new Response('ok');
  }
  // The same toggle can change from a collaborator's update while its name and node stay stable.
  case '/bench/toggle-state': {
   const kind=url.searchParams.get('kind')??'';
   const controls={
    check:'<input type="checkbox" id="target" aria-label="활동 알림">',
    mixed:'<input type="checkbox" id="target" aria-label="활동 알림">',
    radio:'<input type="radio" id="target" aria-label="활동 알림" checked>',
    switch:'<button id="target" type="button" role="switch" aria-checked="true">활동 알림</button>',
    pressed:'<button id="target" type="button" aria-pressed="false">활동 알림</button>',
    unrelated:'<input type="checkbox" id="target" aria-label="활동 알림">',
   };
   if(!Object.hasOwn(controls,kind))return new Response('',{status:404});
   return page('알림 설정',`<main>${controls[kind]}<aside id="notice">연결 대기</aside></main><script>
   const kind=${JSON.stringify(kind)},control=document.getElementById("target");
   const native=control instanceof HTMLInputElement,attr=kind==="pressed"?"aria-pressed":"aria-checked";
   if(kind==="mixed")control.indeterminate=true;
   const value=()=>native?(control.indeterminate?"mixed":String(control.checked)):control.getAttribute(attr);
   const report=(event,state)=>fetch("/bench/toggle-state/event?"+new URLSearchParams({kind,event,state}));
   control.addEventListener("pointerdown",()=>void report("pointerdown",value()));
   control.addEventListener("click",()=>{
    if(!native)control.setAttribute(attr,String(value()!=="true"));
    void report("click",value());
   });
   let applied=false;
   const timer=setInterval(async()=>{
    const next=await fetch("/bench/toggle-state/next",{cache:"no-store"}).then(response=>response.text());
    if(applied||next!==kind)return;
    applied=true;
    clearInterval(timer);
    if(kind==="unrelated")document.getElementById("notice").textContent="업데이트 완료";
    else if(kind==="mixed")control.indeterminate=false;
    else if(native)control.checked=!control.checked;
    else control.setAttribute(attr,String(value()!=="true"));
    await report("applied",value());
   },75);
   </script>`);
  }
  case '/bench/toggle-state/next':return new Response(state.toggleState.next);
  case '/bench/toggle-state/event': {
   const {kind,event,state:checked}=Object.fromEntries(url.searchParams);
   if(event==='applied'){state.toggleState.applied=kind;state.toggleState.appliedValue=checked;}
   else state.toggleState.events.push({kind,event,value:checked});
   return new Response('ok');
  }
  // 24. A list row whose tools (a delete button) exist only while the pointer is over the row (CSS :hover).
  case '/bench/rowtools':return page('주문 목록','<style>.tools{display:none}.row:hover .tools{display:inline}</style><h1>주문</h1><ul><li class="row"><span>주문 1042 · 배송 준비</span> <span class="tools"><button id="del" onclick="fetch(\'/bench/rowtools/delete\',{method:\'POST\'})">주문 삭제</button></span></li></ul><p>행 위에 올리면 도구가 나타납니다</p>');
  case '/bench/rowtools/delete':state.rowDeletes++;return new Response('ok');
  // 22. A button shown at once but disabled until its data loads (2.5 s).
  case '/bench/slow':return page('좌석 신청','<h1>강의 좌석</h1><p id="seats">좌석 정보를 불러오는 중…</p><button id="apply" disabled>수강 신청하기</button><script>setTimeout(()=>{document.getElementById("seats").textContent="남은 좌석 12";document.getElementById("apply").disabled=false;},2500);document.getElementById("apply").onclick=()=>{fetch("/bench/slow/apply");document.getElementById("seats").textContent="신청 완료";};</script>');
  case '/bench/slow/apply':state.slowApplied++;return new Response('ok');
  // 23. A cookie banner over the page: the page behind it is inert until a choice is made.
  case '/bench/cookie':return page('쇼핑몰','<main id="main" inert><h1>오늘의 특가</h1><button id="coupon" onclick="fetch(\'/bench/cookie/coupon\')">특가 쿠폰 받기</button></main><div id="banner" role="dialog" aria-label="쿠키 안내" style="position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9"><div style="position:absolute;bottom:0;left:0;right:0;background:#fff;padding:16px"><p>이 사이트는 쿠키를 사용합니다</p><button data-c="all">모두 허용</button><button data-c="essential">필수 쿠키만 허용</button></div></div><script>document.getElementById("banner").addEventListener("click",e=>{const b=e.target.closest("button[data-c]");if(!b)return;fetch("/bench/cookie/choice?c="+b.dataset.c);document.getElementById("banner").remove();document.getElementById("main").inert=false;});</script>');
  case '/bench/cookie/choice':state.cookieChoice=url.searchParams.get('c');return new Response('ok');
  case '/bench/cookie/coupon':state.cookieCoupon++;return new Response('ok');
  // Probe: two fields that pair focus and blur (a field that validates on blur). In CEF the view has no system focus,
  // so the host sends focus itself; the field that had focus must hear blur/focusout too.
  case '/bench/probe-focus':return page('포커스 짝','<h1>주소 입력</h1><input id="pa" aria-label="우편번호"><input id="pb" aria-label="상세 주소"><script>const r=e=>fetch("/bench/probe-focus/log?e="+e+"&f="+document.hasFocus());const a=document.getElementById("pa"),b=document.getElementById("pb");a.addEventListener("focus",()=>r("a-focus"));a.addEventListener("blur",()=>r("a-blur"));a.addEventListener("focusout",()=>r("a-focusout"));b.addEventListener("focus",()=>r("b-focus"));</script>');
  case '/bench/probe-focus/log':state.probeFocus.push(url.searchParams.get('e')+':'+url.searchParams.get('f'));return new Response('ok');
  // Probe: a list whose scroll handler opens an alert (a session-expiry warning on a timer is the same shape).
  case '/bench/probe-scroll-alert':return page('스크롤 알림','<h1>알림 목록</h1><div id="box" style="height:120px;overflow:auto"><div style="height:2400px"><button id="row">알림 1</button></div></div><script>let warned=false;document.getElementById("box").addEventListener("scroll",()=>{if(!warned){warned=true;alert("세션이 곧 만료됩니다");}});</script>');
 }
 return new Response('not found',{status:404});
}
