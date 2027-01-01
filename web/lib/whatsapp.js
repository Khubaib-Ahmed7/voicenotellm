// The WhatsApp agent: forwarded messages in, Claude at work, answers back.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import * as claude from './claude.js';
import { GRAPH } from './meta.js';
import { decrypt } from './secrets.js';
import * as store from './store.js';

const DAY = 24 * 60 * 60;
const LONGEST_NOTE = 180; // seconds. Vercel stops the function after 300.
const LARGEST_AUDIO = 5_000_000;
const TIME_LIMIT = 270_000;
const SECONDS_PER_MONTH = 180 * 60; // stays inside Vercel's free 4 hours of processor time
const SECONDS_PER_PERSON = 45 * 60;
const QUIET = Number(process.env.VOICENOTE_QUIET_MS ?? 15_000);

/** What the owner saved on the setup page, or null. */
export async function settings() {
  const saved = await store.readWhatsApp();
  try {
    return saved && decrypt(saved);
  } catch {
    console.error('The saved WhatsApp keys can’t be read. Paste them again on /setup.');
    return null;
  }
}

/** Opens WhatsApp with the connecting message already typed. */
export const connectLink = ({ agentNumber }, code) =>
  `https://wa.me/${agentNumber}?text=${encodeURIComponent(`connect ${code}`)}`;

export function isSignedByMeta({ appSecret }, body, signature) {
  const expected = createHmac('sha256', appSecret).update(body).digest();
  const given = Buffer.from(signature?.replace(/^sha256=/, '') ?? '', 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function authorization() {
  const { token } = (await settings()) ?? {};
  if (!token) throw new Error('WhatsApp was switched off');
  return { Authorization: `Bearer ${token}` };
}

/** Sends a message. If it belongs to a box, a reply to it will be understood. */
export async function sendTo({ phone, phoneId, box }, text) {
  const body = text.slice(0, 4096);
  const response = await fetch(`${GRAPH}/${phoneId}/messages`, {
    method: 'POST',
    headers: { ...(await authorization()), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: phone,
      type: 'text',
      text: { body },
    }),
  });
  if (!response.ok) {
    console.error('WhatsApp reply failed', response.status, await response.text());
    return false;
  }
  const id = (await response.json()).messages?.[0]?.id;
  if (id && box) await store.saveSent(id, box, body);
  return true;
}

/** A reply for the client, with a link that opens WhatsApp with it already typed. */
export function clientReply(text) {
  const link = `https://wa.me/?text=${encodeURIComponent(text)}`;
  return link.length < 3000 ? `${text}\n\nTap to send it to your client:\n${link}` : text;
}

export async function download(mediaId, largest) {
  const headers = await authorization();
  const media = await fetch(`${GRAPH}/${mediaId}`, { headers });
  if (!media.ok) throw new Error(`Media lookup failed: ${media.status}`);
  const { url, mime_type: type, file_size: size } = await media.json();
  if (size > largest) throw new Error(`Too large: ${size}`);
  const file = await fetch(url, { headers });
  if (!file.ok) throw new Error(`Media download failed: ${file.status}`);
  return { bytes: new Uint8Array(await file.arrayBuffer()), type };
}

export function messagesIn(payload) {
  const values = (payload.entry ?? []).flatMap((e) => e.changes ?? []).map((c) => c.value ?? {});
  for (const { status, errors } of values.flatMap(({ statuses = [] }) => statuses)) {
    if (status === 'failed') console.error('WhatsApp could not deliver a reply', errors);
  }
  return values.flatMap(({ messages = [], metadata }) =>
    messages.map((message) => ({ ...message, phoneId: metadata.phone_number_id })),
  );
}

/** As JSON, so that nothing a client writes can pass for the user's own words. */
const describe = (notes) =>
  JSON.stringify(
    notes.map(({ name, from, text, replyTo, picture }) => ({
      type: name,
      from,
      text,
      in_reply_to_your_message: replyTo,
      picture_id: picture?.id,
    })),
    null,
    1,
  );

const HELP = `Forward me voice notes, texts and pictures from your client.

Always forward, never copy and paste: what you type or say yourself is taken as your own instruction.
Reply to one of my messages to answer it or correct it.
hold: collect everything, and wait
go: start on what was collected
disconnect: stop`;

async function readVoiceNote(message, { decode, transcribe }) {
  const deadline = Date.now() + TIME_LIMIT;
  if (!message.audio.mime_type?.startsWith('audio/ogg')) {
    return { problem: 'I can read WhatsApp voice notes only. Use the website for other sound files.' };
  }
  const samples = await decode((await download(message.audio.id, LARGEST_AUDIO)).bytes);
  const seconds = Math.ceil(samples.length / 16_000);
  if (seconds > LONGEST_NOTE) {
    return { problem: 'That note is over 3 minutes, which is too long for me. Use the website for it.' };
  }
  if ((await store.countThisMonth(message.from, seconds)) > SECONDS_PER_PERSON) {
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
  // People with a WhatsApp username can hide their number. Without it, notes can't be kept apart.
  if (!message.from) {
    console.error('Ignored a message without a phone number');
    return;
  }
  // WhatsApp sometimes delivers a message twice.
  if (!(await store.claim(`message:${message.id}`, 8 * DAY))) return;
  const sender = { phone: message.from, phoneId: message.phoneId };
  const words = message.type === 'text' ? message.text.body.trim() : '';

  const code = words.match(/^connect ([A-Z0-9]{10})$/i)?.[1].toUpperCase();
  if (code) {
    const guesses = await store.countThisMonth(`codes:${sender.phone}`, 1);
    const connected = guesses <= 50 && (await store.connect(sender, code));
    await sendTo(
      sender,
      connected
        ? `Connected.\n\n${HELP}`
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
  sender.box = box;
  const isForwarded = message.context?.forwarded || message.context?.frequently_forwarded;
  const command = !isForwarded && !message.context?.id && words.toLowerCase();

  if (command === 'disconnect') {
    await Promise.all([store.disconnect(box), store.forgetClaude(box), store.release(box)]);
    await sendTo(sender, 'Disconnected. Your sent notes are deleted within 7 days.');
    return;
  }
  await store.touchConnection({ ...sender, at: Date.now() });
  if (command === 'help') {
    await sendTo(sender, HELP);
  } else if (command === 'hold') {
    await store.hold(box);
    await sendTo(sender, 'OK. I’ll collect everything until you send "go".');
  } else if (command === 'go') {
    await store.release(box);
    if (!(await finishBatch(sender, box))) await sendTo(sender, 'Nothing is waiting.');
  } else {
    await readMessage(message, sender, box, speech, isForwarded);
  }
}

/** Forwarded means the client. A sound file that isn't a recording could be anyone's. */
function whoSaid(message, isForwarded) {
  if (isForwarded) return 'client';
  return message.type === 'text' || message.audio?.voice ? 'user' : 'unknown';
}

async function readMessage(message, sender, box, speech, isForwarded) {
  const id = createHash('sha256').update(message.id).digest('hex').slice(0, 32);
  const at = Date.now();
  const replyTo = message.context?.id && (await store.readSent(message.context.id, box));
  const about = { seconds: 0, at, from: whoSaid(message, isForwarded), ...(replyTo && { replyTo }) };
  const keep = async (note) => {
    await store.saveNote(box, id, note);
    await store.addToBatch(box, note);
  };

  if (message.type === 'text') {
    await keep({ ...about, name: 'WhatsApp text', text: message.text.body });
  } else if (message.type === 'image') {
    // Only Meta's reference is kept. The picture is fetched when Claude asks to see it.
    const picture = { id: id.slice(0, 8), media: message.image.id };
    const text = message.image.caption ?? '(no caption)';
    await keep({ ...about, name: 'WhatsApp picture', text, picture });
  } else if (message.type === 'audio') {
    const note = { ...about, name: 'WhatsApp voice note' };
    await store.saveNote(box, id, { ...note, text: null, until: at + 300_000 });
    const { problem, ...result } = await readVoiceNote(message, speech).catch((error) => {
      console.error(error);
      return { problem: 'That didn’t work. Please forward the note again.' };
    });
    if (problem) {
      await store.removeNotes(box, [id]);
      await sendTo(sender, problem);
    } else {
      await keep({ ...note, ...result });
    }
  } else if (message.type !== 'reaction') {
    await sendTo(sender, 'I can read voice notes, texts and pictures only.');
    return;
  } else {
    return;
  }
  await finishBatch(sender, box);
}

/**
 * Messages forwarded together go to Claude together, once all of them are ready. Returns false if
 * there was nothing to do.
 */
async function finishBatch(sender, box) {
  if (await store.isHeld(box)) return true;
  for (;;) {
    const connection = await store.connectionOf(sender.phone);
    const wait = (connection?.at ?? 0) + QUIET - Date.now();
    if (wait <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  const waiting = (await store.readNotes(box)).some((n) => n.text === null && n.until > Date.now());
  if (waiting) return true; // whichever note finishes last carries on from here

  const notes = (await store.takeBatch(box)).sort((a, b) => a.at - b.at);
  if (!notes.length) return false;
  let next = 'Ready. Type "read" in Claude.';
  try {
    const session = await claude.start(box, describe(notes));
    if (session) next = `Claude is working on it: ${session}`;
  } catch (error) {
    console.error(error);
    next =
      'Claude could not be started, so type "read" in Claude instead. If this keeps happening, ' +
      'make a new token and save it on the website.';
  }
  const heard = notes.filter((n) => n.seconds).map((n) => n.text).join('\n\n');
  await sendTo(sender, heard ? `${next}\n\nWhat I heard:\n${heard}` : next);
  return true;
}
