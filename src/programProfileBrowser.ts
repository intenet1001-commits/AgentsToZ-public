import {isPersonalBrowserProfile} from './browserHubSpaces';
import type {BrowserHubLayout} from './browserHubSpaces';

export type ProgramBrowserEnvironments = {primary: string; secondary: string[]};

const legacyKey = (id: string) => 'agentstoz:program-browser:' + id;
const environmentsKey = (id: string) => 'agentstoz:program-browser-environments:' + id;
const browserKey = (value: unknown): value is string => typeof value==='string'&&isPersonalBrowserProfile(value);

export function readProgramBrowserEnvironments(storage: Pick<Storage,'getItem'>, id: string): ProgramBrowserEnvironments {
  const saved = storage.getItem(environmentsKey(id));
  if (saved !== null) {
    try {
      const value = JSON.parse(saved);
      if (value && (value.primary===''||browserKey(value.primary)) && Array.isArray(value.secondary) &&
        value.secondary.length<=64 && value.secondary.every(browserKey)) {
        return {primary:value.primary,secondary:[...new Set<string>(value.secondary)].filter(key=>key!==value.primary)};
      }
    } catch { /* A damaged record has no usable environment. */ }
  }
  const primary = storage.getItem(legacyKey(id));
  return {primary:browserKey(primary)?primary:'',secondary:[]};
}

export function writeProgramBrowserEnvironments(storage: Pick<Storage,'setItem'|'removeItem'>, id: string,
  value: ProgramBrowserEnvironments, layout: Pick<BrowserHubLayout,'profiles'>) {
  const allowed = new Set(layout.profiles.map(profile=>profile.profileKey));
  if ((value.primary&&!allowed.has(value.primary)) || value.secondary.length>64 ||
    value.secondary.includes(value.primary) || new Set(value.secondary).size!==value.secondary.length ||
    value.secondary.some(key=>!allowed.has(key))) {
    throw new Error('브라우저 환경을 다시 선택해 주세요.');
  }
  storage.setItem(environmentsKey(id),JSON.stringify(value));
  // Keep the existing primary setting readable by older builds.
  if (value.primary) storage.setItem(legacyKey(id),value.primary);
  else storage.removeItem(legacyKey(id));
}
