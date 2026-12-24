import {realpathSync} from 'node:fs';
import {isScreenViewerFingerprint} from './mobileExternalSessions';

const screenBundle = '/Applications/AgentsToZ Screen.app';
const screenExecutable = screenBundle + '/Contents/MacOS/AgentsToZScreen';
const requirement = 'identifier "com.intenet.agentstozbycs.screen" and anchor apple generic and '
  + 'certificate 1[field.1.2.840.113635.100.6.2.6] exists and '
  + 'certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "DA8QKAQ2C9"';

async function run(command:string[]):Promise<string|null> {
  const child = Bun.spawn(command, {stdout:'pipe',stderr:'ignore',signal:AbortSignal.timeout(1_500)});
  const [output,exitCode] = await Promise.all([new Response(child.stdout).text(),child.exited]);
  return exitCode===0?output.trim():null;
}

/** The proof is read from this Mac's genuine helper. Never run a supplied path or an older helper's default GUI. */
export async function readWorkroomViewerScreenFingerprint(requireWorkroomPush=false):Promise<string|null> {
  if(process.platform!=='darwin')return null;
  try {
    if(realpathSync(screenBundle)!==screenBundle||realpathSync(screenExecutable)!==screenExecutable)return null;
    if(await run(['/usr/bin/codesign','--verify','--strict','-R='+requirement,screenBundle])===null)return null;
    const capability=await run(['/usr/bin/plutil','-extract','AgentsToZWorkroomViewerFingerprint','raw',screenBundle+'/Contents/Info.plist']);
    if(capability!=='true')return null;
    if(requireWorkroomPush&&await run(['/usr/bin/plutil','-extract','AgentsToZLiveReportPush','raw',screenBundle+'/Contents/Info.plist'])!=='true'
      &&await run(['/usr/bin/plutil','-extract','AgentsToZCommunityWorkroomPush','raw',screenBundle+'/Contents/Info.plist'])!=='true')return null;
    const fingerprint=await run([screenExecutable,'--workroom-viewer-fingerprint']);
    return isScreenViewerFingerprint(fingerprint)?fingerprint:null;
  } catch {return null;}
}
