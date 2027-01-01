// Downloads the speech models once and shares the work between copies of the engine.
import { MODEL_URL, SECOND_MODEL_URL } from './model.js';
import { isSilent, split } from './split.js';

const CACHE = 'voicenote-model';

// Each copy uses one processor core and a few hundred MB of memory.
const isPhone = matchMedia('(pointer: coarse)').matches;
const MOST_ENGINES = isPhone ? 1 : Math.min(3, Math.max(1, navigator.hardwareConcurrency >> 1));

let engines = []; // for the first model
let secondEngine = null;
const models = new Map();

/** Hugging Face sometimes asks busy networks to slow down, so wait a little and try again. */
async function fetchPatiently(url) {
  for (const wait of [3000, 10_000, 0]) {
    const response = await fetch(url);
    if (response.ok) return response;
    if (!wait) throw new Error(`Model download failed: ${response.status}`);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

async function downloadModel(url, onDownload) {
  const cache = await caches.open(CACHE).catch(() => null);
  const saved = await cache?.match(url);
  if (saved) return saved.blob();

  caches.delete('transformers-cache'); // the larger model that earlier versions downloaded
  const response = await fetchPatiently(url);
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
  await cache?.put(url, new Response(blob)).catch(() => {}); // no space: use it this once
  return blob;
}

function ask(worker, message) {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => (data.failed ? reject(new Error('Engine')) : resolve(data.text));
    worker.onerror = reject;
    worker.postMessage(message);
  });
}

async function startEngine(url, onDownload) {
  if (!models.has(url)) models.set(url, await downloadModel(url, onDownload));
  const worker = new Worker(new URL('./speech.worker.js', import.meta.url), { type: 'module' });
  await ask(worker, { model: models.get(url) }).catch((error) => {
    worker.terminate();
    throw error;
  });
  return worker;
}

const join = (texts) => texts.filter(Boolean).join(' ');

/** The second model's version, or an empty text if it doesn't work here. The first is enough. */
async function transcribeAgain(pieces, onDownload) {
  const texts = [];
  try {
    secondEngine ??= await startEngine(SECOND_MODEL_URL, onDownload);
    for (const samples of pieces) {
      if (!isSilent(samples)) texts.push(await ask(secondEngine, { samples }));
    }
    return join(texts);
  } catch (error) {
    console.error(error);
    secondEngine?.terminate();
    secondEngine = null;
    return '';
  }
}

/**
 * Turn 16 kHz mono samples into { text, second }, one version from each model. After an error, the
 * next call starts afresh.
 */
export async function transcribe(samples, { onDownload, onProgress }) {
  const pieces = split(samples);
  const texts = Array(pieces.length).fill('');
  let next = 0;
  let finished = 0;

  const work = async (index) => {
    engines[index] ??= await startEngine(MODEL_URL, onDownload);
    while (next < pieces.length) {
      const i = next++;
      if (!isSilent(pieces[i])) texts[i] = await ask(engines[index], { samples: pieces[i] });
      onProgress(++finished, pieces.length);
    }
  };

  try {
    // Both downloads first, one after the other, so that the progress shown makes sense.
    engines[0] ??= await startEngine(MODEL_URL, onDownload);
    if (!secondEngine) secondEngine = await startEngine(SECOND_MODEL_URL, onDownload).catch(() => null);
    onProgress(0, pieces.length);
    const copies = Math.min(MOST_ENGINES, pieces.length);
    const [second] = await Promise.all([
      transcribeAgain(pieces, onDownload),
      ...Array.from({ length: copies }, (_, index) => work(index)),
    ]);
    return { text: join(texts), second };
  } catch (error) {
    engines.forEach((worker) => worker.terminate());
    engines = [];
    throw error;
  }
}
