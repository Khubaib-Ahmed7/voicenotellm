// The website's "Let Claude start by itself" form.
import { save, Settings } from '../lib/claude.js';
import { reply, withKey } from '../lib/http.js';
import { forgetClaude, readClaude } from '../lib/store.js';

/** Says only whether it is on. The saved token is never sent back. */
export const GET = (request) =>
  withKey(request, async (box) => reply(200, { on: Boolean(await readClaude(box)) }));

export function POST(request) {
  return withKey(request, async (box) => {
    const settings = Settings.safeParse(await request.json().catch(() => null));
    if (!settings.success) {
      return reply(400, { error: 'That doesn’t look right. Copy the Fire URL and the Token again.' });
    }
    await save(box, settings.data);
    return reply(200, { on: true });
  });
}

export function DELETE(request) {
  return withKey(request, async (box) => {
    await forgetClaude(box);
    return reply(200, { on: false });
  });
}
