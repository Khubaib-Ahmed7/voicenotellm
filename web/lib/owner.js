import { createHash, timingSafeEqual } from 'node:crypto';

// The SHA-256 of the site owner's long random password. If you copy this project, set your own:
// printf %s 'a long random password' | shasum -a 256
const PASSWORD_HASH =
  process.env.OWNER_PASSWORD_HASH ?? 'decabda3c07b412807748ef9acc06654d88b9bcbcda896c965b33cf59cde7584';

export function isOwner(request) {
  const password = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
  const given = createHash('sha256').update(password).digest();
  const expected = Buffer.from(PASSWORD_HASH, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
