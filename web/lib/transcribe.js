// Speech to text on the server, for notes forwarded on WhatsApp. The website does this in the
// browser instead, with the same engine and model.
import { createWriteStream, existsSync, readFileSync, renameSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { OggOpusDecoder } from 'ogg-opus-decoder';
import { MODEL_URL, SECOND_MODEL_URL } from '../src/model.js';
import { isSilent, SAMPLE_RATE, split } from '../src/split.js';

const WASM = fileURLToPath(new URL('../src/engine/transcribe.wasm', import.meta.url));

const loading = new Map();
let queue = Promise.resolve();

async function load(url) {
  const file = join(process.env.VOICENOTE_MODEL_DIR ?? tmpdir(), basename(url));
  if (!existsSync(file)) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Model download failed: ${response.status}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(`${file}.part`));
    renameSync(`${file}.part`, file);
  }
  // The engine was built as a classic script, and looks for these when it runs in Node.
  globalThis.require ??= createRequire(import.meta.url);
  globalThis.__dirname ??= import.meta.dirname;
  const { default: createTranscribe } = await import('../src/engine/transcribe.js');
  const engine = await createTranscribe({ locateFile: () => WASM, print() {}, printErr() {} });
  engine.FS.writeFile('/model.gguf', readFileSync(file));
  const status = engine.ccall('tc_load', 'number', ['string'], ['/model.gguf']);
  engine.FS.unlink('/model.gguf');
  if (status !== 0) throw new Error(`The model did not load: ${status}`);
  return engine;
}

function run(engine, samples) {
  const pointer = engine._malloc(samples.length * 4);
  engine.HEAPF32.set(samples, pointer / 4);
  const types = ['number', 'number', 'string'];
  const text = engine.ccall('tc_run', 'string', types, [pointer, samples.length, 'ur']);
  engine._free(pointer);
  return text.trim();
}

/** WhatsApp voice notes are Opus in an Ogg file. Returns 16 kHz mono samples. */
export async function decode(bytes) {
  const decoder = new OggOpusDecoder({ sampleRate: SAMPLE_RATE, forceStereo: false });
  await decoder.ready;
  const { channelData, samplesDecoded } = await decoder.decodeFile(bytes);
  decoder.free();
  if (!samplesDecoded) throw new Error('Not an Ogg Opus file');
  return channelData[0];
}

async function engineFor(url) {
  if (!loading.has(url)) loading.set(url, load(url));
  return loading.get(url).catch((error) => {
    loading.delete(url);
    throw error;
  });
}

async function hear(url, pieces, deadline) {
  const engine = await engineFor(url);
  const texts = [];
  for (const piece of pieces) {
    if (Date.now() > deadline) throw new Error('Out of time');
    texts.push(run(engine, piece));
    await new Promise(setImmediate); // the engine blocks, so let other requests through
  }
  return texts.filter(Boolean).join(' ');
}

/** How each model heard it. Without the second one, the first is still useful. */
async function transcribeNow(samples, deadline) {
  const pieces = split(samples).filter((piece) => !isSilent(piece));
  const text = await hear(MODEL_URL, pieces, deadline);
  const second = await hear(SECOND_MODEL_URL, pieces, deadline).catch((error) => {
    console.error(error);
    return '';
  });
  return { text, second };
}

/** One note at a time, because there is one processor core. */
export function transcribe(samples, deadline) {
  const result = queue.then(() => transcribeNow(samples, deadline));
  queue = result.catch(() => {});
  return result;
}
