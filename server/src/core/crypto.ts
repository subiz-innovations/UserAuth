import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';

const key = Buffer.from(config.MASTER_KEY, 'base64');

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

/** AES-256-GCM. `context` binds the value to its row, so a ciphertext cannot be moved to another user. */
export function encrypt(plain: string, context: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(context));
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url')}`;
}

export function decrypt(value: string, context: string): string {
  const [version, data] = value.split('.');
  if (version !== 'v1' || !data) throw new Error('Unknown ciphertext version');
  const buf = Buffer.from(data, 'base64url');
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12)).setAAD(Buffer.from(context));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
}

const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
/** 16 characters from a 30-letter alphabet: about 78 bits, so a fast hash is enough to store it. */
export function recoveryCode(): string {
  const chars = Array.from({ length: 16 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return chars.match(/.{4}/g)!.join('-');
}
export const normaliseRecoveryCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
