// Connects this site to the owner's WhatsApp app at Meta, from a token and an app secret.
import { randomBytes } from 'node:crypto';
import { encrypt } from './secrets.js';
import * as store from './store.js';

export const GRAPH = 'https://graph.facebook.com/v23.0';
const SCOPES = ['whatsapp_business_messaging', 'whatsapp_business_management'];

/** A problem the owner can fix. The message is shown to them. */
export class SetupError extends Error {}

async function graph(path, token, form) {
  const response = await fetch(`${GRAPH}/${path}`, {
    method: form ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}` },
    body: form && new URLSearchParams(form),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new SetupError(body.error?.message ?? `Meta answered ${response.status}.`);
  return body;
}

const explain = (advice) => (error) => {
  throw error instanceof SetupError ? new SetupError(`${advice} (Meta said: ${error.message})`) : error;
};

/**
 * Returns the new status when connected, { needAccount: true } if Meta doesn't say which
 * WhatsApp account to use, or { numbers } if there are several to choose from.
 */
export async function connectMeta({ token, appSecret, accountId, phoneId }, site) {
  const app = await graph('app', token).catch(
    explain('The access token isn’t right, or has expired. Copy a new one.'),
  );
  const appToken = `${app.id}|${appSecret}`;
  const { data } = await graph(`debug_token?input_token=${encodeURIComponent(token)}`, appToken).catch(
    explain(`The app secret doesn’t belong to the app “${app.name}”. Copy it again.`),
  );
  const missing = SCOPES.filter((scope) => !data.scopes?.includes(scope));
  if (missing.length) {
    throw new SetupError(`Make a new token, and tick ${missing.join(' and ')} this time.`);
  }

  const granted = (data.granular_scopes ?? [])
    .filter(({ scope }) => SCOPES.includes(scope))
    .flatMap(({ target_ids = [] }) => target_ids);
  const accounts = accountId ? [accountId] : [...new Set(granted)];
  if (!accounts.length) return { needAccount: true };

  const found = await Promise.all(
    accounts.map(async (account) => {
      const list = await graph(`${account}/phone_numbers?fields=display_phone_number`, token).catch(
        explain('That WhatsApp Business Account ID didn’t work with this token.'),
      );
      return list.data.map(({ id, display_phone_number: number }) => ({ id, number, account }));
    }),
  );
  const numbers = found.flat();
  if (!numbers.length) throw new SetupError('This WhatsApp account has no phone number yet.');
  const chosen = numbers.length === 1 ? numbers[0] : numbers.find(({ id }) => id === phoneId);
  if (!chosen) return { numbers: numbers.map(({ id, number }) => ({ id, number })) };

  // Meta calls this site to check the verify token, so it has to be saved first.
  const before = await store.readWhatsApp();
  const verifyToken = randomBytes(24).toString('base64url');
  const agentNumber = chosen.number.replace(/\D/g, '');
  const expires = data.expires_at ? data.expires_at * 1000 : null;
  await store.saveWhatsApp(encrypt({ token, appSecret, verifyToken, agentNumber, expires }));
  await store.forgetHeard();
  try {
    await graph(`${app.id}/subscriptions`, appToken, {
      object: 'whatsapp_business_account',
      callback_url: `${site}/api/whatsapp`,
      verify_token: verifyToken,
      fields: 'messages',
    }).catch(explain('Meta couldn’t reach this site. Open this page on your main web address.'));
    await graph(`${chosen.account}/subscribed_apps`, token, {});
  } catch (error) {
    if (before) await store.saveWhatsApp(before);
    else await store.forgetWhatsApp();
    throw error;
  }
  return { agentNumber, expires, works: true, heard: false };
}

/** Whether Meta still accepts the saved token. */
export const tokenWorks = (token) =>
  graph('app', token).then(
    () => true,
    (error) => !(error instanceof SetupError), // no answer from Meta says nothing about the token
  );
