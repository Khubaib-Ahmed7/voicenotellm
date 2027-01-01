import '@fontsource-variable/bricolage-grotesque';
import '@fontsource/noto-nastaliq-urdu/arabic-400.css';
import './style.css';
import { decode, waveform } from './audio.js';
import { transcribe } from './speech.js';
import { isSilent, SAMPLE_RATE } from './split.js';

const $ = (id) => document.getElementById(id);
const KEY = 'voicenote-key';
const TITLE = document.title;

// --- Transcribing, one note at a time ---

const queue = [];
let current = null;

function showStatus(text, value) {
  $('status').hidden = !text;
  $('status-text').textContent = text ?? '';
  if (value === undefined) $('progress').removeAttribute('value');
  else $('progress').value = value;
}

const mb = (bytes) => Math.round(bytes / 1e6);
const report = {
  onDownload(loaded, total) {
    showStatus(
      `Downloading the speech models (first time only): ${mb(loaded)} of ${mb(total)} MB`,
      total ? loaded / total : undefined,
    );
  },
  onProgress(done, total) {
    showStatus(null);
    const percent = total > 1 ? ` ${Math.round((done / total) * 100)}%` : '';
    current.setState(`Transcribing…${percent}`);
  },
};

async function transcribeNotes() {
  showTitle();
  if (current) return;
  while ((current = queue.shift())) {
    current.setState('Getting ready…');
    let result = null;
    for (let attempt = 1; !result && attempt <= 2; attempt++) {
      result = await transcribe(current.audio, report).catch((error) => {
        console.error(error);
        return null;
      });
    }
    showStatus(null);
    if (result) current.finish(result);
    else current.fail();
  }
  showTitle();
}

function enqueue(note) {
  queue.push(note);
  transcribeNotes();
}

// The tab title shows progress, so you can wait in another tab.
function showTitle() {
  const busy = current || queue.length || [...notes].some((note) => note.sending);
  const unsent = [...notes].some((note) => note.unsent);
  const state = busy ? 'Working…' : unsent ? 'Not sent' : notes.size ? 'Ready' : '';
  document.title = state ? `${state} | ${TITLE}` : TITLE;
}

// --- Notes ---

const notes = new Set();
let adding = Promise.resolve();

/** Notes are read in the order they were added, however long each takes to open. */
function addFiles(files) {
  $('paste-help').hidden = true;
  const added = [...files].map((file) => [file, createNote(file.name)]);
  for (const [file, note] of added) adding = adding.then(() => openFile(file, note));
}

async function openFile(file, note) {
  let audio;
  try {
    audio = await decode(file);
  } catch {
    note.setState('Couldn’t open this file. Try Chrome or Edge, or another file.');
    return;
  }
  note.setAudio(audio);
  if (isSilent(audio)) {
    note.setState('There’s no sound in this note.');
    return;
  }
  note.announce();
  enqueue(note);
}

let lastTime = 0;

function createNote(name) {
  const card = $('note-template').content.cloneNode(true).firstElementChild;
  const find = (selector) => card.querySelector(selector);
  const textarea = find('textarea');
  const id = crypto.randomUUID();
  const at = (lastTime = Math.max(Date.now(), lastTime + 1)); // keeps notes in order
  let seconds = 0;
  let sends = Promise.resolve();

  find('.name').textContent = name;
  $('notes').prepend(card);

  const fit = () => {
    textarea.style.height = 'auto';
    textarea.style.height = `${textarea.scrollHeight + 2}px`;
  };
  let heard = {};
  // A correction replaces both versions.
  const upload = (text) => {
    const second = text === heard.text ? heard.second : undefined;
    return callApi('POST', { id, at, name: name.slice(0, 200), seconds, text, second });
  };

  const note = {
    audio: null,
    sending: false,
    unsent: false,
    sent: false,
    announced: false,
    id,

    setState(text) {
      find('.state').textContent = text;
      find('.state').hidden = !text;
    },

    setAudio(samples) {
      note.audio = samples;
      seconds = samples.length / SAMPLE_RATE;
      const total = Math.round(seconds);
      find('.length').textContent = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
      drawWave(find('.wave'), samples);
    },

    /** Lets Claude say that a note is on its way, instead of reading an older one. */
    announce() {
      note.announced = true;
      sends = sends.then(() => upload(null));
    },

    withdraw() {
      note.announced = false;
      sends = sends.then(() => callApi('DELETE', undefined, `?id=${id}`));
    },

    finish(result) {
      const { text } = result;
      heard = result;
      note.audio = null;
      if (!text) {
        note.setState('Couldn’t hear anyone speaking.');
        note.withdraw();
        return;
      }
      note.setState('');
      textarea.value = text;
      find('.raw').hidden = find('.actions').hidden = false;
      note.send();
    },

    fail() {
      note.setState('That didn’t work. Check your internet and try again.');
      find('.retry').hidden = false;
      note.unsent = true;
      note.withdraw();
    },

    async send() {
      note.sending = true;
      find('.send').disabled = true;
      find('.result').textContent = 'Sending…';
      showTitle();
      const error = await (sends = sends.then(() => upload(textarea.value)));
      note.sending = false;
      note.unsent = Boolean(error);
      note.sent ||= !error;
      if (!error) note.announced = false;
      find('.send').disabled = false;
      find('.send').hidden = !error;
      find('.result').textContent = error ?? 'Sent. Now type “read” in Claude.';
      showTitle();
    },
  };

  find('.raw').ontoggle = fit;
  textarea.oninput = () => {
    fit();
    if (note.sent) find('.result').textContent = 'Click outside the text to send your correction.';
  };
  textarea.onchange = () => note.sent && note.send();
  find('.send').onclick = note.send;
  find('.copy').onclick = async () => {
    find('.result').textContent = await copy(forClaude(textarea.value, heard), textarea);
  };
  find('.retry').onclick = () => {
    find('.retry').hidden = true;
    note.unsent = false;
    note.setState('In line…');
    note.announce();
    enqueue(note);
  };

  note.setState('In line…');
  notes.add(note);
  return note;
}

addEventListener('beforeunload', (event) => {
  if (current || queue.length || [...notes].some((note) => note.sending || note.unsent)) {
    event.preventDefault();
  }
});

// Leaving the page: unfinished notes are not coming, so Claude should stop waiting for them.
addEventListener('pagehide', () => {
  for (const { announced, id } of notes) {
    if (!announced) continue;
    fetch(`/api/notes?id=${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${key}` },
      keepalive: true,
    });
  }
});

function drawWave(svg, samples) {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  const bars = waveform(samples, 60).map((level, i) => {
    const height = Math.max(1, level * 18);
    return `M${i * 4 + 2} ${20 - height}V${20 + height}`;
  });
  path.setAttribute('d', bars.join(''));
  svg.replaceChildren(path);
}

/** What to paste into a chat that isn't connected: everything Claude needs to get it right. */
function forClaude(text, heard) {
  const isCorrected = text !== heard.text;
  const versions =
    isCorrected || !heard.second
      ? text
      : `Version A (better at Urdu, misspells English):\n${text}\n\n` +
        `Version B (often writes English by its sound):\n${heard.second}`;
  return `This is a voice note in mixed Urdu and English, typed out automatically, so it has mistakes.
Work out what was really said${heard.second && !isCorrected ? ' by comparing the two versions by sound and meaning' : ''}. Then give me, in English:
1. a full translation
2. a checklist of what the person wants
3. questions about anything unclear, above all names, numbers, prices and dates
4. a short reply I can send

${versions}`;
}

async function copy(text, field) {
  try {
    await navigator.clipboard.writeText(text);
    return 'Copied.';
  } catch {
    field.select();
    return 'Press Ctrl+C or ⌘C to copy.';
  }
}

// --- Claude connector ---

function newKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const key = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_');
  localStorage.setItem(KEY, key);
  return key;
}

let key = localStorage.getItem(KEY) ?? newKey();

function useKey(chosen) {
  key = chosen;
  localStorage.setItem(KEY, key);
  showLink();
  if (!$('whatsapp').hidden) showClaude();
}

function showLink() {
  const link = `${location.origin}/api/mcp/${key}`;
  $('link').value = link;
  $('mac-command').textContent =
    'curl -fsSL https://raw.githubusercontent.com/Khubaib-Ahmed7/voicenotellm/main/install.sh' +
    ` | bash -s -- ${link}`;
  $('command').textContent = `claude mcp add --scope user --transport http voicenote ${link}`;
}

/** Returns an error message, or null when it worked. Tries 3 times if the site can't be reached. */
async function callApi(method, body, query = '', usingKey = key) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`/api/notes${query}`, {
        method,
        headers: { Authorization: `Bearer ${usingKey}`, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      if (response.ok) return null;
      if (response.status < 500 || response.status === 503) return (await response.json()).error;
    } catch {
      // No connection: fall through and try again.
    }
    if (attempt === 3) return 'Couldn’t send it. Check your internet and try again.';
    await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
  }
}

function copyButton(button, getText) {
  const label = button.textContent;
  button.onclick = async () => {
    button.textContent = await copy(getText(), $('link'));
    setTimeout(() => (button.textContent = label), 2000);
  };
}
copyButton($('copy-link'), () => $('link').value);
copyButton($('copy-mac'), () => $('mac-command').textContent);
copyButton($('copy-instructions'), () => $('instructions').textContent);

$('delete-notes').onclick = async () => {
  $('manage-status').textContent = (await callApi('DELETE')) ?? 'Deleted.';
};

$('new-link').onclick = async () => {
  // Switch first, so a note that finishes meanwhile goes to the new link.
  const oldKey = key;
  key = newKey();
  showLink();
  const error = await callApi('DELETE', undefined, '?retire', oldKey);
  if (error) useKey(oldKey);
  $('manage-status').textContent = error ?? 'Your link has changed. Put the new one in Claude.';
};

$('old-link-form').onsubmit = (event) => {
  event.preventDefault();
  const found = $('old-link').value.trim().match(/\/api\/mcp\/([\w-]{32})$/);
  if (found) {
    useKey(found[1]);
    $('old-link').value = '';
    for (const note of notes) {
      if (note.sent) note.send();
      else if (note.announced) note.announce();
    }
  }
  $('manage-status').textContent = found
    ? 'Done. This browser now uses that link.'
    : 'That isn’t a Voicenote link. Copy the whole thing and try again.';
};

// --- WhatsApp ---

fetch('/api/connect')
  .then((response) => response.json())
  .then(({ ready }) => {
    $('whatsapp').hidden = !ready;
    if (ready) showClaude();
  })
  .catch(() => {}); // the rest of the page works without it

async function ask(address, method, body) {
  const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const response = await fetch(address, { method, headers, body: body && JSON.stringify(body) });
  return response.json();
}

$('connect-whatsapp').onclick = async () => {
  $('whatsapp-status').textContent = 'Opening WhatsApp…';
  try {
    const { link, error } = await ask('/api/connect', 'POST');
    $('whatsapp-status').textContent = error ?? 'Press Send in WhatsApp to finish.';
    if (link) location.href = link;
  } catch {
    $('whatsapp-status').textContent = 'Couldn’t open it. Check your internet and try again.';
  }
};

/** Changes the Claude setting, or only looks it up, and shows whether it is on. */
async function showClaude(method = 'GET', body) {
  const { on, error } = await ask('/api/claude', method, body).catch(() => ({
    error: 'Couldn’t reach the site. Check your internet and try again.',
  }));
  if (!error) $('claude-off').hidden = !on;
  $('claude-status').textContent =
    error ?? (on ? 'On. Forward something and Claude starts.' : method === 'DELETE' ? 'Off.' : '');
  return !error;
}

$('claude-form').onsubmit = async (event) => {
  event.preventDefault();
  const settings = { url: $('claude-url').value, token: $('claude-token').value };
  if (await showClaude('POST', settings)) event.target.reset();
};
$('claude-off').onclick = () => showClaude('DELETE');

// Ask the browser not to clear the link and the speech model when space runs low.
navigator.storage?.persist?.();

// --- Choosing files ---

$('file').onchange = (event) => {
  addFiles(event.target.files);
  event.target.value = '';
};


addEventListener('paste', (event) => {
  const { files } = event.clipboardData;
  if (files.length) {
    event.preventDefault();
    addFiles(files);
  } else if (!event.target.closest?.('textarea, input')) {
    $('paste-help').hidden = false;
  }
});

const setOver = (over) => $('drop').classList.toggle('over', over);
addEventListener('dragover', (event) => {
  event.preventDefault();
  setOver(true);
});
addEventListener('dragleave', (event) => event.relatedTarget ?? setOver(false));
addEventListener('drop', (event) => {
  event.preventDefault();
  setOver(false);
  addFiles(event.dataTransfer.files);
});

showLink();
