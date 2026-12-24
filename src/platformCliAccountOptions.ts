import type {PlatformCliAccount,PlatformCliProvider} from './platformCliProtocol';

/** Keep credential sources intact; collapse only the duplicate GitHub login in a picker. */
export function platformCliAccountOptions(accounts:PlatformCliAccount[],provider:PlatformCliProvider,selectedId:string):PlatformCliAccount[] {
  const available=accounts.filter(a=>a.provider===provider&&(a.state==='ready'||a.source==='default'));
  if(provider!=='github')return available;
  const login=(a:PlatformCliAccount)=>a.identity?.trim().toLowerCase();
  const managed=available.filter(a=>a.source!=='default'&&a.source!=='native'&&login(a));
  const selectedNative=available.find(a=>a.source==='native'&&a.id===selectedId);
  return available.filter(a=>{
    // A saved native binding must keep its exact credential source until the user changes it.
    if(a.source==='native')return a.id===selectedId||!managed.some(m=>login(m)===login(a));
    if(a.source==='default')return true;
    return !selectedNative||!login(selectedNative)||login(a)!==login(selectedNative);
  });
}

/**
 * What choosing an account in the 「이 Mac」 row did. gh·supabase·vercel switch this Mac's own login. gws has no login to
 * switch: the choice is AgentsToZ's device default, which only the gws commands AgentsToZ itself runs follow
 * (`agentstoz-use-mcp cli`, connection checks). A gws typed in a terminal or Workroom goes through the shim, which uses
 * the project's own account or runs gws untouched — so this must not claim the whole Mac.
 */
export function platformCliMacChoiceNote(provider:PlatformCliProvider,who:string|null|undefined,ko:boolean):string {
  if(provider==='google-workspace')return ko?`✓ 아젠투지가 실행하는 gws 명령이 ${who??'선택한 계정'}을(를) 씁니다.`:`✓ gws commands run by AgentsToZ now use ${who??'the selected account'}.`;
  return ko?`✓ 이 Mac 전체가 ${who??'선택한 계정'}을(를) 씁니다.`:`✓ This Mac now uses ${who??'the selected account'}.`;
}
/** The standing line under the gws row: where that choice applies, and where it does not. */
export function platformCliGwsScopeNote(ko:boolean):string {
  return ko?'gws는 계정 전환 기능이 없어 아젠투지가 실행하는 gws 명령에만 적용됩니다. 터미널·워크룸에 직접 친 gws는 프로젝트가 고른 계정, 없으면 gws 자체 로그인을 씁니다.'
    :'gws has no account switching: this applies only to gws commands AgentsToZ runs. A gws typed in a terminal or Workroom uses the project’s account, else gws’s own login.';
}
