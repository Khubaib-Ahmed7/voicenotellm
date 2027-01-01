// Splits long notes at pauses and recovers from Whisper's habit of repeating a phrase forever.
const SAMPLE_RATE = 16_000;
const LONGEST_PIECE = 28 * SAMPLE_RATE; // Whisper hears 30 seconds at a time
const RETRIES = 2;
const FRAME = SAMPLE_RATE / 20;
const SILENCE_PEAK = 0.005;
const UNCLEAR = '[unclear]';

// A phrase said 4 times in a row, a word said 8 times, or letters repeated 10 times.
const LOOP =
  /(?<=^|\s)(?:(\S+(?:\s+\S+){1,11}?)(?:\s+\1){3,}|(\S+)(?:\s+\2){7,})(?=\s|$)|(\S{1,6}?)\3{9,}/gu;
const NUMBER = /^[\p{N}\p{P}\s]+$/u; // phone numbers and prices do repeat

// Whisper invents words when given silence.
export const isSilent = (samples) => samples.every((value) => Math.abs(value) < SILENCE_PEAK);

/** Cut into pieces no longer than `longest`, each at the quietest moment in its last third. */
export function split(samples, longest = LONGEST_PIECE) {
  const pieces = [];
  let start = 0;
  while (samples.length - start > longest) {
    let cut = start + longest;
    let quietest = Infinity;
    for (let at = start + Math.floor((longest * 2) / 3); at + FRAME <= start + longest; at += FRAME) {
      let energy = 0;
      for (let i = at; i < at + FRAME; i++) energy += samples[i] ** 2;
      if (energy < quietest) {
        quietest = energy;
        cut = at + FRAME / 2;
      }
    }
    pieces.push(samples.subarray(start, cut));
    start = cut;
  }
  pieces.push(samples.subarray(start));
  return pieces;
}

const markLoops = (text) =>
  text.replace(LOOP, (loop, phrase, word, letters) =>
    NUMBER.test(loop) ? loop : `${phrase ?? word ?? letters} ${UNCLEAR}`,
  );

/**
 * Transcribe a whole note. `run(samples, strict)` transcribes one piece; `strict` asks it to avoid
 * repeating itself. A piece that loops is halved and tried again, which recovers the lost speech.
 */
export async function recognise(samples, run, onProgress = () => {}) {
  const pieces = split(samples);
  const texts = [];
  for (const [i, piece] of pieces.entries()) {
    onProgress(i, pieces.length);
    texts.push(await recognisePiece(piece, run, RETRIES));
  }
  return texts.filter(Boolean).join(' ');
}

async function recognisePiece(piece, run, retries) {
  if (isSilent(piece)) return '';
  const text = (await run(piece, retries < RETRIES)).trim();
  const marked = markLoops(text);
  if (marked === text || !retries) return marked;
  const texts = [];
  for (const half of split(piece, Math.ceil(piece.length * 0.6))) {
    texts.push(await recognisePiece(half, run, retries - 1));
  }
  return texts.filter(Boolean).join(' ');
}
