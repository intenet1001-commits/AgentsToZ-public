import {createRoot} from 'react-dom/client';
import {WorkroomBrowserSignInBar} from '../../src/WorkroomBrowserSignInBar';
import type {BrowserWorkspace, WorkroomBrowserRequest} from '../../src/workroomBrowserProtocol';

const root = createRoot(document.querySelector('main')!);
const requests: WorkroomBrowserRequest[] = [];
const unexpectedNative = async () => { throw Error('Choice verification must stop before native fill'); };

function offer(at?: number) {
  const workspace: BrowserWorkspace = {
    sessionId: 'fixture', targetId: 'fixture', profileId: 'fixture', profileName: 'Fixture',
    page: null, epoch: 1, observation: null, profileVerification: 'user-confirmed',
    id: 'fixture', source: 'owned', owner: 'agent', connection: 'connected',
    waiting: at === undefined ? undefined : {at, reason: 'login', signIn: {origin: 'https://example.test'}},
  };
  root.render(<WorkroomBrowserSignInBar lang="en" sessionId="fixture" workspace={workspace}
    request={async request => { requests.push(request); return {success: true}; }}
    apply={() => {}} native={unexpectedNative} nativeInvoke={unexpectedNative} />);
}

Object.assign(window, {offer, requests});
offer();
