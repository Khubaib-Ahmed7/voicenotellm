// Two Urdu models by Muhammad Umair Mukati. They mishear different words, so Claude gets both
// versions and works out what was said. In a blind test on 36 clips of mixed Urdu and English, this
// got 89% of the English words right, against 56% for the first model's text alone.
const BASE = 'https://huggingface.co/umairmukati';

// GigaAM (MIT): better at Urdu, but misspells English words.
export const MODEL_URL = `${BASE}/urdu-gigaam/resolve/a598e92814dbdcf272ac79bc0c6ef23eb3c2d0bf/urdu-gigaam-Q8_0.gguf`;

// FastConformer (CC BY 4.0, from NVIDIA's parakeet-tdt_ctc-110m): small and four times faster.
export const SECOND_MODEL_URL = `${BASE}/urdu-fastconformer/resolve/bb7454e1cb0d8df06b0d0ffaf46bf24efb323f91/urdu-fastconformer-Q8_0.gguf`;
