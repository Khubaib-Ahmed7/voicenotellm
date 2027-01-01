import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, test } from 'node:test';

process.env.OWNER_PASSWORD_HASH = createHash('sha256').update('owner-password').digest('hex');
const { DELETE, GET, POST } = await import('../api/setup.js');
const connect = await import('../api/connect.js');
const whatsapp = await import('../api/whatsapp.js');
const { forgetWhatsApp, readWhatsApp, saveWhatsApp } = await import('../lib/store.js');

const SITE = 'https://example.com';
const TOKEN = 'EAAGabcdefghijklmnopqrst';
const SECRET = '0123456789abcdef0123456789abcdef';
const SCOPES = ['whatsapp_business_messaging', 'whatsapp_business_management'];

let meta;
beforeEach(async () => {
  await forgetWhatsApp();
  meta = { scopes: SCOPES, targets: ['777'], numbers: { 777: ['1'] }, reachable: true, calls: [] };
});

/** A stand-in for Meta that checks what it is sent. */
const realFetch = fetch;
globalThis.fetch = async (address, init = {}) => {
  const url = new URL(address);
  if (url.hostname !== 'graph.facebook.com') return realFetch(address, init);
  const path = url.pathname.replace('/v23.0/', '');
  const auth = init.headers.Authorization;
  const fail = (message) => Response.json({ error: { message } }, { status: 400 });
  const isApp = auth === `Bearer 99|${SECRET}`;
  const isUser = auth === `Bearer ${TOKEN}`;
  if (path === 'app') return isUser && !meta.expired ? Response.json({ id: '99', name: 'Mine' }) : fail('bad token');
  if (path === 'debug_token') {
    assert.equal(url.searchParams.get('input_token'), TOKEN);
    if (!isApp) return fail('bad signature');
    const granular = SCOPES.map((scope) => ({ scope, target_ids: meta.targets }));
    return Response.json({
      data: { scopes: meta.scopes, granular_scopes: granular, expires_at: 0 },
    });
  }
  const [id, what] = path.split('/');
  if (what === 'phone_numbers') {
    if (!isUser || !meta.numbers[id]) return fail('no such account');
    const data = meta.numbers[id].map((n) => ({ id: n, display_phone_number: `+1 555-010-000${n}` }));
    return Response.json({ data });
  }
  if (what === 'subscriptions') {
    assert.ok(isApp && id === '99');
    const form = Object.fromEntries(init.body);
    assert.equal(form.callback_url, `${SITE}/api/whatsapp`);
    if (!meta.reachable) return fail('callback failed');
    const query = `hub.verify_token=${form.verify_token}&hub.challenge=42`;
    const answer = await whatsapp.GET(new Request(`${form.callback_url}?${query}`));
    assert.equal(await answer.text(), '42');
  } else {
    assert.ok(what === 'subscribed_apps' && isUser);
  }
  meta.calls.push(path);
  return Response.json({ success: true });
};

async function call(handler, body, password = 'owner-password') {
  const response = await handler(
    new Request(`${SITE}/api/setup`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${password}` },
      body: body && JSON.stringify(body),
    }),
  );
  return { status: response.status, ...(await response.json()) };
}
const save = (extra) => call(POST, { token: TOKEN, appSecret: SECRET, ...extra });
const isOn = async () => (await (await connect.GET()).json()).ready;

test('two keys are enough to connect everything', async () => {
  assert.equal(await isOn(), false);
  assert.deepEqual(await save(), {
    status: 200,
    agentNumber: '15550100001',
    expires: null,
    works: true,
    heard: false,
  });
  assert.deepEqual(meta.calls, ['99/subscriptions', '777/subscribed_apps']);
  assert.equal(await isOn(), true);

  const state = await call(GET); // and no keys are shown
  assert.deepEqual(Object.keys(state), ['status', 'agentNumber', 'expires', 'works', 'heard']);
  assert.deepEqual([state.works, state.heard], [true, false]);
  const stored = await readWhatsApp();
  assert.ok(!stored.includes(TOKEN) && !stored.includes(SECRET));

  meta.expired = true;
  assert.equal((await call(GET)).works, false);

  await saveWhatsApp('unreadable'); // for example, after the database was replaced
  const quiet = console.error;
  console.error = () => {};
  assert.deepEqual(await call(GET), { status: 200, agentNumber: null });
  assert.equal(await isOn(), false);
  console.error = quiet;

  meta.expired = false;
  await save();
  await call(DELETE);
  assert.equal(await isOn(), false);
});

test('only the owner can see or change it', async () => {
  for (const [handler, body] of [[GET], [DELETE], [POST, { token: TOKEN, appSecret: SECRET }]]) {
    assert.equal((await call(handler, body, 'guess')).status, 401);
    assert.equal((await call(handler, body, '')).status, 401);
  }
  assert.equal(await isOn(), false);
});

test('asks when Meta doesn’t name the account, or there are several numbers', async () => {
  meta.targets = undefined;
  assert.equal((await save()).needAccount, true);
  assert.equal((await save({ accountId: '77777' })).status, 400);
  meta.numbers['77777'] = ['1', '2'];
  assert.equal((await save({ accountId: '77777' })).numbers.length, 2);
  meta.numbers['77777'] = ['11111', '22222'];
  const chosen = await save({ accountId: '77777', phoneId: '22222' });
  assert.equal(chosen.agentNumber, '1555010000' + '22222');
});

test('mistakes are explained, and nothing half-finished is kept', async () => {
  const error = async (extra) => (await save(extra)).error;
  assert.match(await error({ token: `${TOKEN}x` }), /access token isn’t right/);
  assert.match(await error({ appSecret: SECRET.replace('0', 'f') }), /secret doesn’t belong/);
  assert.match(await error({ appSecret: 'oops' }), /app secret doesn’t look right/);
  meta.scopes = [SCOPES[0]];
  assert.match(await error(), /tick whatsapp_business_management/);
  meta.scopes = SCOPES;
  meta.reachable = false;
  assert.match(await error(), /couldn’t reach this site/);
  assert.equal(await isOn(), false);

  meta.reachable = true;
  await save();
  const working = await readWhatsApp();
  meta.reachable = false;
  await save();
  assert.equal(await readWhatsApp(), working); // a failed change keeps the working one
});
