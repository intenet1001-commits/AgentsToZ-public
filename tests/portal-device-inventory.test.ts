import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { buildPortalDesktopInventory, buildPortalRemoteInventory, portalDeviceNameTwins, portalDeviceTwinLine } from '../src/portalDeviceInventory';

describe('배포 포털 물리 기기 인벤토리', () => {
  test('재설치된 같은 Mac의 과거 ID 프로젝트를 현재 ID 한 장에 접는다', () => {
    const inventory = buildPortalDesktopInventory({
      devices: [
        { id: 'old-app-id', name: '최천성 MacBook Pro (로컬)', last_push_at: '2026-08-03T00:00:00Z' },
      ],
      projects: [
        { id: 'p1', device_id: 'old-app-id', device_name: '최천성 MacBook Pro (로컬)', name: '프로젝트관리' },
        { id: 'p2', device_id: 'old-memory-id', device_name: null, name: '테스트' },
      ],
      aliases: [
        { alias_device_id: 'old-app-id', canonical_device_id: 'current-id' },
        { alias_device_id: 'old-memory-id', canonical_device_id: 'current-id' },
      ],
    });
    expect(inventory).toHaveLength(1);
    expect(inventory[0]).toEqual(expect.objectContaining({
      id: 'current-id',
      name: '최천성 MacBook Pro (로컬)',
      projectCount: 2,
      projectNames: ['테스트', '프로젝트관리'],
    }));
    expect(inventory[0]!.sourceIds).toEqual(['current-id', 'old-app-id', 'old-memory-id']);
  });

  test('서로 다른 물리 기기는 이름이 비슷해도 자동 병합하지 않는다', () => {
    const inventory = buildPortalDesktopInventory({
      devices: [
        { id: 'mac-a', name: 'MacBook Pro', last_push_at: null },
        { id: 'mac-b', name: 'MacBook Pro', last_push_at: null },
      ],
      projects: [],
    });
    expect(inventory).toHaveLength(2);
  });

  test('삭제된 예전 기기의 프로젝트 이력만으로 활성 기기를 되살리지 않는다', () => {
    const inventory = buildPortalDesktopInventory({
      devices: [
        { id: 'active-mac', name: '최천성 MacBook Pro (로컬)', last_push_at: null },
      ],
      projects: [
        { id: 'active-project', device_id: 'active-mac', name: '프로젝트관리' },
        { id: 'orphan-project', device_id: 'retired-install-id', name: '과거 프로젝트' },
      ],
      workspaceRoots: [
        { device_id: 'another-retired-id', name: '과거 작업공간', path: '/old' },
      ],
    });

    expect(inventory).toHaveLength(1);
    expect(inventory[0]).toEqual(expect.objectContaining({
      id: 'active-mac',
      name: '최천성 MacBook Pro (로컬)',
      projectCount: 1,
    }));
  });
});

describe('배포 포털 원격 기기 인벤토리', () => {
  test('활성 AWS 호스트와 현재 프로젝트를 선택 목록용 한 장으로 만든다', () => {
    const inventory = buildPortalRemoteInventory({
      devices: [{
        device_id: 'aws-host', display_name: 'Hermes AWS', environment_kind: 'aws',
        last_seen_at: '2026-08-24T00:00:00Z', revoked_at: null,
      }],
      projects: [
        { device_id: 'aws-host', project_name: 'AgentsToZ_byCS', present: true },
        { device_id: 'aws-host', project_name: 'old-project', present: false },
      ],
    });
    expect(inventory).toEqual([expect.objectContaining({
      id: 'aws-host', name: 'Hermes AWS', kind: 'remote', environmentLabel: 'AWS Ubuntu',
      projectCount: 1, projectNames: ['AgentsToZ_byCS'],
    })]);
  });

  test('등록 해제된 원격 호스트는 활성 선택 목록에 되살리지 않는다', () => {
    expect(buildPortalRemoteInventory({
      devices: [{
        device_id: 'retired', display_name: 'Old AWS', environment_kind: 'aws',
        last_seen_at: null, revoked_at: '2026-08-24T00:00:00Z',
      }],
      projects: [{ device_id: 'retired', project_name: 'history', present: true }],
    })).toEqual([]);
  });
});

test('포털은 별칭 그룹 전체의 프로젝트를 조회하고 기기 카드에 프로젝트 정보를 표시한다', () => {
  const portal = readFileSync(new URL('../src/portal-main.tsx', import.meta.url), 'utf8');
  expect(portal).toContain('buildPortalDesktopInventory');
  expect(portal).toContain('buildPortalRemoteInventory');
  expect(portal).toContain(".in('device_id', deviceIds)");
  expect(portal).toContain(".from('portmgr_remote_device_projects')");
  expect(portal).toContain('프로젝트 {d.projectCount}개');
});

// 2026-12-12 감사(A-3·A-9): 「아젠투지2호」와 「아젠투지 2호」가 한 기기처럼, 또는 두 기기처럼 읽혔다. 이름은 신원이 아니다.
describe('이름이 같은 기기 카드', () => {
  test('띄어쓰기·대소문자·전각만 다른 이름은 같은 이름으로 표시하되, 카드는 합치지 않는다', () => {
    const inventory = buildPortalDesktopInventory({
      devices: [
        { id: 'aaaa1111-mac', name: '아젠투지2호', last_push_at: '2026-12-12T03:00:00Z' },
        { id: 'bbbb2222-win', name: '아젠투지 2호', last_push_at: '2026-12-12T02:00:00Z' },
        { id: 'cccc3333-mac', name: '아젠투지 3호', last_push_at: '2026-12-12T01:00:00Z' },
        { id: 'dddd4444-mac', name: 'ＭａｃＢｏｏｋ　Ｐｒｏ', last_push_at: null },
        { id: 'eeee5555-mac', name: 'macbook pro', last_push_at: null },
      ],
      projects: [],
    });
    expect(inventory).toHaveLength(5);
    const twins = portalDeviceNameTwins(inventory);
    expect(twins.get('aaaa1111-mac')).toEqual(['아젠투지 2호']);
    expect(twins.get('bbbb2222-win')).toEqual(['아젠투지2호']);
    expect(twins.has('cccc3333-mac')).toBe(false);
    expect(twins.get('dddd4444-mac')).toEqual(['macbook pro']);
    // 저장된 이름은 적힌 그대로다.
    expect(inventory.map(item => item.name)).toContain('ＭａｃＢｏｏｋ　Ｐｒｏ');
    expect(portalDeviceTwinLine('aaaa1111-mac', twins.get('aaaa1111-mac')!)).toBe('이름이 같은 기기 2대 · 구분 aaaa1111');
  });

  test('이름이 없는 카드와 혼자인 이름에는 표시가 없다', () => {
    expect(portalDeviceNameTwins([{ id: 'a', name: null }, { id: 'b', name: '  ' }, { id: 'c', name: '집 Mac' }]).size).toBe(0);
    expect(portalDeviceNameTwins([]).size).toBe(0);
  });

  test('포털은 두 목록에 겹친 이름을 표시하고, 이름을 정할 때 물어본 뒤 진행한다', () => {
    const portal = readFileSync(new URL('../src/portal-main.tsx', import.meta.url), 'utf8');
    expect(portal).toContain('data-testid="portal-device-name-twin"');
    expect(portal).toContain('data-testid="portal-device-picker-name-twin"');
    // 막지 않는다: 확인을 받으면 그대로 저장하고, 다른 카드의 이름은 건드리지 않는다.
    expect(portal).toContain("if (editName.trim() !== (devices.find(device => device.id === id)?.name ?? '').trim() && !nameClashAccepted(editName, id)) return;");
    expect(portal).toContain('if (!nameClashAccepted(desktopDeviceName)) return;');
    expect(portal).toContain('deviceNameClash(name, devices.filter(device => device.id !== exceptId).map(device => device.name))');
  });
});
