/** The Mac app's local usage route for 「알림 · 이 기기」: this Mac's Workroom push switch and its banner. One stable function. */
import {terminalLocalRequest} from './aiTerminalClient';
import {WEEKLY_USAGE_PATH} from './weeklyUsage';
import type {DeviceNotifyLocalRequest} from './DeviceNotifySettings';

export const deviceNotifyLocal: DeviceNotifyLocalRequest = body => terminalLocalRequest(WEEKLY_USAGE_PATH, body);
