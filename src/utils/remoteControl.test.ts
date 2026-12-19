import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyTrackpadDelta,
  clampPanOffset,
  clampScrollClicks,
  clampZoom,
  formatShortcutWithModifiers,
  getRemoteCursorPercent,
  hasActiveStickyModifiers,
  resolveOrientationPortrait,
} from './remoteControl.ts';

test('clampZoom restricts zoom between 1x and 4x cleanly', () => {
  assert.equal(clampZoom(0.4), 1);
  assert.equal(clampZoom(2.345), 2.35);
  assert.equal(clampZoom(8), 4);
  assert.equal(clampZoom(Number.NaN), 1);
});

test('clampScrollClicks enforces valid scroll notch bounds', () => {
  assert.equal(clampScrollClicks(-4), 1);
  assert.equal(clampScrollClicks(5.4), 5);
  assert.equal(clampScrollClicks(99), 12);
  assert.equal(clampScrollClicks(Number.NaN), 3);
});

test('clampPanOffset resets pan at 1x and bounds panning when zoomed', () => {
  assert.deepEqual(
    clampPanOffset({
      panX: 120,
      panY: -80,
      zoom: 1,
      fitWidth: 360,
      fitHeight: 202,
      boxWidth: 360,
      boxHeight: 640,
      rotated: false,
    }),
    { x: 0, y: 0 },
  );

  // At 2x zoom: visualW = 720 > 360 -> maxX = 180; visualH = 404 < 640 -> maxY = 0
  assert.deepEqual(
    clampPanOffset({
      panX: 250,
      panY: 90,
      zoom: 2,
      fitWidth: 360,
      fitHeight: 202,
      boxWidth: 360,
      boxHeight: 640,
      rotated: false,
    }),
    { x: 180, y: 0 },
  );
});

test('applyTrackpadDelta moves cursor accurately in normal and 90-degree rotated views', () => {
  const normal = applyTrackpadDelta({
    cursorX: 500,
    cursorY: 400,
    deltaClientX: 10,
    deltaClientY: 0,
    screenWidth: 1920,
    screenHeight: 1080,
    fitWidth: 960,
    fitHeight: 540,
    zoom: 1,
    rotated: false,
    sensitivity: 1,
  });
  assert.ok(normal.x > 500);
  assert.equal(normal.y, 400);

  // Rotated 90° clockwise: dragging viewport +Y moves remote +X; viewport -X moves remote +Y
  const rotated = applyTrackpadDelta({
    cursorX: 500,
    cursorY: 400,
    deltaClientX: -6,
    deltaClientY: 6,
    screenWidth: 1920,
    screenHeight: 1080,
    fitWidth: 640,
    fitHeight: 360,
    zoom: 1,
    rotated: true,
    sensitivity: 1,
  });
  assert.ok(rotated.x > 500);
  assert.ok(rotated.y > 400);

  // Clamps to screen bounds
  const clamped = applyTrackpadDelta({
    cursorX: 1915,
    cursorY: 5,
    deltaClientX: 200,
    deltaClientY: -200,
    screenWidth: 1920,
    screenHeight: 1080,
    fitWidth: 640,
    fitHeight: 360,
    zoom: 1,
    rotated: false,
  });
  assert.deepEqual(clamped, { x: 1919, y: 0 });
});

test('getRemoteCursorPercent maps remote pixels into clamped percentages', () => {
  assert.deepEqual(getRemoteCursorPercent(960, 540, 1920, 1080), { leftPct: 50, topPct: 50 });
  assert.deepEqual(getRemoteCursorPercent(-20, 2000, 1920, 1080), { leftPct: 0, topPct: 100 });
});

test('formatShortcutWithModifiers merges latched modifiers without duplication', () => {
  assert.equal(
    formatShortcutWithModifiers('C', { ctrl: true, alt: false, shift: false, win: false }),
    'Ctrl+C',
  );
  assert.equal(
    formatShortcutWithModifiers('Ctrl+C', { ctrl: true, alt: false, shift: true, win: false }),
    'Shift+Ctrl+C',
  );
  assert.equal(
    hasActiveStickyModifiers({ ctrl: false, alt: false, shift: false, win: false }),
    false,
  );
  assert.equal(
    hasActiveStickyModifiers({ ctrl: false, alt: true, shift: false, win: false }),
    true,
  );
});

test('resolveOrientationPortrait respects manual override, portrait source, and keyboard lock', () => {
  assert.equal(
    resolveOrientationPortrait({
      mode: 'rotated',
      allowAutoRotate: false,
      boxWidth: 390,
      boxHeight: 740,
      screenWidth: 1920,
      screenHeight: 1080,
      keyboardFocused: false,
      previousPortrait: false,
    }),
    true,
  );
  assert.equal(
    resolveOrientationPortrait({
      mode: 'landscape',
      allowAutoRotate: true,
      boxWidth: 390,
      boxHeight: 740,
      screenWidth: 1920,
      screenHeight: 1080,
      keyboardFocused: false,
      previousPortrait: true,
    }),
    false,
  );
  assert.equal(
    resolveOrientationPortrait({
      mode: 'auto',
      allowAutoRotate: true,
      boxWidth: 390,
      boxHeight: 300,
      screenWidth: 1920,
      screenHeight: 1080,
      keyboardFocused: true,
      previousPortrait: true,
    }),
    true,
  );
  // Never rotate a portrait phone stream sideways
  assert.equal(
    resolveOrientationPortrait({
      mode: 'rotated',
      allowAutoRotate: true,
      boxWidth: 390,
      boxHeight: 740,
      screenWidth: 1080,
      screenHeight: 2400,
      keyboardFocused: false,
      previousPortrait: false,
    }),
    false,
  );
});
