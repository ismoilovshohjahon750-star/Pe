import assert from 'node:assert/strict';
import test from 'node:test';
import {
  base64ToFloat32Pcm,
  downsampleFloat32ToInt16,
  int16ToBase64,
  isS16LeChunkSilent,
} from './remoteAudio.ts';

test('downsampleFloat32ToInt16 converts 48kHz mono audio to 16kHz Int16 cleanly', () => {
  // 48 samples at 48kHz -> 16 samples at 16kHz (3:1 ratio)
  const input = new Float32Array(48);
  for (let i = 0; i < 48; i += 1) {
    input[i] = i < 24 ? 0.5 : -0.5;
  }
  const pcm = downsampleFloat32ToInt16(input, 48000, 16000);
  assert.equal(pcm.length, 16);
  assert.ok(pcm[0] > 16000 && pcm[0] < 17000);
  assert.ok(pcm[15] < -16000 && pcm[15] > -17000);
});

test('int16ToBase64 and base64ToFloat32Pcm round-trip audio samples accurately', () => {
  const src = new Int16Array([0, 16384, -16384, 32767, -32768]);
  const b64 = int16ToBase64(src);
  const decoded = base64ToFloat32Pcm(b64);
  assert.equal(decoded.length, 5);
  assert.equal(decoded[0], 0);
  assert.ok(Math.abs(decoded[1] - 0.5) < 0.001);
  assert.ok(Math.abs(decoded[2] + 0.5) < 0.001);
  assert.ok(decoded[3] > 0.99);
  assert.equal(decoded[4], -1);
});

test('isS16LeChunkSilent detects silent vs audible PCM frames', () => {
  const silent = new Uint8Array(new Int16Array([0, 1, -2, 0]).buffer);
  assert.equal(isS16LeChunkSilent(silent, 6), true);

  const audible = new Uint8Array(new Int16Array([0, 0, 240, 0]).buffer);
  assert.equal(isS16LeChunkSilent(audible, 6), false);
});
