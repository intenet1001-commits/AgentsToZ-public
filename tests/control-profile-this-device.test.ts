import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {AGENTSTOZ_USE_MCP_TOOLS} from '../agentstoz-use-mcp-server';
import {AGENTSTOZ_USE_MCP_CONTRACT_VERSION} from '../src/agentstozUseMcpVersion';
import {controlProfileThisDevice} from '../src/controlProfileThisDevice';

// 2026-11-07: 1호 asked 3호's OPS «3호 본 앱 CFBundleVersion» and got «확인 못 함» — the operating memory has no version, the
// OPS may not run commands and no tool read the installed app. get_control_profile, which every OPS calls first, now says
// which build the answering device runs.

describe('the device answering get_control_profile',()=>{
  test('reports its own build, bundle version, OS and MCP contract',()=>{
    expect(controlProfileThisDevice({build:2441,bundled:true,platform:'darwin',contract:'1.91.0'}))
      .toEqual({appBuild:2441,appVersion:'2441.0.0',platform:'darwin',mcpContract:'1.91.0',seat:null});
    expect(controlProfileThisDevice({build:2441,bundled:true,platform:'darwin',contract:'1.117.0',seat:'3호-회사'}).seat).toBe('3호-회사');
    expect(controlProfileThisDevice({build:2441,bundled:true,platform:'win32',contract:'1.91.0'}).platform).toBe('win32');
    expect(controlProfileThisDevice({build:2441,bundled:true,platform:'aix',contract:'1.91.0'}).platform).toBeNull();
  });

  test('claims no build outside the installed app or without a stamped number',()=>{
    // A development run reads the repository's base build-number.json (625), which is not a build anyone installed.
    for(const input of [{build:625,bundled:false},{build:0,bundled:true},{build:Number.NaN,bundled:true},{build:-1,bundled:true}]){
      const device=controlProfileThisDevice({...input,platform:'darwin',contract:'1.91.0'});
      expect([device.appBuild,device.appVersion]).toEqual([null,null]);
    }
  });

  test('the sidecar adds it to get-control-profile only, from the installed build, and the tool tells the AI what it is',()=>{
    const source=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
    expect(source).toContain("request.action === 'get-control-profile' ? {...controlProfileHost.profile(),thisDevice:controlProfileThisDevice({build:AGENTSTOZ_USE_MCP_BUILD_NUMBER,bundled:IS_BUNDLED_API_SIDECAR,platform:process.platform,contract:AGENTSTOZ_USE_MCP_CONTRACT_VERSION,seat:await thisDeviceSeat()})}");
    expect(source.match(/thisDevice:controlProfileThisDevice\(/g)?.length).toBe(1);
    const description=AGENTSTOZ_USE_MCP_TOOLS.find(tool=>tool.name==='agentstoz_use_get_control_profile')!.description;
    for(const words of ['thisDevice','appBuild','appVersion','platform','version','thisDevice.seat'])expect(description).toContain(words);
    // thisDevice arrived in 1.91.0; later contracts keep it.
    const [major,minor]=AGENTSTOZ_USE_MCP_CONTRACT_VERSION.split('.').map(Number) as [number,number];
    expect(major>1||major===1&&minor>=91).toBe(true);
  });
});
