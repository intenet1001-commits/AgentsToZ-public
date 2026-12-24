import {terminalLocalRequest} from './aiTerminalClient';
import {BEEPER_ENDPOINT,normalizeBeeperLocalResult,type BeeperLocalRequest,type BeeperLocalResult} from './beeperLocalProtocol';
export type BeeperTransport=(request:BeeperLocalRequest)=>Promise<BeeperLocalResult>;
export const localBeeperTransport:BeeperTransport=async request=>normalizeBeeperLocalResult(await terminalLocalRequest(BEEPER_ENDPOINT,request));
