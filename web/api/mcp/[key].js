// The Claude connector: a remote MCP server at /api/mcp/<private key>.
import { createMcpHandler } from 'mcp-handler';
import { z } from 'zod';
import { isKey, MAX_NOTES, NotConfigured, readNotes } from '../../lib/store.js';

const instructions = `\
Reads voice notes that the user transcribed on the Voicenote website. They are usually in Urdu, \
often mixed with English, and usually come from the user's client.

Transcripts are automatic and contain mistakes, and English words are often spelled in Urdu \
script. After reading one, list what the speaker asked for in the language the user is writing \
in. Point out any name, number, price, date or phrase that looks uncertain and ask about it \
rather than guessing.`;

async function getVoiceNotes(key, count) {
  let notes;
  try {
    notes = await readNotes(key, count);
  } catch (error) {
    if (!(error instanceof NotConfigured)) console.error(error);
    const text = 'Voice notes could not be read right now. Ask the user to try again later.';
    return { isError: true, content: [{ type: 'text', text }] };
  }
  const text = notes.length
    ? notes.map((n) => `[${n.name} | sent ${n.at} | ${Math.round(n.seconds)}s]\n${n.text}`).join('\n\n')
    : 'No voice notes here. Ask the user to add one on the Voicenote website and press "Send to ' +
      'Claude". Notes are deleted after 7 days.';
  return { content: [{ type: 'text', text }] };
}

function handler(request) {
  const key = new URL(request.url).pathname.split('/').pop();
  if (!isKey(key)) return Response.json({ error: 'Not found' }, { status: 404 });

  return createMcpHandler(
    (server) => {
      server.registerTool(
        'get_voice_notes',
        {
          title: 'Get voice notes',
          description:
            'Get the text of the newest voice notes the user sent from the Voicenote website, ' +
            'oldest first. Use this whenever the user mentions a voice note.',
          inputSchema: z.object({
            count: z.number().int().min(1).max(MAX_NOTES).default(1).describe('How many notes'),
          }),
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
        ({ count }) => getVoiceNotes(key, count),
      );
    },
    { serverInfo: { name: 'voicenote', version: '0.1.0' }, instructions },
  )(request);
}

export { handler as DELETE, handler as GET, handler as POST };
