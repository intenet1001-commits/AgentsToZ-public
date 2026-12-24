import React from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { APP_THEME_STORAGE_KEY, applyAppTheme, readAppTheme } from './appAppearance';
applyAppTheme(readAppTheme());
// Already-open desktop windows follow the same saved appearance.
window.addEventListener('storage', event => {
  if (event.storageArea === localStorage && (event.key === APP_THEME_STORAGE_KEY || event.key === null)) {
    applyAppTheme(readAppTheme());
  }
});
import { ErrorBoundary } from './ErrorBoundary';
import { reportAutomaticError } from './automaticErrorReportClient';
import { parseWorkroomPopout } from './workroomPopout';
import {parseVoicePopout} from './voicePopout';
import {HelpdeskToolSetupWindow} from './HelpdeskToolSetupWindow';
import {parseAgentstozRoomsWindow} from './agentstozRoomsWindow';
import {parseAgentstozBotsWindow} from './agentstozBotsWindow';
import {parseAgentstozThreadsWindow} from './agentstozThreadsWindow';
import {parseScreenViewerWindow} from './screenViewerWindow';
import {parseAgentstozBrowserWindow} from './agentstozBrowserWindow';
import {requestInitialBrowserView} from './workroomBrowserPlacement';

window.addEventListener('error', event => {
  if (event instanceof ErrorEvent) reportAutomaticError('window-error', event.error, event.lineno, event.colno);
});
window.addEventListener('unhandledrejection', event => reportAutomaticError('unhandled-rejection', event.reason));

// A Workroom pop-out window loads this same bundle with a strict query
// (src/workroomPopout.ts) and renders only the Workroom, never the whole app.
const workroomPopout = parseWorkroomPopout(window.location.search);
// `view=browser`: that session's Workroom opens in the browser view (src/workroomBrowserPlacement.ts).
requestInitialBrowserView(workroomPopout?.view==='browser'?workroomPopout.sessionId:null);
const voicePopout=parseVoicePopout(window.location.search);
// The 「아젠투지 대화」 window opens device rooms and local bots.
const roomsWindow=parseAgentstozRoomsWindow(window.location.search);
// Previous bot-window URLs still open the standalone bot surface.
const botsWindow=parseAgentstozBotsWindow(window.location.search);
// The 「업무 스레드」 window (src/agentstozThreadsWindow.ts) renders only the community and work-thread hub.
const threadsWindow=parseAgentstozThreadsWindow(window.location.search);
// The Windows Viewer's registration and Mac screen windows (src/screenViewerWindow.ts).
const screenViewer=parseScreenViewerWindow(window.location.search);
// The 「브라우저」 window (src/agentstozBrowserWindow.ts) renders only the sidebar browser.
const browserWindow=parseAgentstozBrowserWindow(window.location.search);
const AgentsToZBrowserApp=browserWindow?React.lazy(()=>import('./AgentsToZBrowserApp').then(module=>({default:module.AgentsToZBrowserApp}))):null;
const ScreenViewerApp=screenViewer?React.lazy(()=>import('./ScreenViewerApp').then(module=>({default:module.ScreenViewerApp}))):null;
const AgentsToZThreadsApp=threadsWindow?React.lazy(()=>import('./AgentsToZThreadsApp').then(module=>({default:module.AgentsToZThreadsApp}))):null;
const AgentsToZBotChatApp=botsWindow?React.lazy(()=>import('./AgentsToZBotChatApp').then(module=>({default:module.AgentsToZBotChatApp}))):null;
const AgentsToZRoomsApp=roomsWindow?React.lazy(()=>import('./AgentsToZRoomsApp').then(module=>({default:module.AgentsToZRoomsApp}))):null;
const VoicePopoutApp=voicePopout?React.lazy(()=>import('./VoicePopoutApp').then(module=>({default:module.VoicePopoutApp}))):null;
const WorkroomPopoutApp = workroomPopout
  ? React.lazy(() => import('./WorkroomPopoutApp').then(module => ({ default: module.WorkroomPopoutApp })))
  : null;
// Dedicated windows have their own startup paths and should not load the dashboard bundle.
const App = React.lazy(() => import('./App'));

const root = createRoot(document.getElementById('root')!);
root.render(
  <React.StrictMode>
    <ErrorBoundary>
      {window.location.search==='?helpdesk-tool-setup=1'?<HelpdeskToolSetupWindow/>:screenViewer&&ScreenViewerApp?<React.Suspense fallback={null}><ScreenViewerApp route={screenViewer}/></React.Suspense>
        :browserWindow&&AgentsToZBrowserApp?<React.Suspense fallback={null}><AgentsToZBrowserApp/></React.Suspense>
        :threadsWindow&&AgentsToZThreadsApp?<React.Suspense fallback={null}><AgentsToZThreadsApp/></React.Suspense>
        :botsWindow&&AgentsToZBotChatApp?<React.Suspense fallback={null}><AgentsToZBotChatApp initialBot={botsWindow.bot}/></React.Suspense>
        :roomsWindow&&AgentsToZRoomsApp?<React.Suspense fallback={null}><AgentsToZRoomsApp initialRoom={roomsWindow.room}/></React.Suspense>
        :voicePopout&&VoicePopoutApp?<React.Suspense fallback={null}><VoicePopoutApp panel={voicePopout.panel}/></React.Suspense>:workroomPopout && WorkroomPopoutApp
        ? <React.Suspense fallback={null}><WorkroomPopoutApp route={workroomPopout} /></React.Suspense>
        : <React.Suspense fallback={null}><App /></React.Suspense>}
    </ErrorBoundary>
  </React.StrictMode>
);
