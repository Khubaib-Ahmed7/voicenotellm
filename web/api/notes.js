// The website saves and deletes notes here, using the visitor's private key.
import { z } from 'zod';
import { reply, withKey } from '../lib/http.js';
import {
  allowSend,
  disconnect,
  forgetClaude,
  removeAllNotes,
  removeNotes,
  saveNote,
} from '../lib/store.js';

const MAX_BODY = 400_000;
const TOO_LONG = 'This note is too long to send. Copy the text and paste it into Claude instead.';
const Id = z.string().regex(/^[\w-]{8,64}$/);
const Note = z.object({
  id: Id,
  name: z.string().max(200),
  seconds: z.number().nonnegative().max(86_400),
  at: z.number().int().positive(), // when the note was added, so edits keep their place
  text: z.string().trim().min(1).max(100_000).nullable(), // null while it is being transcribed
  second: z.string().trim().max(100_000).optional(), // how another speech model heard it
});

export function POST(request) {
  return withKey(request, async (box) => {
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'unknown';
    if (!(await allowSend(ip))) return reply(429, { error: 'Too many notes. Wait a minute.' });

    const body = await request.text();
    if (body.length > MAX_BODY) return reply(413, { error: TOO_LONG });
    let json;
    try {
      json = JSON.parse(body);
    } catch {
      return reply(400, { error: 'Invalid note.' });
    }
    if (json?.text?.length > 100_000) return reply(413, { error: TOO_LONG });
    const note = Note.safeParse(json);
    if (!note.success) return reply(400, { error: 'This note is empty.' });

    const { id, ...fields } = note.data;
    // A computer with a fast clock must not pin its note above later ones.
    await saveNote(box, id, { ...fields, at: Math.min(fields.at, Date.now()) });
    return reply(201, { ok: true });
  });
}

/** Deletes one note with ?id=, or all of them. With ?retire, WhatsApp and Claude are disconnected too. */
export function DELETE(request) {
  return withKey(request, async (box) => {
    const query = new URL(request.url).searchParams;
    const id = query.get('id');
    if (query.has('retire')) await Promise.all([disconnect(box), forgetClaude(box)]);
    if (id === null) await removeAllNotes(box);
    else if (Id.safeParse(id).success) await removeNotes(box, [id]);
    return reply(200, { ok: true });
  });
}
