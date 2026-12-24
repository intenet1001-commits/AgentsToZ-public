import {EXTERNAL_AI_MESSAGES,type ExternalAiErrorCode} from './protocol';

/** Every refusal carries a closed code and a fixed Korean message; never an argument, a path or a key. */
export class ExternalAiRequestError extends Error {
  constructor(readonly code:ExternalAiErrorCode,message:string=EXTERNAL_AI_MESSAGES[code],readonly status:number=409){super(message);}
}
export const externalAiError=(code:ExternalAiErrorCode,status=409,message?:string)=>new ExternalAiRequestError(code,message??EXTERNAL_AI_MESSAGES[code],status);
