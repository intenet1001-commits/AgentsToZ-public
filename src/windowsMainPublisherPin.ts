import { Buffer } from 'node:buffer';

export function isWindowsMainPublisherPin(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(value) &&
    Buffer.from(value, 'base64').toString('base64') === value;
}
