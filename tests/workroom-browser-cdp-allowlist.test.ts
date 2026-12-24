import {test,expect} from 'bun:test';
import {readFileSync} from 'node:fs';

/** The real-Chrome harnesses (tests/workroom-browser-cdp*.mjs) talk to installed Chrome over a debugging port, so they
 * never pass through the embedded browser's own allowlist (native/workroom-browser/src/devtools_bridge.rs ALLOWED).
 * A method the host sends but the native bridge refuses passes every one of those tests and still fails in the app.
 * This contract keeps both sides in one list. */
const read=(path:string)=>readFileSync(new URL(path,import.meta.url),'utf8');
const host=read('../src/workroomBrowserHost.ts');
const transport=read('../src/workroomNativeDevTools.ts');
const bridge=read('../native/workroom-browser/src/devtools_bridge.rs');

function hostMethods(source:string){
 const calls=[...source.matchAll(/\.cdp\.send\(/g)].length;
 const literal=[...source.matchAll(/\.cdp\.send\(\s*'([A-Z][A-Za-z]*\.[a-zA-Z]+)'/g)].map(m=>m[1]!);
 return {calls,methods:new Set(literal),literal:literal.length};
}
function nativeAllowed(source:string){
 const list=/const ALLOWED:&\[&str\]=&\[([^\]]*)\];/.exec(source)?.[1];if(list===undefined)throw Error('ALLOWED not found');
 const allowed=new Set([...list.matchAll(/"([^"]+)"/g)].map(m=>m[1]!));
 // r8: the bridge's own approved-download command is not CDP; it is named once and handled before the allowlist.
 const own=/const DOWNLOAD:&str="(AgentsToZ\.[a-zA-Z]+)";/.exec(source)?.[1];if(own&&source.includes('if method==DOWNLOAD{'))allowed.add(own);
 return allowed;
}
/** Browser-level methods the native transport answers itself (its `root`), never sent over a page session. */
function transportRoot(source:string){
 const body=/private root\([\s\S]*?\n \}\n/.exec(source)?.[0];if(!body)throw Error('root() not found');
 return new Set([...body.matchAll(/method==='([A-Z][A-Za-z]*\.[a-zA-Z]+)'/g)].map(m=>m[1]!));
}
/** Allowlisted but sent by no host code today. Empty: every native entry has a caller. */
const UNUSED_EXCEPTIONS=new Set<string>();

test('every CDP method the host sends is a string literal: a computed name would slip past the allowlist contract',()=>{
 const {calls,literal}=hostMethods(host);
 expect(calls).toBeGreaterThan(30);expect(literal).toBe(calls);
});
test('every method the host sends reaches the embedded browser: native ALLOWED or the transport\'s own root answer',()=>{
 const {methods}=hostMethods(host),allowed=nativeAllowed(bridge),root=transportRoot(transport);
 expect(root.size).toBeGreaterThan(3);
 const missing=[...methods].filter(m=>!allowed.has(m)&&!root.has(m));
 expect(missing).toEqual([]);
});
test('the native allowlist holds nothing the host does not send, and no root method is also session-allowed',()=>{
 const {methods}=hostMethods(host),allowed=nativeAllowed(bridge),root=transportRoot(transport);
 expect([...allowed].filter(m=>!methods.has(m)&&!UNUSED_EXCEPTIONS.has(m))).toEqual([]);
 // Target.detachFromTarget is both: the root form ends a page channel, the session form lets an iframe go.
 expect([...allowed].filter(m=>root.has(m))).toEqual(['Target.detachFromTarget']);
});
test('the contract really fails when a method is added to the host only',()=>{
 const patched=host.replace("b.cdp.send('Page.enable'","b.cdp.send('Emulation.setFocusEmulationEnabled',{}),b.cdp.send('Page.enable'");
 const {methods}=hostMethods(patched),allowed=nativeAllowed(bridge),root=transportRoot(transport);
 expect([...methods].filter(m=>!allowed.has(m)&&!root.has(m))).toEqual(['Emulation.setFocusEmulationEnabled']);
});
/** Hover (2026-12-01): the one mouse input is a pointer move with no button, to the middle of an observed element the
 * host hit-tested first. The native link refuses any other shape, and the host has exactly one such call. */
test('the only mouse input is a button-less pointer move, on both sides of the link',()=>{
 expect(nativeAllowed(bridge).has('Input.dispatchMouseEvent')).toBe(true);
 expect(bridge).toContain('if method=="Input.dispatchMouseEvent"{');
 expect(bridge).toContain('p.len()==3&&p.get("type").and_then(Value::as_str)==Some("mouseMoved")');
 const sends=host.split(".cdp.send('Input.dispatchMouseEvent',").slice(1).map(rest=>rest.slice(0,rest.indexOf('}')+1));
 expect(sends).toEqual(["{type:'mouseMoved',x:point[0],y:point[1]}"]);
 for(const word of ['mousePressed','mouseReleased','mouseWheel','dispatchTouchEvent','dispatchDragEvent'])expect(host).not.toContain(word);
});
test('mouse presses and target creation stay outside the native allowlist',()=>{
 const allowed=nativeAllowed(bridge);
 for(const m of ['Input.dispatchTouchEvent','Input.dispatchDragEvent','Target.createTarget','Network.getCookies','Browser.close','Emulation.setFocusEmulationEnabled','Page.setInterceptFileChooserDialog'])expect(allowed.has(m),m).toBe(false);
});
/** F8 (2026-11-30): Page.handleJavaScriptDialog is allowed so the AI can accept an alert; the host sends it only with
 * accept:true, only for an open alert (a confirm, a prompt or a beforeunload is the person's). */
test('the host answers a page dialog only by accepting an alert',()=>{
 const calls=[...host.matchAll(/b\.cdp\.send\('Page\.handleJavaScriptDialog',([^)]*)\)/g)].map(m=>m[1]!.split(',')[0]);
 expect(calls).toEqual(['{accept:true}']);
 const answer=/private async answerDialog[\s\S]*?\n \}\n/.exec(host)?.[0]??'';
 expect(answer).toContain("if(d.type!=='alert')fail('dialog-open'");
 expect(answer.indexOf("d.type!=='alert'")).toBeLessThan(answer.indexOf('Page.handleJavaScriptDialog'));
});
/** The native bridge enforces the same rule on its own (2026-11-30 review): only exactly {accept:true}, and only while that
 * view holds an alert for the AI. The behaviour is unit-tested in devtools_bridge.rs
 * (a_dialog_answer_is_only_accepting_the_alert_the_view_holds_for_the_ai); this keeps the production path wired to it. */
test('the native bridge refuses any dialog answer but accepting the alert the view holds for the AI',()=>{
 expect(bridge).toContain('if method=="Page.handleJavaScriptDialog"{');
 expect(bridge).toContain('p.len()==1&&p.get("accept")==Some(&Value::Bool(true))');
 expect(bridge).toContain('if !shape||!ai_alert(&view){return reply(-32601,NOT_ALLOWED);}');
 // 「탭 빌려주기」 stage 0: production sends through the Input/anchor gate as well; the old four-argument form is test-only.
 expect(bridge).toContain('b.router.send_gated(ch,command,&ai_alert,&ai_holds,&session_has_lease)');
 expect(bridge).toContain('#[cfg(test)] pub(crate) fn send_with(');
 expect(bridge).toMatch(/fn ai_alert\(view:&str\)->bool\{[^\n]*s\.ai_alert\.is_some\(\)/);
});
