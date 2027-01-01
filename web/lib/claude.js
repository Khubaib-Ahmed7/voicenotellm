// Starting a person's own Claude Code task when they forward something.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { z } from 'zod';
import * as store from './store.js';

// Only this exact kind of address may be called, and only with this kind of token.
export const Settings = z.object({
  url: z
    .string()
    .trim()
    .regex(/^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_\w{5,100}\/fire$/),
  token: z
    .string()
    .trim()
    .regex(/^sk-ant-[\w-]{10,500}$/),
});

// Tokens are encrypted with a secret that is not in the database.
const secret = () =>
  Buffer.from(hkdfSync('sha256', process.env.WHATSAPP_APP_SECRET, '', 'claude-settings', 32));

function encrypt(text) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secret(), iv);
  const data = Buffer.concat([cipher.update(text), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

function decrypt(text) {
  const bytes = Buffer.from(text, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', secret(), bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString();
}

export const save = (box, settings) =>
  store.saveClaude(box, encrypt(JSON.stringify(settings)));

/** Starts a session and returns its web address, or null if the person has not set this up. */
export async function start(box, text) {
  const saved = await store.readClaude(box);
  if (!saved) return null;
  const { url, token } = JSON.parse(decrypt(saved));
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'experimental-cc-routine-2026-04-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text: text.slice(0, 65_000) }),
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`Claude did not start: ${response.status}`);
  await store.saveClaude(box, saved); // keeps it for another 180 days
  return (await response.json()).claude_code_session_url;
}
