import {COMMUNITY_CONTROL_FALLBACK_TEXT,communityControlFailureText,communityFailureVariant,communityStageFailureCode,type CommunityControlStage} from './communityControlFailure';
import {RemoteTeamError} from './remoteTeamHost';

/**
 * Runs one community identity step for remote Teams and, when it fails, names the gate that refused it with the same
 * code and sentence an OPS request gets (`communityControlFailure.ts`). Before this, Teams passed the native
 * component's internal message through, so a Mac whose community connection was off said only
 * "invalid component context" in the MCP tools and the Teams settings panel (2026-11-06, 3호).
 * An already-named Teams refusal keeps its own code and text.
 */
export async function remoteTeamsCommunityStep<T>(stage:CommunityControlStage,run:()=>Promise<T>):Promise<T>{
  try{return await run();}
  catch(error){
    if(error instanceof RemoteTeamError)throw error;
    const code=communityStageFailureCode(stage,error);
    throw new RemoteTeamError(code,communityControlFailureText(code,'teams',communityFailureVariant(error))??COMMUNITY_CONTROL_FALLBACK_TEXT);
  }
}
