// Transcripts sent from the website, kept for the Claude connector to read.
import { createHash } from 'node:crypto';
import { Redis } from '@upstash/redis';

export const MAX_NOTES = 20;
export const KEEP_SECONDS = 7 * 24 * 60 * 60;
const SENDS_PER_MINUTE = 30;

export class NotConfigured extends Error {}

const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const redis = url && token ? new Redis({ url, token }) : null;
const memory = new Map(); // local development only

function database() {
  // On Vercel, memory is not shared between requests, so notes would silently vanish.
  if (!redis && process.env.VERCEL) throw new NotConfigured();
  return redis;
}

export const isKey = (key) => typeof key === 'string' && /^[A-Za-z0-9_-]{32}$/.test(key);

// Only a hash of the private key is stored, so the database does not reveal anyone's link.
const notesKey = (key) => `notes:${createHash('sha256').update(key).digest('hex')}`;

export async function addNote(key, note) {
  const db = database();
  const id = notesKey(key);
  if (!db) {
    memory.set(id, [note, ...(memory.get(id) ?? [])].slice(0, MAX_NOTES));
    return;
  }
  await db.multi().lpush(id, note).ltrim(id, 0, MAX_NOTES - 1).expire(id, KEEP_SECONDS).exec();
}

/** The newest `count` notes, oldest first. */
export async function readNotes(key, count) {
  const db = database();
  const id = notesKey(key);
  const notes = db ? await db.lrange(id, 0, count - 1) : (memory.get(id) ?? []).slice(0, count);
  return notes.reverse();
}

export async function deleteNotes(key) {
  const db = database();
  if (db) await db.del(notesKey(key));
  else memory.delete(notesKey(key));
}

export async function allowSend(ip) {
  const db = database();
  if (!db) return true;
  const id = `rate:${ip}:${Math.floor(Date.now() / 60_000)}`;
  const [sends] = await db.multi().incr(id).expire(id, 120).exec();
  return sends <= SENDS_PER_MINUTE;
}
