import '@fontsource-variable/bricolage-grotesque';
import './style.css';

const $ = (id) => document.getElementById(id);
let password;

async function ask(method, body) {
  try {
    const response = await fetch('/api/setup', {
      method,
      headers: { Authorization: `Bearer ${password}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    return await response.json();
  } catch {
    return { error: 'Couldn’t reach the site. Check your internet and try again.' };
  }
}

let checking;

/** Shows what works and what to do next, until the first message has arrived. */
function showState({ agentNumber, expires, works, heard }) {
  clearTimeout(checking);
  $('connected').hidden = !agentNumber;
  if (!agentNumber) return;
  $('agent-number').textContent = `+${agentNumber}`;
  const time = (at) => new Date(at).toLocaleString();
  const checks = [
    works
      ? '✓ Meta accepts your token.'
      : '✗ Your token has stopped working. Paste a new one below.',
    works && expires && `Your token stops working on ${time(expires)}. Paste a lasting one before then.`,
    heard
      ? '✓ Messages are arriving.'
      : 'Waiting for the first message. Open your website, tap Connect WhatsApp and press Send. If ' +
        'nothing happens, set the app to Live at the top of the Meta page.',
    'With Meta’s free test number, only the people you add under “To” can use it, 5 at most.',
  ];
  $('checks').replaceChildren(
    ...checks.filter(Boolean).map((text) => {
      const item = document.createElement('li');
      item.textContent = text;
      return item;
    }),
  );
  $('state').textContent = works && heard ? 'WhatsApp is on' : works ? 'Almost done' : 'Not working';
  if (works && !heard) checking = setTimeout(refresh, 5000);
}

async function refresh() {
  const state = await ask('GET');
  if (!state.error) showState(state);
}

$('login').onsubmit = async (event) => {
  event.preventDefault();
  password = $('password').value.trim();
  const state = await ask('GET');
  $('message').textContent = state.error ?? '';
  if (state.error) return;
  $('login').hidden = true;
  $('setup').hidden = false;
  $('privacy-address').textContent = `${location.origin}/privacy`;
  showState(state);
};

$('keys').onsubmit = async (event) => {
  event.preventDefault();
  $('save').disabled = true;
  $('result').textContent = 'Connecting…';
  const answer = await ask('POST', {
    token: $('token').value,
    appSecret: $('app-secret').value,
    accountId: $('account').value.trim() || undefined,
    phoneId: $('number').value || undefined,
  });
  $('save').disabled = false;

  if (answer.needAccount) {
    $('account-field').hidden = false;
    $('result').textContent = 'One more thing: fill in the WhatsApp Business Account ID.';
  } else if (answer.numbers) {
    const options = answer.numbers.map(({ id, number }) => new Option(number, id));
    $('number').replaceChildren(...options);
    $('number-field').hidden = false;
    $('result').textContent = 'You have several numbers. Choose one and press Connect again.';
  } else if (answer.error) {
    $('result').textContent = answer.error;
  } else {
    event.target.reset();
    $('account-field').hidden = $('number-field').hidden = true;
    $('number').replaceChildren();
    $('result').textContent = '';
    showState(answer);
    $('connected').scrollIntoView({ behavior: 'smooth' });
  }
};

$('turn-off').onclick = async () => {
  const { error } = await ask('DELETE');
  $('message').textContent = error ?? '';
  if (!error) showState({});
};
