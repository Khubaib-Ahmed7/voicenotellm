import '@fontsource-variable/bricolage-grotesque';
import '@fontsource/noto-nastaliq-urdu/arabic-400.css';
import './style.css';
import { decode, isSilent, SAMPLE_RATE, waveform } from './audio.js';

const $ = (id) => document.getElementById(id);
const KEY = 'voicenote-key';
const LANGUAGE = 'voicenote-language';

// --- Transcribing ---

const worker = new Worker(new URL('./transcriber.worker.js', import.meta.url), { type: 'module' });
const waiting = new Map(); // note id -> card
let device;
let nextId = 0;

function showStatus(text, value) {
  $('status').hidden = !text;
  $('status-text').textContent = text ?? '';
  if (value === undefined) $('progress').removeAttribute('value');
  else $('progress').value = value;
}

worker.onmessage = ({ data }) => {
  const card = waiting.get(data.id);
  if (data.type === 'device') {
    device = data.device;
  } else if (data.type === 'download') {
    const mb = (bytes) => Math.round(bytes / 1e6);
    const ready = data.loaded >= data.total;
    showStatus(
      ready
        ? 'Starting the speech model…'
        : `Getting the speech model: ${mb(data.loaded)} of ${mb(data.total)} MB`,
      ready ? undefined : data.loaded / data.total,
    );
  } else if (data.type === 'started') {
    showStatus(null);
    card.setState(
      device === 'webgpu'
        ? 'Transcribing…'
        : 'Transcribing… This browser can’t use your graphics chip, so it may take a few minutes.',
    );
  } else {
    waiting.delete(data.id);
    showStatus(null);
    if (data.type === 'failed') {
      card.setState('This note could not be transcribed. Check your connection, then try again.');
    } else if (data.text) {
      card.setText(data.text);
    } else {
      card.setState('No speech found in this note.');
    }
  }
};

worker.onerror = () => {
  showStatus(null);
  for (const card of waiting.values()) {
    card.setState('The speech model could not run in this browser. Try Chrome or Edge on a computer.');
  }
  waiting.clear();
};

async function addFile(file) {
  const card = createCard(file.name);
  let audio;
  try {
    audio = await decode(file);
  } catch {
    card.setState('This browser can’t open that file. Try Chrome or Edge, or a different file.');
    return;
  }
  card.setAudio(audio);
  if (isSilent(audio)) {
    card.setState('This note is silent.');
    return;
  }
  const id = nextId++;
  waiting.set(id, card);
  if (!device) showStatus('Starting the speech model…');
  worker.postMessage({ id, audio, language: $('language').value }, [audio.buffer]);
}

// --- Transcript cards ---

function createCard(name) {
  const card = $('note-template').content.cloneNode(true).firstElementChild;
  const find = (selector) => card.querySelector(selector);
  const textarea = find('textarea');
  let seconds = 0;
  find('.name').textContent = name;
  $('notes').prepend(card);

  const setState = (text) => {
    find('.state').textContent = text;
    find('.state').hidden = !text;
  };
  const fit = () => {
    textarea.style.height = 'auto';
    textarea.style.height = `${textarea.scrollHeight + 2}px`;
  };
  textarea.addEventListener('input', fit);
  setState('Waiting…');

  find('.copy').onclick = async () => {
    find('.result').textContent = await copy(textarea.value, textarea);
  };
  find('.send').onclick = async () => {
    find('.send').disabled = true;
    find('.result').textContent = 'Sending…';
    const note = { name: name.slice(0, 200), text: textarea.value, seconds };
    const error = await callApi('POST', note);
    find('.send').disabled = false;
    find('.result').textContent = error ?? 'Sent. Now ask Claude to read your latest voice note.';
  };

  return {
    setState,
    setAudio(samples) {
      seconds = samples.length / SAMPLE_RATE;
      const total = Math.round(seconds);
      find('.length').textContent = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
      drawWave(find('.wave'), samples);
    },
    setText(text) {
      setState('');
      textarea.value = text;
      textarea.hidden = find('.actions').hidden = false;
      fit();
      document.fonts.ready.then(fit);
    },
  };
}

function drawWave(svg, samples) {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  const bars = waveform(samples, 60).map((level, i) => {
    const height = Math.max(1, level * 18);
    return `M${i * 4 + 2} ${20 - height}V${20 + height}`;
  });
  path.setAttribute('d', bars.join(''));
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

function showLink() {
  const link = `${location.origin}/api/mcp/${key}`;
  $('link').value = link;
  $('command').textContent = `claude mcp add --scope user --transport http voicenote ${link}`;
}

/** Returns an error message, or null when it worked. */
async function callApi(method, body) {
  try {
    const response = await fetch('/api/notes', {
      method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    if (response.ok) return null;
    return (await response.json()).error;
  } catch {
    return 'Could not reach the site. Check your connection and try again.';
  }
}

$('copy-link').onclick = async () => {
  $('copy-link').textContent = await copy($('link').value, $('link'));
  setTimeout(() => ($('copy-link').textContent = 'Copy link'), 2000);
};

$('delete-notes').onclick = async () => {
  $('manage-status').textContent = (await callApi('DELETE')) ?? 'Your sent notes are deleted.';
};

$('new-link').onclick = async () => {
  const error = await callApi('DELETE');
  if (!error) {
    key = newKey();
    showLink();
  }
  $('manage-status').textContent = error ?? 'New link ready. Update it in Claude.';
};

// --- Choosing files ---

$('file').onchange = (event) => {
  [...event.target.files].forEach(addFile);
  event.target.value = '';
};
$('language').value = localStorage.getItem(LANGUAGE) ?? 'ur';
$('language').onchange = () => localStorage.setItem(LANGUAGE, $('language').value);

const setOver = (over) => $('drop').classList.toggle('over', over);
addEventListener('dragover', (event) => {
  event.preventDefault();
  setOver(true);
});
addEventListener('dragleave', (event) => event.relatedTarget ?? setOver(false));
addEventListener('drop', (event) => {
  event.preventDefault();
  setOver(false);
  [...event.dataTransfer.files].forEach(addFile);
});

showLink();
