import '@fontsource-variable/libre-franklin';
import '@fontsource/noto-nastaliq-urdu/arabic-400.css';
import './style.css';
import { decode, SAMPLE_RATE, waveform } from './audio.js';
import { isSilent } from './recognise.js';

const $ = (id) => document.getElementById(id);
const KEY = 'voicenote-key';
const LANGUAGE = 'voicenote-language';
const AUTO_SEND = 'voicenote-auto-send';
const TITLE = document.title;

// --- Transcribing, one note at a time ---

const queue = [];
let current = null;
let worker = null;
let device = null;
let cpuOnly = false;

function showStatus(text, value) {
  $('status').hidden = !text;
  $('status-text').textContent = text ?? '';
  if (value === undefined) $('progress').removeAttribute('value');
  else $('progress').value = value;
}

function startWorker() {
  worker = new Worker(new URL('./transcriber.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = onWorkerMessage;
  worker.onerror = () => onFailure(true);
}

function transcribe(note) {
  queue.push(note);
  transcribeNext();
}

function transcribeNext() {
  showTitle();
  if (current || !queue.length) return;
  current = queue.shift();
  if (!worker) startWorker();
  if (!device) showStatus('Getting ready…');
  worker.postMessage({ audio: current.audio, language: current.language, cpuOnly });
}

function onWorkerMessage({ data }) {
  if (data.type === 'device') {
    device = data.device;
  } else if (data.type === 'download') {
    showDownload(data);
  } else if (data.type === 'progress') {
    showStatus(null);
    const part = data.total > 1 ? ` Part ${data.done + 1} of ${data.total}…` : '';
    const slow = device === 'webgpu' ? '' : ' This may take a few minutes on this computer.';
    current.setState(`Transcribing.${part}${slow}`);
  } else if (data.type === 'done') {
    const note = current;
    current = null;
    note.finish(data.text);
    transcribeNext();
  } else if (data.type === 'failed') {
    onFailure(data.downloaded);
  }
}

function showDownload({ loaded, total }) {
  const mb = (bytes) => Math.round(bytes / 1e6);
  if (loaded < total) {
    showStatus(
      `Downloading the speech model (first time only): ${mb(loaded)} of ${mb(total)} MB`,
      loaded / total,
    );
  } else {
    showStatus('Getting ready…');
  }
}

/** Start over with a new worker. The note gets one more try, without the graphics chip. */
function onFailure(modelDownloaded) {
  worker.terminate();
  worker = null;
  showStatus(null);
  if (device === 'webgpu' && modelDownloaded) cpuOnly = true;
  device = null;
  const note = current;
  current = null;
  if (note && !note.retried) {
    note.retried = true;
    queue.unshift(note);
  } else {
    note?.fail();
  }
  transcribeNext();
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
  transcribe(note);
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
    textarea.style.height = `${textarea.scrollHeight}px`;
  };
  const upload = (text) => callApi('POST', { id, at, name: name.slice(0, 200), seconds, text });

  const note = {
    language: $('language').value,
    audio: null,
    retried: false,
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
      if (!$('auto-send').checked) return;
      note.announced = true;
      $('open').hidden = false;
      sends = sends.then(() => upload(null));
    },

    withdraw() {
      note.announced = false;
      sends = sends.then(() => callApi('DELETE', undefined, `?id=${id}`));
    },

    finish(text) {
      note.audio = null;
      if (!text) {
        note.setState('Couldn’t hear anyone speaking.');
        note.withdraw();
        return;
      }
      note.setState('');
      textarea.value = text;
      textarea.hidden = find('.actions').hidden = false;
      fit();
      document.fonts.ready.then(fit);
      if ($('auto-send').checked) note.send();
      else note.withdraw();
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
      find('.send').textContent = error ? 'Try sending again' : 'Send again';
      find('.result').textContent = error ?? 'Sent. Now type “read” in Claude.';
      showTitle();
    },
  };

  textarea.oninput = () => {
    fit();
    if (note.sent) find('.result').textContent = 'Click outside the text to send your correction.';
  };
  textarea.onchange = () => note.sent && note.send();
  find('.send').onclick = note.send;
  find('.copy').onclick = async () => {
    find('.result').textContent = await copy(textarea.value, textarea);
  };
  find('.retry').onclick = () => {
    find('.retry').hidden = true;
    note.unsent = false;
    note.setState('In line…');
    note.announce();
    transcribe(note);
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

/** Runs right to left like the text, and is drawn to scale: a full line is a minute. */
function drawWave(svg, samples) {
  const seconds = samples.length / SAMPLE_RATE;
  const count = Math.min(120, Math.max(8, Math.round(seconds * 2)));
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  const bars = waveform(samples, count).map((level, i) => {
    const height = Math.max(1, level * 18);
    return `M${(count - 1 - i) * 4 + 2} ${20 - height}V${20 + height}`;
  });
  path.setAttribute('d', bars.join(''));
  svg.setAttribute('viewBox', `0 0 ${count * 4} 40`);
  svg.style.width = `${Math.min(100, (seconds / 60) * 100)}%`;
  svg.replaceChildren(path);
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
}

function showLink() {
  const link = `${location.origin}/api/mcp/${key}`;
  $('link').value = link;
  $('command').textContent = `claude mcp add --scope user --transport http voicenote ${link}`;
  $('watch-command').textContent = `voicenote-mcp watch ${link}`;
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

$('copy-link').onclick = async () => {
  $('copy-link').textContent = await copy($('link').value, $('link'));
  setTimeout(() => ($('copy-link').textContent = 'Copy link'), 2000);
};

$('delete-notes').onclick = async () => {
  $('manage-status').textContent = (await callApi('DELETE')) ?? 'Deleted.';
};

$('new-link').onclick = async () => {
  // Switch first, so a note that finishes meanwhile goes to the new link.
  const oldKey = key;
  key = newKey();
  showLink();
  const error = await callApi('DELETE', undefined, '', oldKey);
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

// Ask the browser not to clear the link and the speech model when space runs low.
navigator.storage?.persist?.();

// --- Choosing files ---

$('file').onchange = (event) => {
  addFiles(event.target.files);
  event.target.value = '';
};
$('language').value = localStorage.getItem(LANGUAGE) ?? 'ur';
$('language').onchange = () => localStorage.setItem(LANGUAGE, $('language').value);

$('auto-send').checked = localStorage.getItem(AUTO_SEND) !== 'off';
$('auto-send').onchange = () => {
  localStorage.setItem(AUTO_SEND, $('auto-send').checked ? 'on' : 'off');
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
