// The WhatsApp agent: forwarded messages in, Claude at work, answers back.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import * as store from './store.js';

const GRAPH = 'https://graph.facebook.com/v23.0';
const DAY = 24 * 60 * 60;
const LONGEST_NOTE = 180; // seconds. Vercel stops the function after 300.
const TIME_LIMIT = 270_000;
const SECONDS_PER_MONTH = 180 * 60; // stays inside Vercel's free 4 hours of processor time
const SECONDS_PER_PERSON = 45 * 60;
const QUIET = Number(process.env.VOICENOTE_QUIET_MS ?? 15_000);

/** Read each time, so a missing setting only affects WhatsApp. */
function config() {
  const env = process.env;
  return {
    token: env.WHATSAPP_TOKEN,
    appSecret: env.WHATSAPP_APP_SECRET,
    verifyToken: env.WHATSAPP_VERIFY_TOKEN,
    agentNumber: phoneNumber(env.WHATSAPP_AGENT_NUMBER),
    // The site owner can also have Claude started for them. Nobody else can use that.
    owner: phoneNumber(env.WHATSAPP_MY_NUMBER),
    claudeUrl: env.CLAUDE_FIRE_URL,
    claudeToken: env.CLAUDE_FIRE_TOKEN,
  };
}

/** Digits with the country code. Numbers written as 03xx… are taken to be from Pakistan. */
function phoneNumber(text = '') {
  return text.replace(/\D/g, '').replace(/^00/, '').replace(/^0/, '92');
}

export const isReady = () => {
  const { token, appSecret, verifyToken, agentNumber } = config();
  return Boolean(token && appSecret && verifyToken && agentNumber);
};

export const isVerifyToken = (word) => Boolean(word) && word === config().verifyToken;

/** Opens WhatsApp with the connecting message already typed. */
export const connectLink = (code) =>
  `https://wa.me/${config().agentNumber}?text=${encodeURIComponent(`connect ${code}`)}`;

export function isSignedByMeta(body, signature) {
  const expected = createHmac('sha256', config().appSecret).update(body).digest();
  const given = Buffer.from(signature?.replace(/^sha256=/, '') ?? '', 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const authorization = () => ({ Authorization: `Bearer ${config().token}` });

export async function sendTo({ phone, phoneId }, text) {
  const response = await fetch(`${GRAPH}/${phoneId}/messages`, {
    method: 'POST',
    headers: { ...authorization(), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: phone,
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

export function messagesIn(payload) {
  const values = (payload.entry ?? []).flatMap((e) => e.changes ?? []).map((c) => c.value ?? {});
  return values.flatMap(({ messages = [], metadata }) =>
    messages.map((message) => ({ ...message, phoneId: metadata.phone_number_id })),
  );
}

/** Starts a Claude Code session with the notes and returns its web address. */
async function startClaude(phone, notes) {
  const { owner, claudeUrl, claudeToken } = config();
  if (phone !== owner || !claudeUrl || !claudeToken) return null;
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

async function readVoiceNote(message, box, { decode, transcribe }) {
  const deadline = Date.now() + TIME_LIMIT;
  const samples = await decode(await download(message.audio.id));
  const seconds = Math.ceil(samples.length / 16_000);
  if (seconds > LONGEST_NOTE) {
    return { problem: 'That note is over 3 minutes, which is too long for me. Use the website for it.' };
  }
  if ((await store.countThisMonth(box, seconds)) > SECONDS_PER_PERSON) {
    return { problem: 'You have used your 45 free minutes this month. The website has no limit.' };
  }
  if ((await store.countThisMonth('everyone', seconds)) > SECONDS_PER_MONTH) {
    return { problem: 'I have used up this month’s free time. The website still works.' };
  }
  const text = await transcribe(samples, deadline);
  return text ? { text, seconds } : { problem: 'I couldn’t hear anyone speaking in that note.' };
}

/** Handle one message. `speech` has decode() and transcribe(); `site` is the website's address. */
export async function handleMessage(message, speech, site) {
  // WhatsApp sometimes delivers a message twice.
  if (!(await store.claim(`message:${message.id}`, 8 * DAY))) return;
  const sender = { phone: message.from, phoneId: message.phoneId };
  const words = message.type === 'text' ? message.text.body.trim() : '';

  const code = words.match(/^connect ([A-Z0-9]{10})$/i)?.[1].toUpperCase();
  if (code) {
    const guesses = await store.countThisMonth(`codes:${sender.phone}`, 1);
    const connected = guesses <= 50 && (await store.connect(sender.phone, code));
    await sendTo(
      sender,
      connected
        ? 'Connected. Forward me a voice note or a text, then type "read" in Claude. ' +
            'Send "disconnect" to stop.'
        : `That code has expired. Get a new one at ${site}`,
    );
    return;
  }

  const connection = await store.connectionOf(sender.phone);
  if (!connection) {
    // Once a day is enough, because replies to strangers are not free forever.
    if (await store.claim(`greeting:${sender.phone}`, DAY)) {
      await sendTo(sender, `To use me, open ${site} and tap "Connect WhatsApp".`);
    }
    return;
  }
  const { box } = connection;
  if (/^disconnect$/i.test(words)) {
    await store.disconnect(box);
    await sendTo(sender, 'Disconnected. Your sent notes are deleted within 7 days.');
    return;
  }

  await store.touchConnection({ ...sender, box, at: Date.now() });
  await readMessage(message, sender, box, speech);
}

async function readMessage(message, sender, box, speech) {
  const id = createHash('sha256').update(message.id).digest('hex').slice(0, 32);
  const at = Date.now();

  if (message.type === 'text') {
    const note = { name: 'WhatsApp text', seconds: 0, at, text: message.text.body };
    await store.saveNote(box, id, note);
    await store.addToBatch(box, note);
  } else if (message.type === 'audio') {
    const note = { name: 'WhatsApp voice note', seconds: 0, at };
    await store.saveNote(box, id, { ...note, text: null, until: at + 300_000 });
    const { problem, ...result } = await readVoiceNote(message, box, speech).catch((error) => {
      console.error(error);
      return { problem: 'That didn’t work. Please forward the note again.' };
    });
    if (problem) {
      await store.removeNotes(box, [id]);
      await sendTo(sender, problem);
    } else {
      await store.saveNote(box, id, { ...note, ...result });
      await store.addToBatch(box, { ...note, ...result });
    }
  } else {
    await sendTo(sender, 'I can read voice notes and text messages only.');
    return;
  }
  await finishBatch(sender, box);
}

/** Messages forwarded together go to Claude together, once all of them are ready. */
async function finishBatch(sender, box) {
  for (;;) {
    const connection = await store.connectionOf(sender.phone);
    const wait = (connection?.at ?? 0) + QUIET - Date.now();
    if (wait <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  const waiting = (await store.readNotes(box)).some((n) => n.text === null && n.until > Date.now());
  if (waiting) return; // whichever note finishes last carries on from here

  const notes = (await store.takeBatch(box)).sort((a, b) => a.at - b.at);
  if (!notes.length) return;
  let next = 'Ready. Type "read" in Claude.';
  try {
    const session = await startClaude(sender.phone, notes);
    if (session) next = `Claude is working on it: ${session}`;
  } catch (error) {
    console.error(error);
    next = 'Claude could not be started. Type "read" in Claude instead.';
  }
  const heard = notes.filter((n) => n.seconds).map((n) => n.text).join('\n\n');
  await sendTo(sender, heard ? `${next}\n\nWhat I heard:\n${heard}` : next);
}
