/**
 * journey ④ on the page: a tapped Workroom notice opens exactly that session, cold or warm (contract §6). Runs only when
 * the iPhone app's `agentstozWorkroomPush` bridge is present at mount — without it (an older app, LAN, a plain browser) no
 * probe, no listener, no `ready`, nothing. The logic lives in src/workroomPushTapController.ts (tested without React);
 * this hook only wires it to the page's life and the wake-up event.
 */
import {useEffect, useRef, useState} from 'react';
import {WORKROOM_PUSH_WAKE_EVENT, workroomPushBridge} from './workroomPushTap';
import {
  createWorkroomPushTapController, workroomPushDirectKey, workroomPushHostsKey, workroomPushProbeKey, type WorkroomPushTapDeps,
} from './workroomPushTapController';

export type {WorkroomPushHostView, WorkroomPushTapDeps} from './workroomPushTapController';

export function useWorkroomPushTaps<S extends {id: string}>(deps: WorkroomPushTapDeps<S>): boolean {
  const depsRef = useRef(deps); depsRef.current = deps;
  const [controller] = useState(() => {
    const bridge = workroomPushBridge();
    return bridge ? createWorkroomPushTapController<S>(bridge, () => depsRef.current) : null;
  });
  // Strings, never array identity: a render that only rebuilt the arrays starts nothing.
  const probeKey = controller ? workroomPushProbeKey(deps.hosts) : '';
  const hostsKey = controller ? workroomPushHostsKey(deps.hosts) : '';
  const directKey = controller ? workroomPushDirectKey(deps.direct) : '';

  useEffect(() => {
    if (!controller) return;
    controller.start();
    const wake = () => { void controller.pull(); };
    window.addEventListener(WORKROOM_PUSH_WAKE_EVENT, wake);
    void controller.pull();
    return () => { window.removeEventListener(WORKROOM_PUSH_WAKE_EVENT, wake); controller.stop(); };
  }, [controller]);
  useEffect(() => { controller?.syncProbes(); }, [controller, probeKey]);
  useEffect(() => { controller?.changed(); }, [controller, hostsKey, probeKey, directKey]);
  return !!controller;
}
