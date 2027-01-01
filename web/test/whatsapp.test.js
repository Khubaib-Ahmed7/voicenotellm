import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { beforeEach, test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import * as claude from '../api/claude.js';
import * as connect from '../api/connect.js';
import * as mcp from '../api/mcp/[key].js';
import { DELETE } from '../api/notes.js';
import { GET, POST } from '../api/whatsapp.js';
import { encrypt } from '../lib/secrets.js';
import { boxOf, readClaude, readNotes, removeAllNotes, saveWhatsApp } from '../lib/store.js';
import { handleMessage } from '../lib/whatsapp.js';

const SITE = 'https://example.com';
const OWNER = '923001234567';
const FRIEND = `9233${Date.now()}`.slice(0, 12);
const newKey = () => randomBytes(24).toString('base64url');
const KEY = newKey();
const BOX = boxOf(KEY);
const SETTINGS = {
  token: 'meta-token',
  appSecret: 'app-secret',
  verifyToken: 'hello',
  agentNumber: '15550100000',
};

const FIRE = 'https://api.anthropic.com/v1/claude_code/routines/trig_owner1/fire';
const TOKEN = 'sk-ant-oat01-abcdefghij';

let mediaType = 'image/jpeg';
let replies, started, startedBy, claudeWorks;
beforeEach(async () => {
  [replies, started, claudeWorks] = [[], [], true];
  await saveWhatsApp(encrypt(SETTINGS));
  await removeAllNotes(BOX);
  await link(KEY, OWNER);
  await setClaude(KEY);
  replies.length = 0;
});

const withKey = (key, method = 'POST') => ({ method, headers: { Authorization: `Bearer ${key}` } });

const claudeCall = (key, method, body) =>
  claude[method](
    new Request(`${SITE}/api/claude`, { ...withKey(key, method), body: body && JSON.stringify(body) }),
  );
const setClaude = (key, settings = { url: FIRE, token: TOKEN }) => claudeCall(key, 'POST', settings);

/** What the website's button does, followed by the person pressing Send. */
async function link(key, phone) {
  const response = await connect.POST(new Request(`${SITE}/api/connect`, withKey(key)));
  const url = new URL((await response.json()).link);
  assert.equal(url.origin + url.pathname, 'https://wa.me/15550100000');
  await say(phone, url.searchParams.get('text'));
  return url.searchParams.get('text');
}

/** Connects to the MCP server the way Claude does. */
async function asClaude(key, action) {
  const transport = new StreamableHTTPClientTransport(new URL(`${SITE}/api/mcp/${key}`), {
    fetch: (url, init) => {
      const request = new Request(url, init);
      return mcp[request.method](request);
    },
  });
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(transport);
  const result = await action(client);
  await client.close();
  return result;
}
const say = (from, body) => handleMessage({ ...words(body), from }, speech(''), SITE);
const hear = (message, heard) => handleMessage(message, heard, SITE);

const realFetch = fetch;
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  const auth = init.headers?.Authorization;
  if (url.startsWith('https://api.anthropic.com/')) {
    started.push(JSON.parse(init.body).text);
    startedBy = [url, auth];
    if (!claudeWorks) return new Response('{}', { status: 500 });
    return Response.json({ claude_code_session_url: 'https://claude.ai/code/session_1' });
  }
  if (url.startsWith('https://graph.facebook.com/')) {
    assert.equal(auth, 'Bearer meta-token');
    if (url.endsWith('/messages')) {
      const body = JSON.parse(init.body);
      replies.push(body.text.body);
      replies.to = body.to;
      return Response.json({ messages: [{ id: `sent-${body.text.body}`.slice(0, 40) }] });
    }
    return Response.json({ url: 'https://lookaside.fbsbx.com/file', mime_type: mediaType });
  }
  if (url === 'https://lookaside.fbsbx.com/file') return new Response('audio');
  return realFetch(url, init); // the database, when one is configured
};

const speech = (text, { seconds = 5, delay = 0 } = {}) => ({
  decode: async () => new Float32Array(seconds * 16_000),
  transcribe: async () => {
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (text instanceof Error) throw text;
    return { text, second: text && `${text} (B)` };
  },
});
const voice = () => ({ id: randomUUID(), type: 'audio', audio: { id: '1', voice: true, mime_type: 'audio/ogg; codecs=opus' }, from: OWNER, phoneId: '55', context: { forwarded: true } });
const words = (body) => ({ id: randomUUID(), type: 'text', text: { body }, from: OWNER, phoneId: '55' });

test('a forwarded note starts Claude and reports back', async () => {
  await hear(voice(), speech('ہوم پیج کا banner'));
  assert.deepEqual(JSON.parse(started[0]), [
    {
      type: 'WhatsApp voice note',
      from: 'client',
      text: 'ہوم پیج کا banner',
      heard_by_second_model: 'ہوم پیج کا banner (B)',
    },
  ]);
  assert.match(replies.join(), /^Claude is working on it: https:\S+$/);
  assert.equal((await readNotes(BOX))[0].text, 'ہوم پیج کا banner');
});

test('messages forwarded together start Claude once, in order', async () => {
  const slow = hear(voice(), speech('first', { delay: 700 }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await Promise.all([slow, hear(words('second'), speech())]);
  assert.equal(started.length, 1);
  assert.deepEqual(
    JSON.parse(started[0]).map(({ from, text }) => [from, text]),
    [
      ['client', 'first'],
      ['user', 'second'],
    ],
  );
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
  assert.deepEqual(started, []); // they have not connected their Claude
  assert.equal((await readNotes(boxOf(key)))[0].text, 'friend’s note');
  assert.deepEqual(await readNotes(BOX), []);

  await say(`${FRIEND}9`, message); // a code works once
  assert.match(replies.pop(), /expired/);
});

test('each person’s own Claude is started, until they turn it off', async () => {
  const key = newKey();
  await link(key, FRIEND);
  const url = FIRE.replace('owner1', 'friend1');
  assert.equal((await setClaude(key, { url, token: `${TOKEN}-friend` })).status, 200);
  await hear({ ...voice(), from: FRIEND }, speech('friend’s note'));
  assert.deepEqual(startedBy, [url, `Bearer ${TOKEN}-friend`]);

  const shown = await (await claudeCall(key, 'GET')).text();
  assert.equal(shown, '{"on":true}'); // never the token
  assert.ok(!(await readClaude(boxOf(key))).includes('friend'));

  await claudeCall(key, 'DELETE');
  await hear({ ...voice(), from: FRIEND }, speech('another'));
  assert.equal(started.length, 1);
});

test('Claude settings that point anywhere else are refused', async () => {
  for (const url of [
    'https://evil.example/v1/claude_code/routines/trig_owner1/fire',
    'https://api.anthropic.com.evil.example/v1/claude_code/routines/trig_owner1/fire',
    'https://api.anthropic.com/v1/messages',
    `${FIRE}?x=1`,
  ]) {
    assert.equal((await setClaude(KEY, { url, token: TOKEN })).status, 400);
  }
  assert.equal((await setClaude(KEY, { url: FIRE, token: 'x\ny' })).status, 400);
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
    await setClaude(key);
    await stop(key);
    await hear({ ...voice(), from: FRIEND }, speech('x'));
    assert.deepEqual(await readNotes(boxOf(key)), []);
    assert.equal(await readClaude(boxOf(key)), null);
  }
});

test('one person cannot use up everyone’s time', async () => {
  for (let i = 0; i < 16; i++) {
    if (i % 5 === 0) await link(newKey(), FRIEND); // a new link doesn't give more time
    await hear({ ...voice(), from: FRIEND }, speech('', { seconds: 180 }));
  }
  assert.match(replies.pop(), /45 free minutes/);
});

test('Claude can message only the person it works for', async () => {
  const names = async (key) => (await asClaude(key, (c) => c.listTools())).tools.map((t) => t.name);
  assert.deepEqual(await names(KEY), ['get_voice_notes', 'get_picture', 'send_whatsapp_to_me']);
  assert.deepEqual(await names(newKey()), ['get_voice_notes']);
});

test('replying to Claude’s question carries the question with it', async () => {
  const text = 'Branch claude/price: is it 4,500 or 45,000?';
  await asClaude(KEY, (c) => c.callTool({ name: 'send_whatsapp_to_me', arguments: { text } }));
  await hear({ ...words('45,000'), context: { id: `sent-${text}`.slice(0, 40) } }, speech(''));
  assert.deepEqual(JSON.parse(started[0]), [
    { type: 'WhatsApp text', from: 'user', text: '45,000', in_reply_to_your_message: text },
  ]);
  // Someone else's message id means nothing in this box.
  const key = newKey();
  await link(key, FRIEND);
  await hear(
    { ...words('hm'), from: FRIEND, context: { id: `sent-${text}`.slice(0, 40) } },
    speech(''),
  );
  assert.equal((await readNotes(boxOf(key)))[0].replyTo, undefined);
});

test('a reply for the client comes with a link that sends it', async () => {
  const args = { text: 'Done.', client_reply: 'جی، ہو گیا' };
  await asClaude(KEY, (c) => c.callTool({ name: 'send_whatsapp_to_me', arguments: args }));
  assert.equal(replies[0], 'Done.');
  const [reply, url] = replies[1].split(/\n\n.*\n/);
  assert.equal(reply, 'جی، ہو گیا');
  assert.equal(new URL(url).searchParams.get('text'), 'جی، ہو گیا');
});

test('pictures reach Claude, but only from the person’s own notes', async () => {
  const image = { ...voice(), type: 'image', image: { id: '9', caption: 'yeh wala button' } };
  await hear(image, speech(''));
  const { picture_id: id, text } = JSON.parse(started[0])[0];
  assert.equal(text, 'yeh wala button');
  const see = (key) =>
    asClaude(key, (c) => c.callTool({ name: 'get_picture', arguments: { id } }));
  const { content } = await see(KEY);
  assert.deepEqual(content, [{ type: 'image', data: btoa('audio'), mimeType: 'image/jpeg' }]);
  const key = newKey();
  await link(key, FRIEND);
  assert.match((await see(key)).content[0].text, /no picture/);
  mediaType = 'image/svg+xml';
  assert.match((await see(KEY)).content[0].text, /can’t be shown/);
  mediaType = 'image/jpeg';
});

test('hold collects, go starts once, and a client cannot give commands', async () => {
  await say(OWNER, 'Hold');
  await hear(voice(), speech('one'));
  await hear({ ...words('go'), context: { forwarded: true } }, speech(''));
  assert.equal(started.length, 0);
  await say(OWNER, 'go');
  assert.deepEqual(JSON.parse(started[0]).map((n) => n.text), ['one', 'go']);
  await say(OWNER, 'go');
  assert.equal(started.length, 1);
  assert.match(replies.pop(), /Nothing is waiting/);
});

test('people without a visible number are never mixed up', async () => {
  const quiet = console.error;
  console.error = () => {};
  await hear({ ...voice(), from: undefined }, speech('private'));
  console.error = quiet;
  assert.deepEqual([replies.length, started.length, await readNotes(BOX)], [0, 0, []]);
});

test('other sound files get useful advice', async () => {
  await hear({ ...voice(), audio: { id: '1', mime_type: 'audio/mpeg' } }, speech('x'));
  assert.match(replies[0], /voice notes only/);
});

test('reactions are ignored', async () => {
  await hear({ ...words(''), type: 'reaction' }, speech(''));
  assert.deepEqual([replies.length, started.length], [0, 0]);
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
  assert.equal(await (await check('hello')).text(), '42');
  assert.equal((await check('nope')).status, 403);
});
