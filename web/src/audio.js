export const SAMPLE_RATE = 16_000;
const SILENCE_PEAK = 0.005;

/** Decode an audio file to the 16 kHz mono samples Whisper needs. */
export async function decode(file) {
  const context = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const buffer = await context.decodeAudioData(await file.arrayBuffer());
  const samples = buffer.getChannelData(0).slice();
  for (let channel = 1; channel < buffer.numberOfChannels; channel++) {
    buffer.getChannelData(channel).forEach((value, i) => (samples[i] += value));
  }
  if (buffer.numberOfChannels > 1) {
    samples.forEach((value, i) => (samples[i] = value / buffer.numberOfChannels));
  }
  return samples;
}

// Whisper invents words when given silence.
export const isSilent = (samples) => samples.every((value) => Math.abs(value) < SILENCE_PEAK);

/** Loudness of each of `bars` slices, from 0 to 1, for drawing the waveform. */
export function waveform(samples, bars) {
  const size = Math.max(1, Math.floor(samples.length / bars));
  const levels = Array.from({ length: bars }, (_, bar) => {
    let sum = 0;
    for (let i = bar * size; i < (bar + 1) * size; i++) sum += (samples[i] ?? 0) ** 2;
    return Math.sqrt(sum / size);
  });
  const loudest = Math.max(...levels, 1e-6);
  return levels.map((level) => level / loudest);
}
