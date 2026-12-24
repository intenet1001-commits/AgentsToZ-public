import {createRoot} from 'react-dom/client';
import {HelpdeskPanel} from '../../../src/HelpdeskPanel';
import SetupWizard from '../../../src/SetupWizard';
const helpdesk=async(body:Record<string,unknown>)=>{const r=await fetch('/helpdesk',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw Error(data.error);return data;};
const setup=async(body:Record<string,unknown>)=>{const r=await fetch('/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:r.status,body:await r.json()};};
const codex=async()=>({status:200,body:{success:true,receipt:null,supported:true,browserReady:false}});
const tailscaleStatus=async()=>{const r=await fetch('/tailscale-status');if(!r.ok)throw Error('Tailscale unavailable');return r.json();};
const root = createRoot(document.getElementById('root')!);
function renderHelpdesk(firstRun: boolean) {
  root.render(<HelpdeskPanel standalone firstRun={firstRun} localProjects={firstRun?[]:[{id:'project-one',name:'Workspace QA'}]} transport={helpdesk} setupTransport={setup}
    codexLoginTransport={codex} tailscaleStatusCheck={tailscaleStatus} onClose={()=>{}}
    onStartLocalProject={()=>{document.getElementById('destination')!.textContent='앱 화면: 기존 폴더 등록';}}
    onAction={action=>{
      if (action === 'web-portal') {
        root.render(<SetupWizard initialPage="portal" hasExistingDevice onSkip={()=>renderHelpdesk(false)}
          onComplete={()=>{throw Error('An optional web portal cannot rewrite local configuration.');}}/>);
        return;
      }
      document.getElementById('destination')!.textContent='앱 화면: '+action;
    }}/>);
}
renderHelpdesk(new URLSearchParams(location.search).has('first-run'));
