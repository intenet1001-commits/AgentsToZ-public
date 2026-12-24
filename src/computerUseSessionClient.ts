import {COMPUTER_USE_SCOPE_MCP_TOOL,computerUseScopeMcpCall} from './computerUseScopeMcp';

export type ComputerUseSessionOperation = typeof COMPUTER_USE_SCOPE_MCP_TOOL.inputSchema.properties.operation.enum[number];
export type ComputerUseSessionRequest = Readonly<{
  operation: ComputerUseSessionOperation;
  device?: string;
  applicationBundleId?: string;
  grant?: string;
  epoch?: number;
  requestId?: string;
  observationId?: string;
} & Record<string,unknown>>;

/**
 * Supply the caller's existing authenticated agentstoz_use_computer_session transport.
 * The host owns grant approval, the current observation, action receipts, and retry decisions.
 */
export function createComputerUseSessionClient<Result>(
  call: (request:ComputerUseSessionRequest)=>Promise<Result>,
): (request:ComputerUseSessionRequest)=>Promise<Result> {
  return async request=>{
    computerUseScopeMcpCall(request);
    return call(request);
  };
}
