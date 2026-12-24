import React from 'react';
import {createRoot} from 'react-dom/client';
import {DockDelegatedPhoneVoice} from '../../../src/components/DockDelegatedPhoneVoice';
import {AgentsToZVoiceDock} from '../../../src/components/AgentsToZVoiceDock';
import {simulatedPhoneDriver,type PhoneDemoScenario} from '../../../src/delegatedPhoneSimulation';
import type {VoiceTransport} from '../../../src/voiceSessionClient';
import {DeviceNotifyCards,useDeviceNotifySurface} from '../../../src/DeviceNotifySettings';
import '../../../src/index.css';
import '../../../src/VoicePopoutApp.css';

const params=new URLSearchParams(location.search);
const scenario=(params.get('scenario')??'success') as PhoneDemoScenario;
const driver=simulatedPhoneDriver(scenario),f={dials:0,normal:0,capture:0,sockets:0};
Object.assign(window,{phoneFixture:f});
const cloneForm=params.has('clone-form');
if(cloneForm){
  window.AudioContext=class {
    sampleRate=16_000;
    destination={};
    async resume(){}
    async close(){}
    createMediaStreamSource(){return {connect(){},disconnect(){}};}
    createGain(){return {gain:{value:0},connect(){},disconnect(){}};}
    createScriptProcessor(){
      const node={onaudioprocess:null as null|((event:unknown)=>void),connect(){},disconnect(){}};
      queueMicrotask(()=>{for(let i=0;i<8;i++)node.onaudioprocess?.({inputBuffer:{getChannelData:()=>new Float32Array(2048)}});});
      return node;
    }
  } as unknown as typeof AudioContext;
}
Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia(){f.capture++;if(cloneForm)return Promise.resolve({getTracks:()=>[{stop(){}}]});throw Error('fixture must not capture');}}});
window.WebSocket=class{constructor(){f.sockets++;throw Error('fixture must not connect');}} as unknown as typeof WebSocket;
const transport:VoiceTransport=async()=>{f.normal++;return {configured:false};};
// As VoicePopoutApp: the Mac surface (no local banner route here) with the pop-out's own card region (「알림 · 이 기기」).
function PopoutCards(){useDeviceNotifySurface('mac');return <DeviceNotifyCards placement="popout"/>;}
createRoot(document.getElementById('root')!).render(<React.StrictMode>
  <main className="voice-popout"><div className="voice-popout__content">
    <PopoutCards/>
    {cloneForm?<DockDelegatedPhoneVoice registered={false} request={async body=>{
      if(body.action==='clone.workspace-project')return {projectId:'test-project-123'};
      if(body.action==='clone.check')return {reachable:true};
      Object.assign(window,{cloneRequest:{action:body.action,project:body.project}});throw Error('fixture request');
    }} onChange={()=>{}}/>:<AgentsToZVoiceDock transport={transport} remote={params.has('remote')} phonePilot={params.has('pilot')} phonePrototype phoneDemoDriver={{
      ...driver,dial(...args){f.dials++;return driver.dial(...args);},
    }}/>}
  </div></main>
</React.StrictMode>);
