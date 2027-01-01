import { boxOf, isKey, NotConfigured } from './store.js';

export const reply = (status, body) => Response.json(body, { status });

/** Runs `action` with the box of notes that belongs to the visitor's private key. */
export async function withKey(request, action) {
  const key = request.headers.get('authorization')?.replace(/^Bearer /, '');
  if (!isKey(key)) return reply(401, { error: 'Missing or invalid key.' });
  try {
    return await action(boxOf(key));
  } catch (error) {
    if (error instanceof NotConfigured) {
      return reply(503, { error: 'The Claude connector is not switched on for this site yet.' });
    }
    console.error(error);
    return reply(500, { error: 'Something went wrong. Please try again.' });
  }
}
