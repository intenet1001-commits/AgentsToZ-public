import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {DEFAULT_DEVICE_NAME,DEVICE_NAME_MAX_LENGTH} from '../src/deviceName';

// 2026-11-07: a Mac registered into the community under its macOS computer name whenever the Viewer's name field was left
// empty, so the phone listed three identical «… MacBook Pro» rows instead of 1·2·3호. The Viewer now offers the name the
// person gave the Mac in AgentsToZ (portal.json deviceName) first. The Swift reader mirrors validateDeviceName; these
// checks keep the two sides from drifting apart.

const root=join(import.meta.dir,'..');
const read=(path:string)=>readFileSync(join(root,path),'utf8');

describe('the community registration name on a Mac',()=>{
  test('the Swift reader uses the app\'s own placeholder and length rule',()=>{
    const swift=read('native/screen-control/Sources/ScreenControlCore/AgentsToZDeviceName.swift');
    expect(swift).toContain(`static let appPlaceholder = "${DEFAULT_DEVICE_NAME}"`);
    expect(swift).toContain(`static let maximumLength = ${DEVICE_NAME_MAX_LENGTH}`);
    expect(swift).toContain('com.portmanager.portmanager/portal.json');
    expect(swift).toContain('root["deviceName"]');
  });

  test('the Viewer offers that name before the macOS name, and only for a new registration',()=>{
    const account=read('native/screen-control/Sources/AgentsToZViewer/ViewerCommunityAccount.swift');
    expect(account).toContain('var suggestedName: @MainActor () -> String? = { AgentsToZDeviceName.current() }');
    expect(account).toContain('let name = chosen.isEmpty ? (suggestedName() ?? identity.name) : chosen');
    // An existing registration keeps the name it was registered with.
    expect(account).toContain('displayName = account.displayName ?? identity.name');
    const sheet=read('native/screen-control/Sources/AgentsToZViewer/ViewerCommunitySheet.swift');
    expect(sheet).toContain('if let suggested = account.suggestedName() { nameField.stringValue = suggested }');
  });

  test('Screen and Mac pairing name this Mac the same way, so the phone does not list the computer name',()=>{
    // 1호 iPad (2026-11-07) listed 1호 as «최천성’s MacBook Pro» from the QR invite, not 「아젠투지 1호」.
    const service=read('native/screen-control/Sources/ScreenHost/ScreenService.swift');
    expect(service).toContain('AgentsToZDeviceName.preferred(over: SCDynamicStoreCopyComputerName(nil, nil) as String?)');
    expect(service).toContain('macName: Self.macName');
    expect(read('native/screen-control/Sources/ScreenHost/ScreenCommunityBroker.swift')).toContain('let name = AgentsToZDeviceName.preferred(over: Host.current().localizedName)');
    expect(read('native/screen-control/Sources/AgentsToZViewer/PairingSheet.swift')).toContain('static func name() -> String { AgentsToZDeviceName.preferred(over: Host.current().localizedName) }');
    for(const path of ['native/screen-control/Sources/ScreenHost/ScreenService.swift','native/screen-control/Sources/ScreenHost/ScreenCommunityBroker.swift',
      'native/screen-control/Sources/AgentsToZViewer/PairingSheet.swift']){
      expect(read(path)).not.toMatch(/localizedName\)?\s*\?\?\s*"Mac"|localizedName\.flatMap/);
    }
  });

  test('the native checks run with the screen-control suite',()=>{
    expect(read('scripts/check-screen-control.ts')).toContain('|AgentsToZDeviceNameChecks|');
    expect(read('native/screen-control/Tests/ScreenControlCoreTests/ViewerCommunityChecks.swift')).toContain('final class AgentsToZDeviceNameChecks: XCTestCase');
  });
});
