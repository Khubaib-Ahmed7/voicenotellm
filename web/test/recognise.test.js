import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recognise, split } from '../src/recognise.js';

const RATE = 16_000;
const speech = (seconds) => new Float32Array(seconds * RATE).fill(0.1);

test('splits at the quietest moment without losing audio', () => {
  const samples = speech(60);
  samples.fill(0, 24 * RATE, 24.5 * RATE);
  const pieces = split(samples);
  assert.ok(pieces[0].length >= 24 * RATE && pieces[0].length <= 24.5 * RATE);
  assert.ok(pieces.every((piece) => piece.length <= 28 * RATE));
  assert.equal(pieces.reduce((sum, piece) => sum + piece.length, 0), samples.length);
});

test('a looping piece is halved and recovered', async () => {
  const run = async (piece, strict) => (strict ? 'اصل بات' : `شروع ${'بے سکر '.repeat(40)}`);
  assert.equal(await recognise(speech(20), run), 'اصل بات اصل بات');
});

test('a loop that never clears is shortened and marked', async () => {
  const text = await recognise(speech(10), async () => `ٹھیک ہے ${'بے سکر '.repeat(40)}شکریہ`);
  assert.ok(text.includes('بے سکر [unclear] شکریہ'));
  assert.ok(text.length < 300);
});

test('ordinary repetition is kept', async () => {
  const text = 'جی جی جی جی جی، جلدی کرو، نمبر 0 3 0 0 5 5 5 5 5 5 5 5 1 2';
  assert.equal(await recognise(speech(5), async () => text), text);
});

test('silent pieces are skipped and progress is reported', async () => {
  const seen = [];
  const samples = new Float32Array(50 * RATE);
  samples.fill(0.1, 0, 15 * RATE);
  const text = await recognise(samples, async () => 'ہیلو', (i, total) => seen.push([i, total]));
  assert.equal(text, 'ہیلو');
  assert.equal(seen.length, seen[0][1]);
});
