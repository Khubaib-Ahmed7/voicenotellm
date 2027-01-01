// The website's "Connect WhatsApp" button.
import { reply, withKey } from '../lib/http.js';
import { createCode } from '../lib/store.js';
import { connectLink, settings } from '../lib/whatsapp.js';

/** Whether the button should be shown. */
export async function GET() {
  const ready = Boolean(await settings().catch(() => null));
  return reply(200, { ready });
}

export function POST(request) {
  return withKey(request, async (box) => {
    const saved = await settings();
    if (!saved) return reply(503, { error: 'WhatsApp is not switched on for this site yet.' });
    return reply(201, { link: connectLink(saved, await createCode(box)) });
  });
}
