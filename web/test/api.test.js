// Runs against the in-memory store, or a real Redis REST endpoint if KV_REST_API_URL is set.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import * as mcp from '../api/mcp/[key].js';
import { DELETE, POST } from '../api/notes.js';
import { boxOf, saveNote } from '../lib/store.js';

const MINUTE = 60_000;
const newKey = () => randomBytes(24).toString('base64url');
const note = (text, fields = {}) => ({
  id: randomUUID(),
  name: 'note.ogg',
  text,
  seconds: 12.4,
  at: Date.now(),
  ...fields,
});

function call(method, key, body, query = '') {
  const handler = method === 'POST' ? POST : DELETE;
  return handler(
    new Request(`http://localhost/api/notes${query}`, {
      method,
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      body: typeof body === 'string' ? body : body && JSON.stringify(body),
    }),
  );
}

async function send(key, ...args) {
  assert.equal((await call('POST', key, note(...args))).status, 201);
}

async function read(key, args = {}) {
  const transport = new StreamableHTTPClientTransport(new URL(`http://localhost/api/mcp/${key}`), {
    fetch: (url, init) => {
      const request = new Request(url, init);
      return mcp[request.method](request);
    },
  });
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(transport);
  const result = await client.callTool({ name: 'get_voice_notes', arguments: args });
  await client.close();
  return result.content[0].text;
}

test('a sent note is readable through the connector, only with its own key', async () => {
  const key = newKey();
  await send(key, 'ہوم پیج کا banner');
  assert.equal(await read(key), '[note.ogg | added just now | 12s]\nہوم پیج کا banner');
  assert.match(await read(newKey()), /^No voice notes here/);
});

test('Claude gets both versions of a note', async () => {
  const key = newKey();
  await send(key, 'sittele کریں', { second: 'سٹل کریں' });
  assert.match(await read(key), /\nA: sittele کریں\nB: سٹل کریں$/);
});

test('notes added together are read together, oldest first, without older ones', async () => {
  const key = newKey();
  await send(key, 'text-b', { at: Date.now() - MINUTE });
  await send(key, 'text-old', { at: Date.now() - 60 * MINUTE });
  await send(key, 'text-c');
  const text = await read(key);
  assert.deepEqual(text.match(/text-\w+/g), ['text-b', 'text-c']);
  assert.match(text, /1 older note/);
  assert.deepEqual((await read(key, { count: 1 })).match(/text-\w+/g), ['text-c']);
  assert.match(await read(key, { count: 5 }), /text-old/);
});

test('an unfinished note is reported, then replaced by its text', async () => {
  const key = newKey();
  const id = randomUUID();
  await send(key, 'text-old', { at: Date.now() - 60 * MINUTE });
  await send(key, null, { id });
  assert.match(await read(key), /^NOT READY: 1 [^]*text-old/);
  await send(key, 'text-new', { id });
  await send(key, 'text-corrected', { id });
  assert.deepEqual((await read(key, { count: 9 })).match(/text-\w+/g), ['text-old', 'text-corrected']);
  assert.doesNotMatch(await read(key), /NOT READY/);
  await send(key, null, { at: Date.now() - 30 * MINUTE }); // abandoned before the finished note
  assert.doesNotMatch(await read(key), /NOT READY/);
});

test('keeps the newest 100 notes, and none older than 7 days', async () => {
  const key = newKey();
  await send(key, 'text-expired', { at: Date.now() - 8 * 24 * 60 * MINUTE });
  assert.match(await read(key), /^No voice notes here/);
  for (let i = 1; i <= 102; i++) {
    const { id, ...fields } = note(`text-${i}`, { at: Date.now() - (110 - i) * 1000 });
    await saveNote(boxOf(key), id, fields); // directly, because sending is limited per minute
  }
  const found = (await read(key, { count: 100 })).match(/text-\w+/g);
  assert.equal(found.length, 100);
  assert.equal(found[0], 'text-3');
});

test('deletes one note or all of them', async () => {
  const key = newKey();
  const id = randomUUID();
  await send(key, 'text-a', { id });
  await send(key, 'text-b');
  await call('DELETE', key, undefined, `?id=${id}`);
  assert.deepEqual((await read(key)).match(/text-\w+/g), ['text-b']);
  assert.equal((await call('DELETE', key)).status, 200);
  assert.match(await read(key), /^No voice notes here/);
});

test('rejects bad keys and bad notes', async () => {
  const status = async (...args) => (await call('POST', ...args)).status;
  assert.equal(await status(null, note('x')), 401);
  assert.equal(await status('short', note('x')), 401);
  assert.equal(await status(newKey(), note('   ')), 400);
  assert.equal(await status(newKey(), note('x', { id: 'a b' })), 400);
  assert.equal(await status(newKey(), '{broken'), 400);
  assert.equal(await status(newKey(), 'null'), 400);
  assert.equal(await status(newKey(), note('x'.repeat(100_001))), 413);
  const response = await mcp.POST(new Request('http://localhost/api/mcp/short', { method: 'POST' }));
  assert.equal(response.status, 404);
});
