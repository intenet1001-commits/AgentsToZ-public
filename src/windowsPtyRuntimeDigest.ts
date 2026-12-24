import {createHash} from 'node:crypto';
import {lstatSync, readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

const MAX_ENTRIES = 512;
const MAX_BYTES = 16 * 1024 * 1024;

/** Identifies the staged ConPTY runtime independently of the path it is copied to. */
export function windowsPtyRuntimeDigest(root: string): string {
  const inventory: Array<[path: string, digest?: string]> = [];
  let totalBytes = 0;

  function read(path: string, relative: string) {
    if (inventory.length >= MAX_ENTRIES) throw Error('Windows PTY runtime has too many entries');
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      inventory.push([relative + '/']);
      for (const name of readdirSync(path).sort()) read(join(path, name), relative ? relative + '/' + name : name);
      return;
    }
    if (!stat.isFile() || stat.nlink !== 1) throw Error('Windows PTY runtime entry is not a plain file');
    totalBytes += stat.size;
    if (totalBytes > MAX_BYTES) throw Error('Windows PTY runtime exceeds the size limit');
    const bytes = readFileSync(path);
    if (bytes.byteLength !== stat.size) throw Error('Windows PTY runtime entry changed during verification');
    inventory.push([relative, createHash('sha256').update(bytes).digest('hex')]);
  }

  if (!lstatSync(root).isDirectory()) throw Error('Windows PTY runtime is not a directory');
  read(root, '');
  return createHash('sha256').update('agentstoz-windows-pty-runtime-v1\0').update(JSON.stringify(inventory)).digest('hex');
}
