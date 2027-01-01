// One copy of the speech engine. Runs in the visitor's browser, so their audio is never uploaded.
import createTranscribe from './engine/transcribe.js';
import wasm from './engine/transcribe.wasm?url';

const MODEL = '/model.gguf';
let engine;
let problem = '';

async function load(model) {
  engine = await createTranscribe({
    locateFile: () => new URL(wasm, self.location.origin).href,
    print: () => {},
    printErr: (line) => {
      if (line.startsWith('transcribe_')) problem = line;
    },
  });
  engine.FS.writeFile(MODEL, new Uint8Array(await model.arrayBuffer()));
  const status = engine.ccall('tc_load', 'number', ['string'], [MODEL]);
  engine.FS.unlink(MODEL);
  if (status !== 0) throw new Error(problem || `tc_load: ${status}`);
}

function run(samples) {
  const pointer = engine._malloc(samples.length * 4);
  engine.HEAPF32.set(samples, pointer / 4);
  problem = '';
  const types = ['number', 'number', 'string'];
  const text = engine.ccall('tc_run', 'string', types, [pointer, samples.length, 'ur']);
  engine._free(pointer);
  if (problem) throw new Error(problem);
  return text.trim();
}

onmessage = async ({ data: { model, samples } }) => {
  try {
    if (model) await load(model);
    postMessage({ text: samples && run(samples) });
  } catch (error) {
    console.error(error);
    postMessage({ failed: true });
  }
};
