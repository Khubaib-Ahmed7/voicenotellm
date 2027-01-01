// Meta calls this address when a message reaches the WhatsApp agent. See WHATSAPP.md.
import { waitUntil } from '@vercel/functions';
import * as speech from '../lib/transcribe.js';
import { config, handleMessage, isReady, isSignedByMeta, ownMessages } from '../lib/whatsapp.js';

/** Meta checks the address once, when it is first set up. */
export function GET(request) {
  const query = new URL(request.url).searchParams;
  const { verifyToken } = config();
  if (!verifyToken || query.get('hub.verify_token') !== verifyToken) {
    return new Response('Wrong verify token', { status: 403 });
  }
  return new Response(query.get('hub.challenge'));
}

export async function POST(request) {
  if (!isReady()) return new Response('Not set up', { status: 503 });
  const body = Buffer.from(await request.arrayBuffer());
  if (!isSignedByMeta(body, request.headers.get('x-hub-signature-256'))) {
    return new Response('Bad signature', { status: 401 });
  }
  // Answer at once, because Meta resends messages that are not acknowledged quickly.
  const work = ownMessages(JSON.parse(body)).map((message) => handleMessage(message, speech));
  waitUntil(Promise.allSettled(work).then((all) => all.forEach((r) => r.reason && console.error(r.reason))));
  return new Response('OK');
}
