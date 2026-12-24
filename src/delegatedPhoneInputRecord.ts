import {mkdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';

/** The microphone that was the system default before a Kakao call. Kept on disk so a restart still offers the restore. */
export interface SavedPhoneInput { uid: string; name: string }
const safe = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);

export function delegatedPhoneInputRecord(file: string) {
  return {
    async read(): Promise<SavedPhoneInput | undefined> {
      const text = await readFile(file,'utf8').catch(() => undefined);
      if (!text || text.length > 4096) return undefined;
      try {
        const value = JSON.parse(text) as Record<string, unknown>;
        return value && value.version === 1 && safe(value.uid,256) && safe(value.name,64) ? {uid:value.uid,name:value.name} : undefined;
      } catch { return undefined; }
    },
    async write(value?: SavedPhoneInput): Promise<void> {
      if (!value) { await rm(file,{force:true}); return; }
      await mkdir(dirname(file),{recursive:true});
      const temp = file+'.tmp';
      await writeFile(temp,JSON.stringify({version:1,uid:value.uid,name:value.name}),{mode:0o600});
      await rename(temp,file);
    },
  };
}
export type DelegatedPhoneInputRecord = ReturnType<typeof delegatedPhoneInputRecord>;
