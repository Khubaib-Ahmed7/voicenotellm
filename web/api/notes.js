// The website saves and deletes transcripts here, using the visitor's private key.
import { z } from 'zod';
import { addNote, allowSend, deleteNotes, isKey, NotConfigured } from '../lib/store.js';

const MAX_BODY = 100_000;
const Note = z.object({
  name: z.string().max(200),
  text: z.string().trim().min(1).max(20_000),
  seconds: z.number().nonnegative().max(86_400),
});

const reply = (status, body) => Response.json(body, { status });

async function withKey(request, action) {
  const key = request.headers.get('authorization')?.replace(/^Bearer /, '');
  if (!isKey(key)) return reply(401, { error: 'Missing or invalid key.' });
  try {
    return await action(key);
  } catch (error) {
    if (error instanceof NotConfigured) {
      return reply(503, { error: 'The Claude connector is not switched on for this site yet.' });
    }
    console.error(error);
    return reply(500, { error: 'Something went wrong. Please try again.' });
  }
}

export function POST(request) {
  return withKey(request, async (key) => {
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'unknown';
    if (!(await allowSend(ip))) return reply(429, { error: 'Too many notes. Wait a minute.' });

    const body = await request.text();
    if (body.length > MAX_BODY) return reply(413, { error: 'This note is too long.' });
    let json;
    try {
      json = JSON.parse(body);
    } catch {
      return reply(400, { error: 'Invalid note.' });
    }
    const note = Note.safeParse(json);
    if (!note.success) return reply(400, { error: 'This note is empty or too long.' });

    await addNote(key, { ...note.data, at: new Date().toISOString() });
    return reply(201, { ok: true });
  });
}

export function DELETE(request) {
  return withKey(request, async (key) => {
    await deleteNotes(key);
    return reply(200, { ok: true });
  });
}
