// Runs Whisper inside the visitor's browser, so their audio is never uploaded.
import { env, pipeline } from '@huggingface/transformers';
import ortModule from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';

const MODEL = 'onnx-community/whisper-large-v3-turbo';

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: new URL(ortModule, self.location.origin).href,
  wasm: new URL(ortWasm, self.location.origin).href,
};

let loading;

function load() {
  loading ??= (async () => {
    const gpu = await navigator.gpu?.requestAdapter().catch(() => null);
    const device = gpu ? 'webgpu' : 'wasm';
    postMessage({ type: 'device', device });
    return pipeline('automatic-speech-recognition', MODEL, {
      device,
      dtype: 'q4',
      progress_callback: (event) => {
        if (event.status !== 'progress_total') return;
        postMessage({ type: 'download', loaded: event.loaded, total: event.total });
      },
    });
  })();
  loading.catch(() => (loading = undefined)); // let the next attempt start again
  return loading;
}

onmessage = async ({ data: { id, audio, language } }) => {
  try {
    const transcribe = await load();
    postMessage({ type: 'started', id });
    const { text } = await transcribe(audio, {
      language,
      task: 'transcribe',
      chunk_length_s: 30,
      stride_length_s: 5,
    });
    postMessage({ type: 'done', id, text: text.trim() });
  } catch (error) {
    console.error(error);
    postMessage({ type: 'failed', id });
  }
};
