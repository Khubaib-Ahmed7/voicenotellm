// Downloads the speech model once and shares the work between copies of the engine.
import { isSilent, split } from './split.js';

// Urdu GigaAM by Muhammad Umair Mukati (MIT). Writes English words in English letters.
const MODEL_URL =
  'https://huggingface.co/umairmukati/urdu-gigaam/resolve/a598e92814dbdcf272ac79bc0c6ef23eb3c2d0bf/urdu-gigaam-Q8_0.gguf';
const CACHE = 'voicenote-model';

// Each copy uses one processor core and a few hundred MB of memory.
const isPhone = matchMedia('(pointer: coarse)').matches;
const MOST_ENGINES = isPhone ? 1 : Math.min(3, Math.max(1, navigator.hardwareConcurrency >> 1));

let engines = [];
let model;

async function downloadModel(onDownload) {
  const cache = await caches.open(CACHE).catch(() => null);
  const saved = await cache?.match(MODEL_URL);
  if (saved) return saved.blob();

  caches.delete('transformers-cache'); // the larger model that earlier versions downloaded
  const response = await fetch(MODEL_URL);
  if (!response.ok) throw new Error(`Model download failed: ${response.status}`);
  const total = Number(response.headers.get('Content-Length'));
  const chunks = [];
  let loaded = 0;
  for (const reader = response.body.getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onDownload(loaded, total);
  }
  const blob = new Blob(chunks);
  if ((total && loaded !== total) || (await blob.slice(0, 4).text()) !== 'GGUF') {
    throw new Error('The model download was incomplete');
  }
  await cache?.put(MODEL_URL, new Response(blob)).catch(() => {}); // no space: use it this once
  return blob;
}

function ask(worker, message) {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => (data.failed ? reject(new Error('Engine')) : resolve(data.text));
    worker.onerror = reject;
    worker.postMessage(message);
  });
}

async function startEngine() {
  const worker = new Worker(new URL('./speech.worker.js', import.meta.url), { type: 'module' });
  engines.push(worker);
  await ask(worker, { model });
}

/** Turn 16 kHz mono samples into text. After an error, the next call starts afresh. */
export async function transcribe(samples, { onDownload, onProgress }) {
  const pieces = split(samples);
  const texts = Array(pieces.length).fill('');
  let next = 0;
  let finished = 0;

  const work = async (index) => {
    if (!engines[index]) await startEngine();
    while (next < pieces.length) {
      const i = next++;
      if (!isSilent(pieces[i])) texts[i] = await ask(engines[index], { samples: pieces[i] });
      onProgress(++finished, pieces.length);
    }
  };

  try {
    model ??= await downloadModel(onDownload);
    onProgress(0, pieces.length);
    const copies = Math.min(MOST_ENGINES, pieces.length);
    await Promise.all(Array.from({ length: copies }, (_, index) => work(index)));
    return texts.filter(Boolean).join(' ');
  } catch (error) {
    engines.forEach((worker) => worker.terminate());
    engines = [];
    throw error;
  }
}
