import {basename,dirname,relative,sep} from 'node:path';

/**
 * What Hands says when the asked app already runs from another folder (src/macSetupEffects.ts `judgeRunningCopy`).
 * The installed copy exists in every one of these cases, so no sentence says it is missing, and quitting the person's
 * copy is only ever offered as the way to use the installed one instead.
 */
export type HandsRunningCopyNotice='opened-running-copy'|'opened-running-copy-behind'|'running-elsewhere'|'running-elsewhere-timeout'
  |'running-elsewhere-several'|'running-elsewhere-profile';

const shortName=(value:string)=>{
  const plain=value.replace(/[\u0000-\u001f\u007f]/g,'').trim();
  return plain.length>40?plain.slice(0,39)+'…':plain;
};

/** A short, readable place for a copy's path: 「임시 폴더(obsidian-mount)」, 「디스크 「Obsidian」」, 「다운로드 폴더」. */
export function handsAppLocation(path:string|undefined,home:string):string{
  if(!path)return '다른 위치';
  const folder=dirname(path),parent=shortName(basename(folder));
  const under=(root:string)=>folder===root||folder.startsWith(root+sep);
  const volume=/^\/Volumes\/([^/]+)/.exec(folder)?.[1];
  if(volume)return `디스크 「${shortName(volume)}」`;
  if(['/private/tmp','/tmp','/private/var/folders','/var/folders'].some(under))
    return folder==='/private/tmp'||folder==='/tmp'?'임시 폴더':`임시 폴더(${parent})`;
  for(const [name,label] of [['Downloads','다운로드 폴더'],['Desktop','데스크탑'],['Documents','문서 폴더']] as const){
    const root=home+sep+name;
    if(under(root))return folder===root?label:`${label}(${parent})`;
  }
  if(home&&under(home)){
    const inside=relative(home,folder).split(sep);
    return '~/'+(inside.length>2?'…/'+inside.slice(-2).join('/'):inside.join('/'));
  }
  const parts=folder.split(sep).filter(Boolean);
  return parts.length>2?'…/'+parts.slice(-2).map(shortName).join('/'):'/'+parts.map(shortName).join('/');
}

/** `behind`: why it was left behind (the person's app kept in front, or another AI's control). */
export function handsRunningCopyNotices(name:string,where:string,behind:string,profile?:string):Record<HandsRunningCopyNotice,string>{
  return {
    'opened-running-copy':`핸즈 · 이미 ${where}에서 켜져 있던 ${name} 앱을 앞으로 가져왔습니다. 새로 열지 않았습니다.`,
    'opened-running-copy-behind':`핸즈 · 이미 ${where}에서 켜져 있던 ${name} 앱을 그대로 썼습니다. 새로 열지 않았습니다. ${behind}`,
    'running-elsewhere':`핸즈 · ${name} 앱이 이미 ${where}에서 켜져 있는데, 그 사본의 서명이 설치된 ${name} 앱과 같은 개발자의 유효한 서명으로 확인되지 않아 손대지 않았습니다. 설치된 ${name} 앱을 쓰려면 그 사본을 닫은 뒤 다시 말해 주세요.`,
    'running-elsewhere-timeout':`핸즈 · ${name} 앱이 이미 ${where}에서 켜져 있는데, 그 사본의 서명을 제시간에 확인하지 못해 손대지 않았습니다. 잠시 뒤 다시 말해 주세요.`,
    'running-elsewhere-several':`핸즈 · ${name} 앱이 여러 곳에서 켜져 있어 어느 것을 앞으로 가져올지 정하지 못해 손대지 않았습니다. 쓸 창을 직접 앞으로 가져와 주세요.`,
    'running-elsewhere-profile':`핸즈 · ${name} 앱이 이미 ${where}에서 켜져 있어${profile?` 「${profile}」`:''} 프로필로 새로 열지 않았습니다. 켜져 있는 앱은 손대지 않았습니다.`,
  };
}
