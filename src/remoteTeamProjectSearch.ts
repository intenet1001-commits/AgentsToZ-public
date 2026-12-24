type Project = { projectId: string; name: string };
type Device = { deviceId: string; endpointId: string; name: string };
type UnverifiedDevice = { name: string; platform?: string; reason: 'teams-registration-unverified' };
type DeviceDirectory = { devices: readonly Device[]; unavailableDevices?: readonly UnverifiedDevice[] };
const MAX_PEER_LOOKUPS = 8;
const nameKey = (name: string) => name.normalize('NFKC').replace(/\s+/gu, '').toLocaleLowerCase('ko-KR');

/** Inventory lookups prove registration only. Keep each receiver's authority separate
 * so an offline peer or an ambiguous name never becomes an implicit dispatch. */
export async function findProjectDevices(projectName: string, deps: {
  localProjects(): Promise<readonly Project[]>;
  directory(): Promise<DeviceDirectory>;
  projects(device: Device): Promise<readonly Project[]>;
}) {
  const query = nameKey(projectName);
  const matches = (projects: readonly Project[]) => projects.filter(row => nameKey(row.name) === query)
    .map(({projectId, name}) => ({projectId, name}));
  const [local, directory] = await Promise.allSettled([deps.localProjects(), deps.directory()]);
  const localResult = local.status === 'fulfilled'
    ? {state: 'checked' as const, projects: matches(local.value)}
    : {state: 'unavailable' as const, reason: 'local-registry-unavailable' as const};
  if (directory.status === 'rejected') return {
    projectName, local: localResult, devices: [], allChecked: false, directory: 'unavailable' as const,
  };

  const {devices, unavailableDevices = []} = directory.value;
  const toCheck = devices.slice(0, MAX_PEER_LOOKUPS);
  const results = await Promise.allSettled(toCheck.map(device => deps.projects(device)));
  const checked = results.map((result, index) => {
    const {deviceId, name} = toCheck[index]!;
    return result.status === 'fulfilled'
      ? {deviceId, name, state: 'checked' as const, projects: matches(result.value)}
      : {deviceId, name, state: 'unavailable' as const, reason: 'shared-catalog-unavailable' as const};
  });
  const pending = devices.slice(MAX_PEER_LOOKUPS).map(({deviceId, name}) => ({
    deviceId, name, state: 'unavailable' as const, reason: 'lookup-limit' as const,
  }));
  return {
    projectName, local: localResult, directory: 'checked' as const,
    devices: [...checked, ...pending, ...unavailableDevices.map(row => ({...row, state: 'unavailable' as const}))],
    allChecked: localResult.state === 'checked' && !pending.length && !unavailableDevices.length
      && checked.every(row => row.state === 'checked'),
  };
}
