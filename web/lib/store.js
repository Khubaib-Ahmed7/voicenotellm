// Voice notes sent from the website, kept for the Claude connector to read.
import { createHash } from 'node:crypto';
import { Redis } from '@upstash/redis';

export const MAX_NOTES = 20;
const KEEP_SECONDS = 7 * 24 * 60 * 60;
const SENDS_PER_MINUTE = 60;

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
const hash = (key) => createHash('sha256').update(key).digest('hex');
const mailbox = (key) => `voicenotes:${hash(key)}`;

/** Every stored note as [id, note], newest first, including any that should be deleted. */
async function entries(key) {
  const db = database();
  const notes = db ? await db.hgetall(mailbox(key)) : memory.get(mailbox(key));
  return Object.entries(notes ?? {}).sort(([, a], [, b]) => b.at - a.at);
}

const isCurrent = ([, note], index) =>
  index < MAX_NOTES && note.at > Date.now() - KEEP_SECONDS * 1000;

/** Save a note, replacing any earlier version with the same id. */
export async function saveNote(key, id, note) {
  const db = database();
  const box = mailbox(key);
  if (db) await db.multi().hset(box, { [id]: note }).expire(box, KEEP_SECONDS).exec();
  else memory.set(box, { ...memory.get(box), [id]: note });

  const old = (await entries(key)).filter((entry, index) => !isCurrent(entry, index));
  if (old.length) await removeNotes(key, old.map(([oldId]) => oldId));
}

/** Notes from the last 7 days, newest first. */
export async function readNotes(key) {
  return (await entries(key)).filter(isCurrent).map(([, note]) => note);
}

export async function removeNotes(key, ids) {
  const db = database();
  if (db) await db.hdel(mailbox(key), ...ids);
  else ids.forEach((id) => delete memory.get(mailbox(key))?.[id]);
}

export async function removeAllNotes(key) {
  const db = database();
  // notes: is where the first version of the site kept them.
  if (db) await db.del(mailbox(key), `notes:${hash(key)}`);
  else memory.delete(mailbox(key));
}

export async function allowSend(ip) {
  const db = database();
  if (!db) return true;
  const id = `rate:${ip}:${Math.floor(Date.now() / 60_000)}`;
  const [sends] = await db.multi().incr(id).expire(id, 120).exec();
  return sends <= SENDS_PER_MINUTE;
}

// --- Forwarded WhatsApp messages ---

const WA = 'whatsapp';
const DAY = 24 * 60 * 60;

/** False if this message was already received. WhatsApp sometimes delivers one twice. */
export async function claimMessage(id) {
  const db = database();
  const name = `${WA}:seen:${id}`;
  if (db) return (await db.set(name, 1, { nx: true, ex: 8 * DAY })) === 'OK';
  return !memory.has(name) && Boolean(memory.set(name, 1));
}

/** Remembers when the last message came, and which WhatsApp number replies. */
export async function noteArrival(phoneId) {
  const arrival = { phoneId, at: Date.now() };
  const db = database();
  if (db) await db.set(`${WA}:arrival`, arrival);
  else memory.set(`${WA}:arrival`, arrival);
}

export async function lastArrival() {
  const db = database();
  return db ? db.get(`${WA}:arrival`) : memory.get(`${WA}:arrival`);
}

export async function addToBatch(note) {
  const db = database();
  const name = `${WA}:batch`;
  if (db) await db.multi().rpush(name, note).expire(name, DAY).exec();
  else memory.set(name, [...(memory.get(name) ?? []), note]);
}

/** Takes every waiting note at once, so that only one caller gets them. */
export async function takeBatch() {
  const db = database();
  const name = `${WA}:batch`;
  if (db) return (await db.multi().lrange(name, 0, -1).del(name).exec())[0];
  const batch = memory.get(name) ?? [];
  memory.delete(name);
  return batch;
}

/** Adds to this month's total of transcribed seconds and returns it. */
export async function countSeconds(seconds) {
  const db = database();
  const name = `${WA}:seconds:${new Date().toISOString().slice(0, 7)}`;
  if (db) return (await db.multi().incrby(name, seconds).expire(name, 32 * DAY).exec())[0];
  memory.set(name, (memory.get(name) ?? 0) + seconds);
  return memory.get(name);
}
