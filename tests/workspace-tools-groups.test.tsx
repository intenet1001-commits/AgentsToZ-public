import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {WorkspaceToolGroup} from '../src/components/WorkspaceToolGroup';
import {WorkspaceTools} from '../src/components/WorkspaceTools';
import {WorkspaceScreenEntries} from '../src/WorkspaceScreenEntries';
import {APP_LANGUAGES,workspaceToolsCopy} from '../src/i18n';

test('actual App action nodes belong to the intended purpose without changing project or data actions',()=>{
  const source=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
  const file=ts.createSourceFile('App.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const groups=new Map<string,Set<string>>();let pinned='',profileInMainToolbar=false;
  function visit(node:ts.Node,group=''){
    if(ts.isJsxElement(node)||ts.isJsxSelfClosingElement(node)){
      const element=ts.isJsxElement(node)?node.openingElement:node;
      if(element.tagName.getText(file)==='WorkspaceToolGroup'){
        const title=element.attributes.properties.find(p=>ts.isJsxAttribute(p)&&p.name.getText(file)==='title') as ts.JsxAttribute|undefined;
        if(title?.initializer&&ts.isJsxExpression(title.initializer))group=title.initializer.expression?.getText(file)??'';
        groups.set(group,new Set());
      }
      const id=element.attributes.properties.find(p=>ts.isJsxAttribute(p)&&p.name.getText(file)==='data-testid') as ts.JsxAttribute|undefined;
      if(id?.initializer&&ts.isStringLiteral(id.initializer)){
        if(group)groups.get(group)?.add(id.initializer.text);
        if(id.initializer.text==='top-toolbar'&&ts.isJsxElement(node)) {
          profileInMainToolbar=node.children.some(child=>ts.isJsxExpression(child)
            && child.expression && ts.isBinaryExpression(child.expression)
            && child.expression.left.getText(file)==='isTauri()'
            && child.expression.right.getText(file).includes('data-testid="program-profiles-open"'));
        }
        if(id.initializer.text==='primary-project-toolbar'){expect(group).toBe('workspaceToolsCopy(lang).support');pinned=node.getText(file);}
      }
      if(element.tagName.getText(file)==='WorkspaceScreenEntries')groups.get(group)?.add('mac-connection');
    }
    ts.forEachChild(node,child=>visit(child,group));
  }
  visit(file);
  expect(groups.get('workspaceToolsCopy(lang).devices')).toEqual(new Set(['mac-connection','computer-use-open','btn-ios-automation','remote-teams-permissions-open','legacy-qr-group','open-qr-remote-control','open-internet-qr-remote-control']));
  expect(groups.get('workspaceToolsCopy(lang).collaboration')).toEqual(new Set(['agent-dialogue-open','agentstoz-rooms-open','ops-voice-settings-open','voice-dock-reopen-tools','control-profile-open','desktop-effort-open','browser-context-toggle','automations-open']));
  expect(groups.get('workspaceToolsCopy(lang).data')).toEqual(new Set(['ports-auto-upload-status','ports-upload-conflicts','ports-upload-conflict-project','ports-upload-conflict-apply','open-ai-project-names','ai-name-refresh-group','copy-batch-ai-name-chat-prompt','ports-supabase-push','ports-supabase-pull','memory-archive-toggle','device-backup-open','deployment-browser-profile','deployment-open-selected','deployment-open-picker','deployment-open-picker-item']));
  expect(groups.get('workspaceToolsCopy(lang).support')).toEqual(new Set(['btn-workspace-lease-recovery','workspace-lease-recovery-count','btn-developer-log','btn-channel-health','voc-toggle','btn-keyboard-shortcuts','primary-project-toolbar','primary-project-shortcut','windows-pc-update-prompt-copy','github-windows-cloud-build','control-center-project-shortcut','control-center-remote-candidate']));
  expect(pinned).toContain('setV4SelectedId(primaryProject.id)');
  expect(profileInMainToolbar).toBe(true);
  for(const handler of ['setShowComputerUse(true)','setShowRemoteTeamsPermissions(true)','setShowDesktopEffort(true)','setShowControlProfile(true)','setShowProgramProfiles(true)','setShowAgentDialogue(true)','setShowHelpdesk(true)',"new Event(OPEN_OPS_VOICE_EVENT)","new Event(OPEN_VOICE_DOCK_EVENT)",'setShowAutomations(true)','setShowDeviceBackup(true)']){expect(source).toContain(handler);}
  for(const id of ['top-toolbar-project-actions','ports-supabase-push','ports-supabase-pull','btn-channel-health'])expect(source).toContain(`data-testid="${id}"`);
});

test('purpose headings have seven language labels and no status or permission side effect',()=>{
  for(const language of APP_LANGUAGES){
    const copy=workspaceToolsCopy(language.id);
    expect(Object.values(copy).every(value=>value.length>0)).toBe(true);
  }
  const html=renderToStaticMarkup(<WorkspaceTools label="도구 및 설정"><WorkspaceToolGroup id="devices" title="화면 공유·원격 접속" description="Mac 연결, QR 원격제어" whenOpen={<WorkspaceScreenEntries lang="ko"/>}><button>컴퓨터 유즈</button></WorkspaceToolGroup></WorkspaceTools>);
  expect(html).toContain('aria-labelledby=');expect(html).toContain('화면 공유·원격 접속');expect(html).toContain('aria-describedby=');
  expect(html).not.toContain('workspace-screen-entry');
  expect(html).not.toContain('workspace-viewer-entry');
});


test('Main has one bounded Mac connection action and leaves Viewer entry to the Screen hub',()=>{
  const source=readFileSync(new URL('../src/WorkspaceScreenEntries.tsx',import.meta.url),'utf8');
  const file=ts.createSourceFile('WorkspaceScreenEntries.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const buttons:ts.JsxOpeningElement[]=[];
  function visit(node:ts.Node){if(ts.isJsxOpeningElement(node)&&node.tagName.getText(file)==='button')buttons.push(node);ts.forEachChild(node,visit);}
  // 「Mac 연결 열기」 and, only while a Screen update waits, 「새 버전으로 다시 열기」 — both bounded native helper actions.
  visit(file);expect(buttons).toHaveLength(2);
  expect(buttons[0]!.getText(file)).toContain('void screen.restart()');
  expect(buttons[0]!.getText(file)).toContain("lines.restart==='viewing'");
  expect(buttons[1]!.getText(file)).toContain('void screen.open()');
  expect(buttons[1]!.getText(file)).toContain('!lines?.canOpen');
  expect(source).not.toContain('useViewerHelper');expect(source).not.toContain('viewer.open');
  expect(source).not.toMatch(/\binvoke\s*[<(]/);
  expect(workspaceToolsCopy('ko').macConnection).toBe('Mac 연결');
  expect(workspaceToolsCopy('ko').macConnectionOpen).toBe('Mac 연결 열기');
  // 2026-12-21: the panel names the one-step phone button Screen's 「Mac 연결」 window and menu bar icon have, in Screen's own
  // (Korean) words, so a person looking here for 「휴대폰 연결」 finds it without the old 「고급」 path. Still one button here.
  expect(workspaceToolsCopy('ko').phoneConnectHint).toBe('휴대폰·태블릿은 「Mac 연결 열기」를 누른 뒤 「휴대폰·태블릿 연결 (QR)…」로 연결해요.');
  expect(source).toContain('data-testid="workspace-phone-connect-hint"');expect(source).toContain('{labels.phoneConnectHint}');
  for(const language of APP_LANGUAGES){
    const copy=workspaceToolsCopy(language.id);
    expect(copy.phoneConnectHint).toContain('「휴대폰·태블릿 연결 (QR)…」');expect(copy.phoneConnectHint).toContain(copy.macConnectionOpen);expect(copy.phoneConnectHint).not.toContain('고급');
    expect(copy.updatePending).toContain('\n');expect(copy.updatePending).toContain('AgentsToZ Screen');
    expect(copy.sharingOn).not.toContain('{n}');
  }
});
