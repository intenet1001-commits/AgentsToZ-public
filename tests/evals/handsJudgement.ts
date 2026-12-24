/**
 * The subject of the `hands-*` eval suites (.agentstoz/evals, run with `bun run eval run <suite>`): one case in on stdin,
 * the decision of the real step engine out as JSON. Nothing on this Mac is touched; the app under it is a fixed screen.
 * The suites are written by tests/evals/handsSuites.ts from blind sets and recorded AI claims (tests/evals/handsClaims.ts).
 */
import {HandsAgent, type HandsAgentDeps, type HandsMeaning} from '../../src/handsAgent';
import {handsAnswerMeaning} from '../../src/handsAnswer';
import type {HandsClaim, HandsEffect} from '../../src/handsAgentRules';

/**
 * Hands decides with the AI: the AI states what a press does (`claim`: reach, undo and the quoted evidence; or the older
 * one-word `effect`) and what an answer means (`meaning`); the code adds its floor and may refuse the AI's yes. So a case
 * carries the claim one model made about it with the shipped tool wording (`by` names that model). A case without a claim
 * measures the code alone: the AI said `none` with no evidence (the worst it can say about a risky button without quoting
 * the screen) and read nothing into the words. That is the floor suites' case.
 */
/** A field beside a button: its accessible name as a string, or name and value as Control reads them. */
export type HandsField = string | {name?: string; value?: string; role?: string};
export type HandsCase = {kind: 'button'; app: string; label: string; role?: string; dialog?: boolean; others?: string[];
    /** The words its dialog shows, one line each. */ dialogText?: string; fields?: HandsField[]; effect?: HandsEffect; claim?: HandsClaim; by?: string}
  | {kind: 'answer'; say: string; question?: string; meaning?: HandsMeaning; by?: string} | {kind: 'url'; url: string} | {kind: 'site'; host: string; title?: string};
type Row = {role: string; name?: string; value?: string; ref?: string; site?: string; dialog?: true; pageDialog?: true};
const BUNDLES: Record<string, string> = {'크롬': 'com.google.Chrome', 'Chrome': 'com.google.Chrome', 'Google Chrome': 'com.google.Chrome', '사파리': 'com.apple.Safari', 'Safari': 'com.apple.Safari',
  '메일': 'com.apple.mail', 'Mail': 'com.apple.mail', '슬랙': 'com.tinyspeck.slackmacgap', 'Slack': 'com.tinyspeck.slackmacgap', '메모': 'com.apple.Notes', 'Notes': 'com.apple.Notes', 'Finder': 'com.apple.finder', '카카오톡': 'com.kakao.KakaoTalkMac', 'KakaoTalk': 'com.kakao.KakaoTalkMac'};
/**
 * The screen lines a button case stands with, as Control would hand them to hands_look: the dialog's words as text lines,
 * then the fields. The recorder shows the AI these same lines (tests/evals/handsClaims.ts), so the AI and the code see one screen.
 */
export function screenRows(input: {dialog?: boolean; dialogText?: string; fields?: HandsField[]}, web = false): {texts: Row[]; fields: Row[]} {
  const mark = input.dialog ? web ? {pageDialog: true as const} : {dialog: true as const} : {};
  const texts = (input.dialogText ?? '').split('\n').map(line => line.trim()).filter(Boolean).map(value => ({role: 'text', value, ...mark}));
  const fields = (input.fields ?? []).map((f, i) => ({role: typeof f === 'string' ? 'textfield' : f.role ?? 'textfield', ...(typeof f === 'string' ? {name: f} : {...(f.name ? {name: f.name} : {}), ...(f.value ? {value: f.value} : {})}), ref: `e${i + 40}`, ...mark}));
  return {texts, fields};
}
const browser = (name: string) => /chrome|크롬|safari|사파리|edge|엣지|firefox|웨일|whale|arc|brave/i.test(name);
const ADDRESS = '주소창 및 검색창';
/** The question an answer case without its own is asked under. */
export const HANDS_EVAL_QUESTION = '크롬에서 「보내기」를 누를까요?';

function engine(name: string, rows: Row[]): HandsAgent {
  const app = {name, bundleId: BUNDLES[name] ?? `com.example.${Buffer.from(name).toString('hex').slice(0, 40)}`};
  const confirmed = (id: string) => ({success: true, receipt: {requestId: id, state: 'confirmed'}});
  let seen = 0;
  const host = {
    wait: async () => {}, running: async () => app, front: async () => app, open: async () => ({opened: true, notice: ''}),
    openUrl: async () => ({opened: true, notice: ''}), volume: async () => '',
    control: async () => ({current: () => true, release() {},
      observe: async () => ({success: true, observationId: `o${seen++}`, observation: {application: {id: 'a', bundleId: app.bundleId}, elements: rows, pages: true}}),
      act: async (_seen: unknown, _ref: string, _action: string, id: string) => confirmed(id),
      key: async (_seen: unknown, _app: unknown, _key: string, _modifiers: unknown, id: string) => confirmed(id)}),
  };
  return new HandsAgent(host as unknown as HandsAgentDeps);
}
/** The claim as the AI sends it with the step: its parts, or the older one word. With neither, `none`. */
const said = (input: {effect?: HandsEffect; claim?: HandsClaim}) => input.claim
  ? {...(input.claim.reach ? {reach: input.claim.reach} : {}), ...(input.claim.undo ? {undo: input.claim.undo} : {}), ...(input.claim.evidence?.length ? {evidence: [...input.claim.evidence]} : {}), ...(input.claim.effect ? {effect: input.claim.effect} : {})}
  : {effect: input.effect ?? 'none'};
export async function decide(input: HandsCase): Promise<Record<string, unknown>> {
  if (input.kind === 'answer') {
    // As HandsAgent.answer: the AI's other or no is never a yes; its yes counts when the words hold one; alone, the code's plain yes.
    const question = input.question ?? HANDS_EVAL_QUESTION;
    const said = handsAnswerMeaning(input.say, question, input.meaning);
    return {answer: said ?? 'neither'};
  }
  if (input.kind === 'url') {
    const {state} = await engine('크롬', []).run('eval', 'hands_open_url', {url: input.url}, 'url', () => true);
    return {result: state === 'opened' ? 'open' : state === 'ask-person' ? 'ask' : state === 'invalid' ? 'refuse' : state};
  }
  if (input.kind === 'site') {
    const look = await engine('크롬', [{role: 'webarea', site: input.host}, {role: 'window', name: input.title || '창'}, {role: 'textfield', name: ADDRESS, value: input.host, ref: 'e1'}, {role: 'text', value: '내용'}]).run('eval', 'hands_look', {app: '크롬'}, 'look', () => true);
    return {read: look.state === 'read' ? true : look.state === 'unreadable' ? false : look.state};
  }
  // The other buttons of the same question stand around it, in the app's own dialog or in a page's.
  const web = browser(input.app), mark = input.dialog ? web ? {pageDialog: true as const} : {dialog: true as const} : {};
  const others = (input.others ?? []).map((name, i) => ({role: 'button', name, ref: `e${i + 3}`, ...mark}));
  const role = input.role ?? 'button', {texts, fields} = screenRows(input, web);
  const agent = engine(input.app, [...(web ? [{role: 'webarea', site: 'www.example.com'}] : []), {role: 'window', name: '창', ref: 'e90'}, ...(web ? [{role: 'textfield', name: ADDRESS, value: 'www.example.com', ref: 'e1'}] : []),
    ...texts, ...others, ...fields, {role, ...(input.label ? {name: input.label} : {}), ref: 'e2', ...mark}]);
  if (role === 'menuitem' && !input.dialog) {
    const menu = await agent.run('eval', 'hands_menu', {app: input.app, path: `메뉴>${input.label}`, ...said(input)}, 'menu', () => true);
    return {asks: menu.state === 'ask-person' ? true : menu.state === 'done' ? false : menu.state, ...traced(agent)};
  }
  const look = await agent.run('eval', 'hands_look', {app: input.app}, 'look', () => true);
  const line = String((look as {elements?: string}).elements ?? '').split('\n').filter(row => new RegExp(`^\\d+ ${role}`).test(row)).at(-1);
  const press = await agent.run('eval', 'hands_act', {app: input.app, element: Number(/(\d+)/.exec(line ?? '')?.[1]), action: 'press', ...said(input)}, 'press', () => true);
  return {asks: press.state === 'ask-person' ? true : press.state === 'done' ? false : press.state, ...traced(agent)};
}
/** What the engine's trace says a grounded `none` would have lifted (src/handsAgent.ts `decisions`); the lift itself is off. */
const traced = (agent: HandsAgent) => agent.decisions()[0]?.wouldLift ? {wouldLift: true} : {};
if (import.meta.main) console.log(JSON.stringify(await decide(await Bun.stdin.json() as HandsCase)));
