// The WhatsApp agent: forwarded messages in, Claude at work, answers back.
import { createHmac, timingSafeEqual } from 'node:crypto';
import * as store from './store.js';

const GRAPH = 'https://graph.facebook.com/v23.0';
const LONGEST_NOTE = 180; // seconds. Vercel stops the function after 300.
const TIME_LIMIT = 270_000;
const SECONDS_PER_MONTH = 180 * 60; // stays inside Vercel's free 4 hours of processor time
const QUIET = Number(process.env.VOICENOTE_QUIET_MS ?? 15_000);

/** Read each time, so a missing setting only affects WhatsApp. */
export function config() {
  const env = process.env;
  return {
    token: env.WHATSAPP_TOKEN,
    appSecret: env.WHATSAPP_APP_SECRET,
    verifyToken: env.WHATSAPP_VERIFY_TOKEN,
    owner: phoneNumber(env.WHATSAPP_MY_NUMBER),
    key: env.VOICENOTE_LINK?.trim().match(/\/api\/mcp\/([\w-]{32})$/)?.[1],
    claudeUrl: env.CLAUDE_FIRE_URL,
    claudeToken: env.CLAUDE_FIRE_TOKEN,
  };
}

/** Digits with the country code. Numbers written as 03xx… are taken to be from Pakistan. */
function phoneNumber(text = '') {
  return text.replace(/\D/g, '').replace(/^00/, '').replace(/^0/, '92');
}

export const isReady = () => {
  const { token, appSecret, verifyToken, owner, key } = config();
  return Boolean(token && appSecret && verifyToken && owner && key);
};

export function isSignedByMeta(body, signature) {
  const expected = createHmac('sha256', config().appSecret).update(body).digest();
  const given = Buffer.from(signature?.replace(/^sha256=/, '') ?? '', 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const authorization = () => ({ Authorization: `Bearer ${config().token}` });

export async function sendToOwner(text) {
  const arrival = await store.lastArrival();
  if (!arrival) return false;
  const response = await fetch(`${GRAPH}/${arrival.phoneId}/messages`, {
    method: 'POST',
    headers: { ...authorization(), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: config().owner,
      type: 'text',
      text: { body: text.slice(0, 4096) },
    }),
  });
  if (!response.ok) console.error('WhatsApp reply failed', response.status, await response.text());
  return response.ok;
}

async function download(mediaId) {
  const media = await fetch(`${GRAPH}/${mediaId}`, { headers: authorization() });
  if (!media.ok) throw new Error(`Media lookup failed: ${media.status}`);
  const file = await fetch((await media.json()).url, { headers: authorization() });
  if (!file.ok) throw new Error(`Media download failed: ${file.status}`);
  return new Uint8Array(await file.arrayBuffer());
}

/** The owner's messages in a webhook call. Anyone else's are ignored. */
export function ownMessages(payload) {
  const values = (payload.entry ?? []).flatMap((e) => e.changes ?? []).map((c) => c.value ?? {});
  return values.flatMap(({ messages = [], metadata }) =>
    messages
      .filter((message) => message.from === config().owner)
      .map((message) => ({ ...message, phoneId: metadata.phone_number_id })),
  );
}

/** Starts a Claude Code session with the notes and returns its web address. */
async function startClaude(notes) {
  const { claudeUrl, claudeToken } = config();
  if (!claudeUrl || !claudeToken) return null;
  const response = await fetch(claudeUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${claudeToken}`,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'experimental-cc-routine-2026-04-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text: describe(notes).slice(0, 65_000) }),
  });
  if (!response.ok) throw new Error(`Claude did not start: ${response.status}`);
  return (await response.json()).claude_code_session_url;
}

const describe = (notes) => notes.map((n) => `[${n.name}]\n${n.text}`).join('\n\n');

async function readVoiceNote(message, { decode, transcribe }) {
  const deadline = Date.now() + TIME_LIMIT;
  const samples = await decode(await download(message.audio.id));
  const seconds = Math.ceil(samples.length / 16_000);
  if (seconds > LONGEST_NOTE) {
    return { problem: 'That note is over 3 minutes, which is too long for me. Use the website for it.' };
  }
  if ((await store.countSeconds(seconds)) > SECONDS_PER_MONTH) {
    return { problem: 'I have used up this month’s free time. Use the website until next month.' };
  }
  const text = await transcribe(samples, deadline);
  return text ? { text, seconds } : { problem: 'I couldn’t hear anyone speaking in that note.' };
}

/** Handle one message from the owner. `speech` has decode() and transcribe(). */
export async function handleMessage(message, speech) {
  if (!(await store.claimMessage(message.id))) return;
  await store.noteArrival(message.phoneId);
  const { key } = config();
  const id = createHmac('sha256', key).update(message.id).digest('hex').slice(0, 32);
  const at = Date.now();

  if (message.type === 'text') {
    const note = { name: 'WhatsApp text', seconds: 0, at, text: message.text.body };
    await store.saveNote(key, id, note);
    await store.addToBatch(note);
  } else if (message.type === 'audio') {
    const note = { name: 'WhatsApp voice note', seconds: 0, at };
    await store.saveNote(key, id, { ...note, text: null, until: at + 300_000 });
    const { problem, ...result } = await readVoiceNote(message, speech).catch((error) => {
      console.error(error);
      return { problem: 'That didn’t work. Please forward the note again.' };
    });
    if (problem) {
      await store.removeNotes(key, [id]);
      await sendToOwner(problem);
    } else {
      await store.saveNote(key, id, { ...note, ...result });
      await store.addToBatch({ ...note, ...result });
    }
  } else {
    await sendToOwner('I can read voice notes and text messages only.');
    return;
  }
  await finishBatch(key);
}

/** Messages forwarded together go to Claude together, once all of them are ready. */
async function finishBatch(key) {
  for (;;) {
    const wait = (await store.lastArrival()).at + QUIET - Date.now();
    if (wait <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  const waiting = (await store.readNotes(key)).some((n) => n.text === null && n.until > Date.now());
  if (waiting) return; // whichever note finishes last carries on from here

  const notes = (await store.takeBatch()).sort((a, b) => a.at - b.at);
  if (!notes.length) return;
  let next = 'Ready. Type "read" in Claude.';
  try {
    const session = await startClaude(notes);
    if (session) next = `Claude is working on it: ${session}`;
  } catch (error) {
    console.error(error);
    next = 'Claude could not be started. Type "read" in Claude instead.';
  }
  const heard = notes.filter((n) => n.seconds).map((n) => n.text).join('\n\n');
  await sendToOwner(heard ? `${next}\n\nWhat I heard:\n${heard}`.slice(0, 4096) : next);
}
