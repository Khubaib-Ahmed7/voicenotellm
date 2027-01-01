import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { beforeEach, test } from 'node:test';
import { GET, POST } from '../api/whatsapp.js';
import { readNotes, removeAllNotes } from '../lib/store.js';
import { handleMessage, ownMessages } from '../lib/whatsapp.js';

const KEY = randomBytes(24).toString('base64url');
const OWNER = '923001234567';
Object.assign(process.env, {
  WHATSAPP_TOKEN: 'meta-token',
  WHATSAPP_APP_SECRET: 'app-secret',
  WHATSAPP_VERIFY_TOKEN: 'hello',
  WHATSAPP_MY_NUMBER: '0300 1234567',
  VOICENOTE_LINK: `https://example.com/api/mcp/${KEY}`,
  CLAUDE_FIRE_URL: 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire',
  CLAUDE_FIRE_TOKEN: 'claude-token',
});

let replies, started, claudeWorks;
beforeEach(async () => {
  [replies, started, claudeWorks] = [[], [], true];
  await removeAllNotes(KEY);
});

const realFetch = fetch;
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  const auth = init.headers?.Authorization;
  if (url === process.env.CLAUDE_FIRE_URL) {
    assert.equal(auth, 'Bearer claude-token');
    started.push(JSON.parse(init.body).text);
    if (!claudeWorks) return new Response('{}', { status: 500 });
    return Response.json({ claude_code_session_url: 'https://claude.ai/code/session_1' });
  }
  if (url.startsWith('https://graph.facebook.com/')) {
    assert.equal(auth, 'Bearer meta-token');
    if (url.endsWith('/messages')) {
      const body = JSON.parse(init.body);
      assert.equal(body.to, OWNER);
      replies.push(body.text.body);
      return Response.json({});
    }
    return Response.json({ url: 'https://lookaside.fbsbx.com/file' });
  }
  if (url === 'https://lookaside.fbsbx.com/file') return new Response('audio');
  return realFetch(url, init); // the database, when one is configured
};

const speech = (text, { seconds = 5, delay = 0 } = {}) => ({
  decode: async () => new Float32Array(seconds * 16_000),
  transcribe: async () => {
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (text instanceof Error) throw text;
    return text;
  },
});
const voice = () => ({ id: randomUUID(), type: 'audio', audio: { id: '1' }, phoneId: '55' });
const words = (body) => ({ id: randomUUID(), type: 'text', text: { body }, phoneId: '55' });

test('a forwarded note starts Claude and reports back', async () => {
  await handleMessage(voice(), speech('ہوم پیج کا banner'));
  assert.deepEqual(started, ['[WhatsApp voice note]\nہوم پیج کا banner']);
  assert.match(replies.join(), /^Claude is working on it: https:\S+\n\nWhat I heard:\nہوم پیج/);
  assert.equal((await readNotes(KEY))[0].text, 'ہوم پیج کا banner');
});

test('messages forwarded together start Claude once, in order', async () => {
  const slow = handleMessage(voice(), speech('first', { delay: 700 }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await Promise.all([slow, handleMessage(words('second'), speech())]);
  assert.deepEqual(started, ['[WhatsApp voice note]\nfirst\n\n[WhatsApp text]\nsecond']);
  assert.equal(replies.length, 1);
});

test('the same message delivered twice is handled once', async () => {
  const message = voice();
  await Promise.all([handleMessage(message, speech('x')), handleMessage(message, speech('x'))]);
  assert.equal(started.length, 1);
});

test('problems are explained, and nothing is left waiting', async () => {
  const cases = [
    [speech(new Error('broken')), /forward the note again/],
    [speech('x', { seconds: 200 }), /too long/],
    [speech(''), /hear anyone/],
  ];
  const log = console.error;
  console.error = () => {};
  for (const [broken, reply] of cases) {
    await handleMessage(voice(), broken);
    assert.match(replies.pop(), reply);
  }
  assert.deepEqual([started, await readNotes(KEY)], [[], []]);

  claudeWorks = false;
  await handleMessage(voice(), speech('still saved'));
  console.error = log;
  assert.match(replies.pop(), /^Claude could not be started/);
  assert.equal((await readNotes(KEY))[0].text, 'still saved');
});

test('only signed calls are accepted, and only my own messages count', async () => {
  const payload = (from) => ({
    entry: [
      { changes: [{ value: { metadata: { phone_number_id: '55' }, messages: [{ from, id: 'a' }] } }] },
      { changes: [{ value: { statuses: [{}] } }] },
    ],
  });
  assert.equal(ownMessages(payload(OWNER)).length, 1);
  assert.equal(ownMessages(payload('923009999999')).length, 0);

  const body = JSON.stringify(payload('923009999999'));
  const post = (signature) =>
    POST(
      new Request('https://example.com/api/whatsapp', {
        method: 'POST',
        body,
        headers: signature ? { 'x-hub-signature-256': signature } : {},
      }),
    );
  const sign = (secret) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  assert.equal((await post(sign('app-secret'))).status, 200);
  assert.equal((await post(sign('wrong'))).status, 401);
  assert.equal((await post()).status, 401);
});

test('answers Meta’s setup check only with the right word', async () => {
  const check = (word) =>
    GET(new Request(`https://x.com/api/whatsapp?hub.verify_token=${word}&hub.challenge=42`));
  assert.equal(await check('hello').text(), '42');
  assert.equal(check('nope').status, 403);
});
