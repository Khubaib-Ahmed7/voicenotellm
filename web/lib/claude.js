// Starting a person's own Claude Code task when they forward something.
import { z } from 'zod';
import { decrypt, encrypt } from './secrets.js';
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

export const save = (box, settings) => store.saveClaude(box, encrypt(settings));

/** Starts a session and returns its web address, or null if the person has not set this up. */
export async function start(box, text) {
  const saved = await store.readClaude(box);
  if (!saved) return null;
  const { url, token } = decrypt(saved);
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
