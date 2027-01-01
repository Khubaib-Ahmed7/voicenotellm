// The owner's setup page, protected by the owner's password.
import { z } from 'zod';
import { reply } from '../lib/http.js';
import { connectMeta, SetupError, tokenWorks } from '../lib/meta.js';
import { isOwner } from '../lib/owner.js';
import { forgetWhatsApp, NotConfigured, readHeard } from '../lib/store.js';
import { settings } from '../lib/whatsapp.js';

const id = z.string().trim().regex(/^\d{5,30}$/).optional();
const Keys = z.object({
  token: z.string().trim().regex(/^[\w-]{20,1000}$/),
  appSecret: z.string().trim().regex(/^[0-9a-f]{32}$/i),
  accountId: id,
  phoneId: id,
});

async function asOwner(request, action) {
  if (!isOwner(request)) return reply(401, { error: 'That password isn’t right.' });
  try {
    return await action();
  } catch (error) {
    if (error instanceof SetupError) return reply(400, { error: error.message });
    if (error instanceof NotConfigured) {
      return reply(503, { error: 'Connect the Upstash Redis database in Vercel first.' });
    }
    console.error(error);
    return reply(500, { error: 'Something went wrong. Please try again.' });
  }
}

/** The connected number and whether it works. Saved keys are never sent back. */
export const GET = (request) =>
  asOwner(request, async () => {
    const saved = await settings();
    if (!saved) return reply(200, { agentNumber: null });
    const { agentNumber, expires, token } = saved;
    const [works, heard] = await Promise.all([tokenWorks(token), readHeard()]);
    return reply(200, { agentNumber, expires, works, heard: Boolean(heard) });
  });

export const POST = (request) =>
  asOwner(request, async () => {
    const keys = Keys.safeParse(await request.json().catch(() => null));
    if (!keys.success) {
      const wrong = keys.error.issues[0].path[0];
      const names = { token: 'access token', appSecret: 'app secret', accountId: 'account ID' };
      throw new SetupError(`The ${names[wrong] ?? 'form'} doesn’t look right. Copy it again.`);
    }
    return reply(200, await connectMeta(keys.data, new URL(request.url).origin));
  });

export const DELETE = (request) =>
  asOwner(request, async () => {
    await forgetWhatsApp();
    return reply(200, { agentNumber: null });
  });
