/**
 * 프로젝트·폴더 device picker words while the device list loads (TestFlight 3921 HT-05). The remembered device id is already
 * chosen from localStorage, but its row arrives with the list ~1.6 s later. Until then the screen said 「기기 선택」,
 * 「위에서 기기를 고르세요.」 and 「0개 프로젝트」 — an instruction to pick something that was already picked. While loading it now
 * shows the remembered name (stored with the choice) or one neutral line; never an instruction.
 */
export const DEVICE_LIST_LOADING = '기기 목록을 불러오는 중…';

/** The stored name belongs to the stored (last-viewed) device id. 「고정 기기」 mode opens the default device instead, and naming the
 * last-viewed one while it loads named the wrong device (HT-05 review): the name is used only for the id it was stored with. */
export function rememberedDeviceNameFor({ selectedDeviceId, storedId, storedName }: {
  selectedDeviceId: string; storedId: string; storedName: string;
}): string {
  return selectedDeviceId && storedId === selectedDeviceId ? storedName : '';
}

export function portalDevicePickerLabel({ selectedName, devicesLoaded, selectedDeviceId, rememberedName }: {
  selectedName: string | undefined; devicesLoaded: boolean; selectedDeviceId: string; rememberedName: string;
}): string {
  if (selectedName) return selectedName;
  if (devicesLoaded) return '기기 선택';
  return selectedDeviceId && rememberedName ? rememberedName : DEVICE_LIST_LOADING;
}

export function portalInventoryDeviceLine({ selected, devicesLoaded, selectedDeviceId, rememberedName, lastPushText }: {
  selected: { name: string } | undefined; devicesLoaded: boolean; selectedDeviceId: string; rememberedName: string; lastPushText: string;
}): string {
  if (selected) return `${selected.name} · ${lastPushText}`;
  if (devicesLoaded) return '위에서 기기를 고르세요.';
  return selectedDeviceId && rememberedName ? `${rememberedName} · ${DEVICE_LIST_LOADING}` : DEVICE_LIST_LOADING;
}
