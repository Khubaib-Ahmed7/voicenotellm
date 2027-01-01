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

function showNumber(agentNumber) {
  $('connected').hidden = !agentNumber;
  $('agent-number').textContent = agentNumber ?? '';
}

$('login').onsubmit = async (event) => {
  event.preventDefault();
  password = $('password').value.trim();
  const { error, agentNumber } = await ask('GET');
  $('message').textContent = error ?? '';
  if (error) return;
  $('login').hidden = true;
  $('setup').hidden = false;
  $('privacy-address').textContent = `${location.origin}/privacy`;
  showNumber(agentNumber);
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
    showNumber(answer.agentNumber);
    $('expires').hidden = !answer.expires;
    $('expires').textContent = answer.expires
      ? `This token stops working on ${new Date(answer.expires).toLocaleString()}. Paste a lasting one before then.`
      : '';
    $('connected').scrollIntoView({ behavior: 'smooth' });
  }
};

$('turn-off').onclick = async () => {
  const { error } = await ask('DELETE');
  $('message').textContent = error ?? '';
  if (!error) showNumber(null);
};
