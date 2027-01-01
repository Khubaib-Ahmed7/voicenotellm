import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSilent, split } from '../src/split.js';

const RATE = 16_000;
const speech = (seconds) => new Float32Array(seconds * RATE).fill(0.1);

test('splits at the quietest moment without losing audio', () => {
  const samples = speech(50);
  samples.fill(0, 17 * RATE, 17.5 * RATE);
  const pieces = split(samples);
  assert.ok(pieces[0].length >= 17 * RATE && pieces[0].length <= 17.5 * RATE);
  assert.ok(pieces.every((piece) => piece.length <= 20 * RATE));
  assert.equal(pieces.reduce((sum, piece) => sum + piece.length, 0), samples.length);
});

test('keeps a short note whole', () => assert.equal(split(speech(20)).length, 1));

test('detects silence', () => {
  assert.ok(isSilent(new Float32Array(RATE)));
  assert.ok(!isSilent(speech(1)));
});
