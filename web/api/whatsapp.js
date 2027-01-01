// Meta calls this address when a message reaches the WhatsApp agent. See WHATSAPP.md.
import { waitUntil } from '@vercel/functions';
import { saveHeard } from '../lib/store.js';
import * as speech from '../lib/transcribe.js';
import { handleMessage, isSignedByMeta, messagesIn, settings } from '../lib/whatsapp.js';

/** Meta checks the address once, when it is first set up. */
export async function GET(request) {
  const query = new URL(request.url).searchParams;
  const saved = await settings();
  if (!saved || query.get('hub.verify_token') !== saved.verifyToken) {
    return new Response('Wrong verify token', { status: 403 });
  }
  return new Response(query.get('hub.challenge'));
}

export async function POST(request) {
  const saved = await settings();
  if (!saved) return new Response('Not set up', { status: 503 });
  const body = Buffer.from(await request.arrayBuffer());
  if (!isSignedByMeta(saved, body, request.headers.get('x-hub-signature-256'))) {
    return new Response('Bad signature', { status: 401 });
  }
  const site = new URL(request.url).origin;
  const messages = messagesIn(JSON.parse(body));
  if (messages.length) await saveHeard();
  const work = messages.map((message) =>
    handleMessage(message, speech, site).catch(console.error),
  );
  // Answer at once, because Meta resends messages that are not acknowledged quickly.
  waitUntil(Promise.all(work));
  return new Response('OK');
}
