// Voice notes sent from the website, kept for the Claude connector to read.
import { createHash, randomInt } from 'node:crypto';
import { Redis } from '@upstash/redis';

export const MAX_NOTES = 100;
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

/**
 * Each private key has its own box of notes, named by a hash of the key, so the database does not
 * reveal anyone's link. The functions below take this name.
 */
export const boxOf = (key) => createHash('sha256').update(key).digest('hex');
const mailbox = (box) => `voicenotes:${box}`;

/** Every stored note as [id, note], newest first, including any that should be deleted. */
async function entries(box) {
  const db = database();
  const notes = db ? await db.hgetall(mailbox(box)) : memory.get(mailbox(box));
  return Object.entries(notes ?? {}).sort(([, a], [, b]) => b.at - a.at);
}

const isCurrent = ([, note], index) =>
  index < MAX_NOTES && note.at > Date.now() - KEEP_SECONDS * 1000;

/** Save a note, replacing any earlier version with the same id. */
export async function saveNote(box, id, note) {
  const db = database();
  const name = mailbox(box);
  if (db) await db.multi().hset(name, { [id]: note }).expire(name, KEEP_SECONDS).exec();
  else memory.set(name, { ...memory.get(name), [id]: note });

  const old = (await entries(box)).filter((entry, index) => !isCurrent(entry, index));
  if (old.length) await removeNotes(box, old.map(([oldId]) => oldId));
}

/** Notes from the last 7 days, newest first. */
export async function readNotes(box) {
  return (await entries(box)).filter(isCurrent).map(([, note]) => note);
}

export async function removeNotes(box, ids) {
  const db = database();
  if (db) await db.hdel(mailbox(box), ...ids);
  else ids.forEach((id) => delete memory.get(mailbox(box))?.[id]);
}

export async function removeAllNotes(box) {
  const db = database();
  // notes: is where the first version of the site kept them.
  if (db) await db.del(mailbox(box), `notes:${box}`);
  else memory.delete(mailbox(box));
}

export async function allowSend(ip) {
  const db = database();
  if (!db) return true;
  const id = `rate:${ip}:${Math.floor(Date.now() / 60_000)}`;
  const [sends] = await db.multi().incr(id).expire(id, 120).exec();
  return sends <= SENDS_PER_MINUTE;
}

// --- WhatsApp ---

const WA = 'whatsapp';
const DAY = 24 * 60 * 60;
const CODE_SECONDS = 15 * 60;
const KEEP_CONNECTION = 180 * DAY; // renewed by every message

async function put(name, value, seconds) {
  const db = database();
  if (db) await db.set(name, value, seconds && { ex: seconds });
  else memory.set(name, value);
}

async function get(name) {
  const db = database();
  return (db ? await db.get(name) : memory.get(name)) ?? null;
}

async function remove(...names) {
  const db = database();
  if (db) await db.del(...names);
  else names.forEach((name) => memory.delete(name));
}

// The owner's keys for the WhatsApp agent, already encrypted.
export const saveWhatsApp = (settings) => put(`${WA}:settings`, settings);
export const readWhatsApp = () => get(`${WA}:settings`);
export const forgetWhatsApp = () => remove(`${WA}:settings`);

// When Meta last delivered a message here, which shows the owner that the setup works.
export const saveHeard = () => put(`${WA}:heard`, Date.now());
export const readHeard = () => get(`${WA}:heard`);
export const forgetHeard = () => remove(`${WA}:heard`);

/** True only for the first caller with this name. */
export async function claim(what, seconds) {
  const db = database();
  const name = `${WA}:claim:${what}`;
  if (db) return (await db.set(name, 1, { nx: true, ex: seconds })) === 'OK';
  return !memory.has(name) && Boolean(memory.set(name, 1));
}

/** A code that connects one WhatsApp number to this box. Works once, for 15 minutes. */
export async function createCode(box) {
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // none that look alike
  const code = Array.from({ length: 10 }, () => letters[randomInt(letters.length)]).join('');
  await put(`${WA}:code:${code}`, box, CODE_SECONDS);
  return code;
}

export async function connect({ phone, phoneId }, code) {
  const name = `${WA}:code:${code}`;
  const box = await get(name);
  if (!box) return null;
  await disconnect(box);
  await remove(name);
  await touchConnection({ phone, phoneId, box, at: Date.now() });
  return box;
}

/** Saves who is connected, when they last wrote, and which number of ours they wrote to. */
export async function touchConnection(connection) {
  await put(`${WA}:phone:${connection.phone}`, connection, KEEP_CONNECTION);
  await put(`${WA}:box:${connection.box}`, connection.phone, KEEP_CONNECTION);
}

export const connectionOf = (phone) => get(`${WA}:phone:${phone}`);

export async function connectionOfBox(box) {
  const phone = await get(`${WA}:box:${box}`);
  const connection = phone && (await connectionOf(phone));
  return connection?.box === box ? connection : null;
}

export async function disconnect(box) {
  const connection = await connectionOfBox(box);
  await remove(`${WA}:box:${box}`, ...(connection ? [`${WA}:phone:${connection.phone}`] : []));
}

export const saveClaude = (box, settings) =>
  put(`${WA}:claude:${box}`, settings, KEEP_CONNECTION);

export const readClaude = (box) => get(`${WA}:claude:${box}`);

export const forgetClaude = (box) => remove(`${WA}:claude:${box}`);

// While a box is on hold, its messages are collected and Claude is not started.
export const hold = (box) => put(`${WA}:hold:${box}`, 1, KEEP_SECONDS);
export const release = (box) => remove(`${WA}:hold:${box}`);
export const isHeld = async (box) => Boolean(await get(`${WA}:hold:${box}`));

/** Remembers what the agent said, so that a reply to it makes sense later. */
export const saveSent = (id, box, text) => put(`${WA}:sent:${id}`, { box, text }, KEEP_SECONDS);

export async function readSent(id, box) {
  const sent = await get(`${WA}:sent:${id}`);
  return sent?.box === box ? sent.text : null;
}

export async function addToBatch(box, note) {
  const db = database();
  const name = `${WA}:batch:${box}`;
  if (db) await db.multi().rpush(name, note).expire(name, KEEP_SECONDS).exec();
  else memory.set(name, [...(memory.get(name) ?? []), note]);
}

/** Takes every waiting note at once, so that only one caller gets them. */
export async function takeBatch(box) {
  const db = database();
  const name = `${WA}:batch:${box}`;
  if (db) return (await db.multi().lrange(name, 0, -1).del(name).exec())[0];
  const batch = memory.get(name) ?? [];
  memory.delete(name);
  return batch;
}

/** Adds to a total that starts again each month, and returns it. */
export async function countThisMonth(who, amount) {
  const db = database();
  const name = `${WA}:count:${new Date().toISOString().slice(0, 7)}:${who}`;
  if (db) return (await db.multi().incrby(name, amount).expire(name, 32 * DAY).exec())[0];
  memory.set(name, (memory.get(name) ?? 0) + amount);
  return memory.get(name);
}
