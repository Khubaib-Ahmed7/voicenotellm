// Speech to text on the server, for notes forwarded on WhatsApp. The website does this in the
// browser instead, with the same engine and model.
import { createWriteStream, existsSync, readFileSync, renameSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { OggOpusDecoder } from 'ogg-opus-decoder';
import { MODEL_URL } from '../src/model.js';
import { isSilent, SAMPLE_RATE, split } from '../src/split.js';

const WASM = fileURLToPath(new URL('../src/engine/transcribe.wasm', import.meta.url));
const MODEL_FILE = process.env.VOICENOTE_MODEL_FILE ?? join(tmpdir(), 'voicenote-model.gguf');

let loading;
let queue = Promise.resolve();

async function load() {
  if (!existsSync(MODEL_FILE)) {
    const response = await fetch(MODEL_URL);
    if (!response.ok) throw new Error(`Model download failed: ${response.status}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(`${MODEL_FILE}.part`));
    renameSync(`${MODEL_FILE}.part`, MODEL_FILE);
  }
  // The engine was built as a classic script, and looks for these when it runs in Node.
  globalThis.require ??= createRequire(import.meta.url);
  globalThis.__dirname ??= import.meta.dirname;
  const { default: createTranscribe } = await import('../src/engine/transcribe.js');
  const engine = await createTranscribe({ locateFile: () => WASM, print() {}, printErr() {} });
  engine.FS.writeFile('/model.gguf', readFileSync(MODEL_FILE));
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

async function transcribeNow(samples, deadline) {
  loading ??= load();
  const engine = await loading.catch((error) => {
    loading = undefined;
    throw error;
  });
  const texts = [];
  for (const piece of split(samples)) {
    if (Date.now() > deadline) throw new Error('Out of time');
    if (!isSilent(piece)) texts.push(run(engine, piece));
    await new Promise(setImmediate); // the engine blocks, so let other requests through
  }
  return texts.filter(Boolean).join(' ');
}

/** One note at a time, because there is one processor core. */
export function transcribe(samples, deadline) {
  const result = queue.then(() => transcribeNow(samples, deadline));
  queue = result.catch(() => {});
  return result;
}
