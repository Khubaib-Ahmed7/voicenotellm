// Encrypts tokens before they are stored, with a key made from a secret that is not in the database.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

function secret() {
  const { KV_REST_API_TOKEN, UPSTASH_REDIS_REST_TOKEN } = process.env;
  const source = KV_REST_API_TOKEN || UPSTASH_REDIS_REST_TOKEN || 'local development';
  return Buffer.from(hkdfSync('sha256', source, '', 'voicenote-settings', 32));
}

export function encrypt(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secret(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

export function decrypt(text) {
  const bytes = Buffer.from(text, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', secret(), bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  const data = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
  return JSON.parse(data.toString());
}
