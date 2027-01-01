export const SAMPLE_RATE = 16_000;
const LONGEST_PIECE = 20 * SAMPLE_RATE;
const FRAME = SAMPLE_RATE / 20;
const SILENCE_PEAK = 0.005;

export const isSilent = (samples) => samples.every((value) => Math.abs(value) < SILENCE_PEAK);

/** Cut a long note into pieces, each at the quietest moment in its last third. */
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
