import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {WORKROOM_SIGN_IN_FILE,workroomSignInEnabled} from './workroomBrowserSignIn';

/** The sidecar reads this Mac's choice on each sign-in request: a missing or unreadable file is off. Only the app's native
 * command writes it (src-tauri/src/workroom_sign_in.rs). */
export function readWorkroomSignInEnabled(appDataDir:string):boolean{
 try{return workroomSignInEnabled(readFileSync(join(appDataDir,WORKROOM_SIGN_IN_FILE),'utf8'));}catch{return false;}
}
