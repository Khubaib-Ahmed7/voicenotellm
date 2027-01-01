// The website's "Connect WhatsApp" button.
import { reply, withKey } from '../lib/http.js';
import { createCode } from '../lib/store.js';
import { connectLink, isReady } from '../lib/whatsapp.js';

/** Whether the button should be shown. */
export const GET = () => reply(200, { ready: isReady() });

export function POST(request) {
  return withKey(request, async (box) => {
    if (!isReady()) return reply(503, { error: 'WhatsApp is not switched on for this site yet.' });
    return reply(201, { link: connectLink(await createCode(box)) });
  });
}
