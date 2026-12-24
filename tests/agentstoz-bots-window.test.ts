import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {agentstozBotsQuery, isBotKey, parseAgentstozBotsAction, parseAgentstozBotsWindow, parseBotKey} from '../src/agentstozBotsWindow';

const golden = JSON.parse(readFileSync(new URL('./fixtures/agentstoz-bots-window-golden.json', import.meta.url), 'utf8')) as {bots: {bot: string; valid: boolean}[]};
const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

describe('아젠투지봇 대화 창 route', () => {
  test('the bot grammar is the one Rust checks (shared golden table)', () => {
    for (const {bot, valid} of golden.bots) {
      expect(isBotKey(bot)).toBe(valid);
      expect(parseBotKey(bot)).toBe(valid ? bot : 'none');
    }
    expect(read('src-tauri/src/bots_window.rs')).toContain('include_str!("../../tests/fixtures/agentstoz-bots-window-golden.json")');
  });

  test('only its own query opens the window, and a hand-written bot falls back to none', () => {
    expect(parseAgentstozBotsWindow('?agentstoz-bots=1')).toEqual({bot: 'none'});
    expect(parseAgentstozBotsWindow('?agentstoz-bots=1&bot=bot_0123456789abcdef01234567')).toEqual({bot: 'bot_0123456789abcdef01234567'});
    expect(parseAgentstozBotsWindow('?agentstoz-bots=1&bot=../x')).toEqual({bot: 'none'});
    for (const search of ['', '?agentstoz-rooms=1', '?agentstoz-bots=2', '?agentstoz-bots=1&bot=none&bot=none', '?agentstoz-bots=1&room=all'])
      expect(parseAgentstozBotsWindow(search)).toBeNull();
    expect(agentstozBotsQuery('bot_0123456789abcdef01234567')).toBe('?agentstoz-bots=1&bot=bot_0123456789abcdef01234567');
  });

  test('the hand-offs name a bot or the settings, never a session or a path', () => {
    expect(parseAgentstozBotsAction({kind: 'bot-terminal', bot: 'bot_0123456789abcdef01234567'})).toEqual({kind: 'bot-terminal', bot: 'bot_0123456789abcdef01234567'});
    // 「봇 만들기」·「설정 열기」 open 아젠투지 설정 → 아젠투지봇, which lists every bot: it names none.
    expect(parseAgentstozBotsAction({kind: 'bot-settings', bot: 'none'})).toEqual({kind: 'bot-settings', bot: 'none'});
    // 「모든 자동화」 opens 「자동화 · 이 Mac」, which lists every bot's routines: it names none.
    expect(parseAgentstozBotsAction({kind: 'automations', bot: 'none'})).toEqual({kind: 'automations', bot: 'none'});
    for (const value of [{kind: 'bot-terminal', bot: 'none'}, {kind: 'bot-terminal', sessionId: 'x'}, {kind: 'ops-workroom'}, null, 'bot-terminal',
      {kind: 'bot-settings', bot: 'bot_0123456789abcdef01234567'}, {kind: 'bot-settings'},
      {kind: 'automations', bot: 'bot_0123456789abcdef01234567'}, {kind: 'automations'}])
      expect(parseAgentstozBotsAction(value)).toBeNull();
  });

  test('the window is made in Rust, loaded lazily, and the main window resolves the session from the host list', () => {
    const lib = read('src-tauri/src/lib.rs'), main = read('src/main.tsx'), app = read('src/App.tsx');
    expect(lib).toContain('bots_window::open_agentstoz_bots_window,');
    expect(lib).toContain('bots_window::agentstoz_bots_action,');
    expect(JSON.parse(read('src-tauri/capabilities/agentstoz-bots.json')).windows).toEqual(['agentstoz-bots']);
    expect(main).toContain("React.lazy(()=>import('./AgentsToZBotChatApp')");
    expect(main).not.toMatch(/^import .*AgentsToZBotChatApp/m);
    expect(app).toContain('listenAgentstozBotsActions(action=>');
    expect(app).toContain("if(action.kind==='bot-settings'){setShowControlProfile(true);");
    expect(read('src-tauri/src/bots_window.rs')).toContain('"bot-settings"=>bot=="none"');
    expect(read('src-tauri/src/bots_window.rs')).toContain('"automations"=>bot=="none"');
    expect(app).toContain("if(action.kind==='automations'){setShowAutomations(true);return;}");
    expect(read('src/AgentsToZBotChatApp.tsx')).toContain("onShowAll={showAutomations}");
    // The settings panel opens the 아젠투지봇 section for each new request, and App forgets the request when the panel closes.
    expect(read('src/ControlProfilePanel.tsx')).toContain('useEffect(()=>{if(revealRequest?.nonce)reveal(revealRequest.detail);},[revealRequest?.nonce]);');
    expect(app).toContain('if (!showControlProfile) setControlProfileReveal(null);');
    expect(app).toContain('result.bots.find((bot:{botId?:unknown})=>bot.botId===action.bot)?.session');
  });

  test('the chat window keeps one request ID per attempt and never colors with literals', () => {
    const chat = read('src/AgentsToZBotChatApp.tsx'), css = read('src/AgentsToZBotChatApp.css');
    expect(chat).toContain('const routeKey=({botId,conversationId}:ChatRoute)');
    expect(chat).toContain('const currentKey=routeKey(route)');
    expect(chat).toContain('drafts[currentKey]??EMPTY_DRAFT');
    expect(chat).toContain('pending&&pending.text===draft?pending:');
    expect(chat).toContain('if(location.current===start)');
    expect(chat).toContain('!e.nativeEvent.isComposing');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    // Both writing boxes (message and memory) are 16 px on a phone: no iOS zoom.
    const phone = css.match(/\(max-width:640px\), \(pointer:coarse\) \{\s*([^{}]+)\{ font-size:16px; \}/)?.[1] ?? '';
    expect(phone).toContain('.botchat-app .botchat-composer__input');
    expect(phone).toContain('.botchat-app .botchat-memory__input');
  });

  test('the host answers the window through the existing bot route, and the terminal hooks reach bot conversations', () => {
    const api = read('api-server.ts');
    for (const action of ["botAction === 'conversations'", "botAction === 'conversation'", "botAction === 'send'"]) expect(api).toContain(action);
    for (const hook of ['agentsToZBotConversationsInstance.prepareInput(', 'agentsToZBotConversationsInstance.questionScreen(',
      'agentsToZBotConversationsInstance.completed(', 'agentsToZBotConversationsInstance.ended(']) expect(api).toContain(hook);
    expect(api).toContain("new WorkroomThreadStore(APP_DATA_DIR, undefined, {fileName: BOT_CONVERSATIONS_FILE})");
    expect(api).toContain('receiptOwner: BOT_CONVERSATION_RECEIPT_OWNER, revision, active, writeEffectGate');
    expect(api).toContain('if(receiptOwner===BOT_CONVERSATION_RECEIPT_OWNER)return;');
  });
});
