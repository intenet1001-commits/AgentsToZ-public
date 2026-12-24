import React from 'react';
import {createRoot} from 'react-dom/client';
import {DeviceNotifyCards, DeviceNotifySettings, useDeviceNotifySurface, type DeviceNotifyLocalRequest} from '../../src/DeviceNotifySettings';
import * as runtime from '../../src/deviceNotifyRuntime';
import * as feeds from '../../src/deviceNotifyFeeds';
import {useRemoteWorkroomActivity} from '../../src/useRemoteWorkroomActivity';
import {acknowledgeRemoteActivity} from '../../src/remoteWorkroomActivity';
import {WorkroomBrowserFrame, rememberWorkroomBrowserWorkspaceForTest} from '../../src/WorkroomBrowserFrame';
import type {BrowserWorkspace} from '../../src/workroomBrowserProtocol';
import type {WorkroomBrowserRequester} from '../../src/workroomBrowserClient';
import '../../src/appearanceTokens.css';

// Fixture of tests/device-notify-ui.mjs: the real settings screen, card region and runtime; only the local route is synthetic.
const params = new URLSearchParams(location.search);
const surface = params.get('surface') === 'phone' ? 'phone' : 'mac';
const local: DeviceNotifyLocalRequest = async body => {
  const response = await fetch('/api/usage', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
  const json = await response.json();
  if (!response.ok) throw Error(json.error ?? 'refused');
  return json;
};
const macLocal = surface === 'mac' && params.get('local') !== '0' ? local : undefined;
// `feeds=1`: the real feeders (review r8) — the selected-Mac hook and the browser frame, each with a synthetic host answer.
type FeedWindow = Window & {__activity?: Record<string, unknown[]>; __workspaces?: Record<string, BrowserWorkspace | undefined>; __reads?: number};
const feedWindow = window as FeedWindow;
function SelectedMac({host}: {host: string}) {
  useRemoteWorkroomActivity({enabled: true, looking: true, host, name: id => `세션 ${id}`,
    request: async () => { feedWindow.__reads = (feedWindow.__reads ?? 0) + 1; return {activity: feedWindow.__activity?.[host] ?? []} as never; }});
  return null;
}
const browserRequest = (async (body: {operation: string; workspaceId?: string}) => {
  const workspace = Object.values(feedWindow.__workspaces ?? {}).find(item => item?.id === body.workspaceId);
  return {success: true, ...(body.operation === 'status' && workspace ? {workspace} : {})};
}) as unknown as WorkroomBrowserRequester;
function Feeds() {
  const [host, setHost] = React.useState(''), [session, setSession] = React.useState('');
  React.useEffect(() => { Object.assign(window, {setFeedHost: setHost, setFeedSession: setSession}); }, []);
  return <>
    {host && <SelectedMac host={host}/>}
    {session && <WorkroomBrowserFrame key={session} sessionId={session} targetId="target-1" visible onDraft={() => {}} request={browserRequest}
      onWaitingChange={(id, waiting, read) => feeds.feedBrowserFrameWait(id, waiting, read, `세션 ${id}`)}><div data-testid="feed-terminal">{session}</div></WorkroomBrowserFrame>}
  </>;
}
function Root() {
  useDeviceNotifySurface(surface, macLocal);
  return <main style={{padding: 16, maxWidth: 520, background: 'var(--bg)', minHeight: '100vh'}}>
    <DeviceNotifyCards holdMs={Number(params.get('hold') || 12_000)}/>
    {params.get('feeds') === '1' && <Feeds/>}
    <DeviceNotifySettings surface={surface} local={macLocal} nativeApp={params.get('native') === '1'}/>
  </main>;
}
Object.assign(window, {deviceNotify: runtime, deviceNotifyFeeds: feeds, acknowledgeRemoteActivity, rememberBrowserWorkspace: rememberWorkroomBrowserWorkspaceForTest});
createRoot(document.getElementById('root')!).render(<Root/>);
