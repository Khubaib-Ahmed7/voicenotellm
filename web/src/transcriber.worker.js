// Runs Whisper inside the visitor's browser, so their audio is never uploaded.
import { env, pipeline } from '@huggingface/transformers';
import ortModule from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { recognise } from './recognise.js';

const MODEL = 'onnx-community/whisper-large-v3-turbo';

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: new URL(ortModule, self.location.origin).href,
  wasm: new URL(ortWasm, self.location.origin).href,
};

let loading;
let downloaded = false;

function load(cpuOnly) {
  loading ??= (async () => {
    const gpu = cpuOnly ? null : await navigator.gpu?.requestAdapter().catch(() => null);
    const device = gpu ? 'webgpu' : 'wasm';
    postMessage({ type: 'device', device });
    return pipeline('automatic-speech-recognition', MODEL, {
      device,
      dtype: 'q4',
      progress_callback: (event) => {
        if (event.status !== 'progress_total') return;
        downloaded = event.loaded >= event.total;
        postMessage({ type: 'download', loaded: event.loaded, total: event.total });
      },
    });
  })();
  return loading;
}

// The page sends one note at a time, and replaces this worker if anything fails.
onmessage = async ({ data: { audio, language, cpuOnly } }) => {
  try {
    const transcribe = await load(cpuOnly);
    const run = async (piece, strict) => {
      const options = { language, task: 'transcribe' };
      if (strict) options.no_repeat_ngram_size = 6;
      return (await transcribe(piece, options)).text;
    };
    const onProgress = (done, total) => postMessage({ type: 'progress', done, total });
    postMessage({ type: 'done', text: await recognise(audio, run, onProgress) });
  } catch (error) {
    console.error(error);
    postMessage({ type: 'failed', downloaded });
  }
};
