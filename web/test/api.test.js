// Runs against the in-memory store, or a real Redis REST endpoint if KV_REST_API_URL is set.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { DELETE, POST } from '../api/notes.js';
import * as mcp from '../api/mcp/[key].js';

const newKey = () => randomBytes(24).toString('base64url');
const note = (text) => ({ name: 'note.ogg', text, seconds: 12.4 });

const call = (handler, method, key, body) =>
  handler(
    new Request('http://localhost/api/notes', {
      method,
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      body: typeof body === 'string' ? body : body && JSON.stringify(body),
    }),
  );

async function askClaude(key, args = {}) {
  const transport = new StreamableHTTPClientTransport(new URL(`http://localhost/api/mcp/${key}`), {
    fetch: (url, init) => {
      const request = new Request(url, init);
      return mcp[request.method](request);
    },
  });
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name), ['get_voice_notes']);
  const result = await client.callTool({ name: 'get_voice_notes', arguments: args });
  await client.close();
  return result.content[0].text;
}

test('a sent note is readable through the connector, only with its own key', async () => {
  const key = newKey();
  assert.equal((await call(POST, 'POST', key, note('ہوم پیج کا بینر'))).status, 201);
  assert.match(await askClaude(key), /^\[note\.ogg \| sent .+ \| 12s\]\nہوم پیج کا بینر$/);
  assert.match(await askClaude(newKey()), /^No voice notes here/);
});

test('returns the newest notes, oldest first, and keeps at most 20', async () => {
  const key = newKey();
  for (let i = 1; i <= 22; i++) await call(POST, 'POST', key, note(`text-${i}.`));
  const found = async (count) => (await askClaude(key, { count })).match(/text-\d+/g);
  assert.deepEqual(await found(2), ['text-21', 'text-22']);
  const all = await found(20);
  assert.equal(all.length, 20);
  assert.equal(all[0], 'text-3');
});

test('deleting removes every note', async () => {
  const key = newKey();
  await call(POST, 'POST', key, note('secret'));
  assert.equal((await call(DELETE, 'DELETE', key)).status, 200);
  assert.match(await askClaude(key), /^No voice notes here/);
});

test('rejects bad keys and bad notes', async () => {
  assert.equal((await call(POST, 'POST', null, note('x'))).status, 401);
  assert.equal((await call(POST, 'POST', 'short', note('x'))).status, 401);
  assert.equal((await call(POST, 'POST', newKey(), note('   '))).status, 400);
  assert.equal((await call(POST, 'POST', newKey(), '{broken')).status, 400);
  assert.equal((await call(POST, 'POST', newKey(), note('x'.repeat(200_000)))).status, 413);
  const response = await mcp.POST(new Request('http://localhost/api/mcp/short', { method: 'POST' }));
  assert.equal(response.status, 404);
});
