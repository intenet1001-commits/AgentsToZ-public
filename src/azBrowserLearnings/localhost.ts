import type {AzBrowserLearning} from './types';

export const LOCALHOST_LEARNING: AzBrowserLearning = {
  id: 'localhost',
  name: 'Local development servers',
  origins: ['http://localhost:{port}', 'http://127.0.0.1:{port}'],
  summary: 'checking an app the Workroom is building: the port is part of the origin, reloads after an edit, dialogs, and what this tool cannot show you.',
  checked: 'Origin, navigation, dialog, wait and gate statements follow this build\'s code (scheme, host and port make the origin). Behaviour of any particular dev server (Vite, Next.js and so on) was not tried in the AZ browser and is marked UNVERIFIED.',
  sections: [
    {title: 'One port, one handoff', lines: [
      'The port is part of the origin. A handoff of http://localhost:5173 does not cover http://localhost:3001, and localhost and 127.0.0.1 are different origins even on the same port.',
      'You cannot navigate or open-tab to an API on another port. Ask the person to hand that port over if you need to read it.',
      'If the server restarts on a different port, access to the old origin is useless: ask for a new handoff.',
    ]},
    {title: 'After you change code', lines: [
      'Use navigate with history=reload to see your change. It needs a requestId and returns a fresh observation.',
      'UNVERIFIED: a dev server that reloads the page by itself may count as a navigation you did not cause and return control to the person. If a call fails with grant-unavailable right after an edit, say so and ask them to hand the page back.',
      'While the server rebuilds, the page may be empty or show an error. Use wait with until=text or until=selector (at most 10 s) for something the finished page shows, then observe; do not loop on observe.',
      'If the page does not load, check the server in the terminal before asking for the browser again.',
    ]},
    {title: 'Looking at your own UI', lines: [
      'Use screenshot to check layout, spacing and colour: an observation tells you what is there, not how it looks. It captures the visible part of the page only; scroll and capture again for the rest.',
      'There is no viewport resize or device emulation in this tool. For a phone-width check, ask the person or use the project\'s own test tooling.',
      'There is no console or network panel. Read build and runtime errors from the dev server\'s terminal output.',
      'UNVERIFIED: a framework error overlay may sit in a shadow root. An open one is read; a closed one is listed under unobservable, and a screenshot shows it.',
    ]},
    {title: 'Your own app can still do real things', lines: [
      'A local page wired to a real backend sends real emails and deletes real rows. The safety gate reads control names only; a button called "Go" is not paused. Ask before pressing anything that writes outside the machine.',
      'An alert is yours to accept with operation=dialog; a confirm or prompt waits for the person (dialog-open).',
      'Never type real credentials into a local login form, and a password field is refused anyway. Use request-human with reason=login.',
    ]},
  ],
  gate: [
    {name: 'Save', kind: null},
    {name: 'Go', kind: null},
    {name: 'Submit', kind: 'send'},
    {name: 'Delete', kind: 'delete'},
    {name: '삭제', kind: 'delete'},
    {name: '저장', kind: null},
  ],
};
