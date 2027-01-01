import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { beforeEach, test } from 'node:test';
import * as connect from '../api/connect.js';
import * as mcp from '../api/mcp/[key].js';
import { DELETE } from '../api/notes.js';
import { GET, POST } from '../api/whatsapp.js';
import { boxOf, readNotes, removeAllNotes } from '../lib/store.js';
import { handleMessage } from '../lib/whatsapp.js';

const SITE = 'https://example.com';
const OWNER = '923001234567';
const FRIEND = `9233${Date.now()}`.slice(0, 12);
const newKey = () => randomBytes(24).toString('base64url');
const KEY = newKey();
const BOX = boxOf(KEY);
Object.assign(process.env, {
  WHATSAPP_TOKEN: 'meta-token',
  WHATSAPP_APP_SECRET: 'app-secret',
  WHATSAPP_VERIFY_TOKEN: 'hello',
  WHATSAPP_AGENT_NUMBER: '+1 555 010 0000',
  WHATSAPP_MY_NUMBER: '0300 1234567',
  CLAUDE_FIRE_URL: 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire',
  CLAUDE_FIRE_TOKEN: 'claude-token',
});

let replies, started, claudeWorks;
beforeEach(async () => {
  [replies, started, claudeWorks] = [[], [], true];
  await removeAllNotes(BOX);
  await link(KEY, OWNER);
  replies.length = 0;
});

const withKey = (key, method = 'POST') => ({ method, headers: { Authorization: `Bearer ${key}` } });

/** What the website's button does, followed by the person pressing Send. */
async function link(key, phone) {
  const response = await connect.POST(new Request(`${SITE}/api/connect`, withKey(key)));
  const url = new URL((await response.json()).link);
  assert.equal(url.origin + url.pathname, 'https://wa.me/15550100000');
  await say(phone, url.searchParams.get('text'));
  return url.searchParams.get('text');
}
const say = (from, body) => handleMessage({ ...words(body), from }, speech(''), SITE);
const hear = (message, heard) => handleMessage(message, heard, SITE);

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
      replies.push(body.text.body);
      replies.to = body.to;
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
const voice = () => ({ id: randomUUID(), type: 'audio', audio: { id: '1' }, from: OWNER, phoneId: '55' });
const words = (body) => ({ id: randomUUID(), type: 'text', text: { body }, from: OWNER, phoneId: '55' });

test('a forwarded note starts Claude and reports back', async () => {
  await hear(voice(), speech('ہوم پیج کا banner'));
  assert.deepEqual(started, ['[WhatsApp voice note]\nہوم پیج کا banner']);
  assert.match(replies.join(), /^Claude is working on it: https:\S+\n\nWhat I heard:\nہوم پیج/);
  assert.equal((await readNotes(BOX))[0].text, 'ہوم پیج کا banner');
});

test('messages forwarded together start Claude once, in order', async () => {
  const slow = hear(voice(), speech('first', { delay: 700 }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await Promise.all([slow, hear(words('second'), speech())]);
  assert.deepEqual(started, ['[WhatsApp voice note]\nfirst\n\n[WhatsApp text]\nsecond']);
  assert.equal(replies.length, 1);
});

test('the same message delivered twice is handled once', async () => {
  const message = voice();
  await Promise.all([hear(message, speech('x')), hear(message, speech('x'))]);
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
    await hear(voice(), broken);
    assert.match(replies.pop(), reply);
  }
  assert.deepEqual([started, await readNotes(BOX)], [[], []]);

  claudeWorks = false;
  await hear(voice(), speech('still saved'));
  console.error = log;
  assert.match(replies.pop(), /^Claude could not be started/);
  assert.equal((await readNotes(BOX))[0].text, 'still saved');
});

test('anyone can connect, and gets only their own notes', async () => {
  const key = newKey();
  const message = await link(key, FRIEND);
  assert.match(replies.pop(), /^Connected/);
  await hear({ ...voice(), from: FRIEND }, speech('friend’s note'));
  assert.match(replies.pop(), /^Ready\. Type "read" in Claude\./);
  assert.equal(replies.to, FRIEND);
  assert.deepEqual(started, []); // only the owner's Claude is started
  assert.equal((await readNotes(boxOf(key)))[0].text, 'friend’s note');
  assert.deepEqual(await readNotes(BOX), []);

  await say(`${FRIEND}9`, message); // a code works once
  assert.match(replies.pop(), /expired/);
});

test('strangers are told how to connect, once', async () => {
  const stranger = `${FRIEND}7`;
  await say(stranger, 'hi');
  await hear({ ...voice(), from: stranger }, speech('x'));
  assert.equal(replies.length, 1);
  assert.match(replies[0], /open https:\/\/example\.com and tap/);
});

test('disconnecting, or retiring the link, stops it', async () => {
  for (const stop of [
    () => say(FRIEND, 'Disconnect'),
    (key) => DELETE(new Request(`${SITE}/api/notes?retire`, withKey(key, 'DELETE'))),
  ]) {
    const key = newKey();
    await link(key, FRIEND);
    await stop(key);
    await hear({ ...voice(), from: FRIEND }, speech('x'));
    assert.deepEqual(await readNotes(boxOf(key)), []);
  }
});

test('one person cannot use up everyone’s time', async () => {
  const key = newKey();
  await link(key, FRIEND);
  for (let i = 0; i < 16; i++) {
    await hear({ ...voice(), from: FRIEND }, speech('', { seconds: 180 }));
  }
  assert.match(replies.pop(), /45 free minutes/);
});

test('Claude can message only the person it works for', async () => {
  const tools = async (key) => {
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
    const response = await mcp.POST(
      new Request(`${SITE}/api/mcp/${key}`, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
      }),
    );
    return (await response.text()).includes('send_whatsapp_to_me');
  };
  assert.equal(await tools(KEY), true);
  assert.equal(await tools(newKey()), false);
});

test('only calls signed by Meta are accepted', async () => {
  const body = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{}] } }] }] });
  const post = (signature) =>
    POST(
      new Request(`${SITE}/api/whatsapp`, {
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
