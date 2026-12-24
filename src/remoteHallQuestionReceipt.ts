import {projectCreationIntentFingerprint} from './projectLaunchIntent';
import {isRemoteCommunityFanoutId} from './remoteCommunityAsks';

// A tab reload keeps one opaque lookup ID. A different host, QR pairing or OPS grant has its own slot.
export function hallQuestionReceiptKey(pairingKey:string,opsTargetId:string|undefined):string|null {
  if(!pairingKey||!opsTargetId)return null;
  return 'agentstoz.hallQuestion.'+projectCreationIntentFingerprint(JSON.stringify([pairingKey,opsTargetId]));
}

export function readHallQuestionReceipt(key:string|null):string|null {
  if(!key)return null;
  try{
    const id=sessionStorage.getItem(key);
    return isRemoteCommunityFanoutId(id)?id:null;
  }catch{return null;}
}

export function rememberHallQuestion(key:string|null,id:string):void {
  if(key&&isRemoteCommunityFanoutId(id))try{sessionStorage.setItem(key,id);}catch{/* The live composer still holds its request. */}
}

export function forgetHallQuestion(key:string|null,id:string):void {
  if(key)try{if(sessionStorage.getItem(key)===id)sessionStorage.removeItem(key);}catch{/* Storage may be disabled. */}
}
