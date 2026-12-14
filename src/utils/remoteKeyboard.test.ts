import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractKeyboardDelta,
  isExitFullscreenShortcut,
  isPointInRemoteTextInput,
  KEYBOARD_SENTINEL,
  mapKeyboardEventToRemoteAction,
  resolveKeyboardLockedPortrait,
  shouldOpenRemoteTouchKeyboard,
} from './remoteKeyboard.ts';

test('extractKeyboardDelta detects Backspace when sentinel is deleted', () => {
  assert.deepEqual(extractKeyboardDelta(''), {
    text: '',
    enter: false,
    backspaceCount: 1,
  });
});

test('extractKeyboardDelta ignores unchanged sentinel', () => {
  assert.deepEqual(extractKeyboardDelta(KEYBOARD_SENTINEL), {
    text: '',
    enter: false,
    backspaceCount: 0,
  });
});

test('extractKeyboardDelta extracts typed URL or word after leading sentinel', () => {
  assert.deepEqual(extractKeyboardDelta(`${KEYBOARD_SENTINEL}https://google.com`), {
    text: 'https://google.com',
    enter: false,
    backspaceCount: 0,
  });
});

test('extractKeyboardDelta extracts single typed space cleanly', () => {
  assert.deepEqual(extractKeyboardDelta(`${KEYBOARD_SENTINEL} `), {
    text: ' ',
    enter: false,
    backspaceCount: 0,
  });
});

test('extractKeyboardDelta handles text inserted before trailing sentinel (cursor at 0)', () => {
  assert.deepEqual(extractKeyboardDelta(`salom${KEYBOARD_SENTINEL}`), {
    text: 'salom',
    enter: false,
    backspaceCount: 0,
  });
});

test('extractKeyboardDelta detects trailing newline from mobile keyboard submit', () => {
  assert.deepEqual(extractKeyboardDelta(`${KEYBOARD_SENTINEL}youtube.com\n`), {
    text: 'youtube.com',
    enter: true,
    backspaceCount: 0,
  });
  assert.deepEqual(extractKeyboardDelta(`${KEYBOARD_SENTINEL}\r\n`), {
    text: '',
    enter: true,
    backspaceCount: 0,
  });
});

test('resolveKeyboardLockedPortrait freezes portrait rotation while keyboard is focused', () => {
  // Normal portrait phone before keyboard
  assert.equal(resolveKeyboardLockedPortrait(true, 360, 752, false, false), true);
  // Keyboard opens: container height shrinks below width (360x290), stays portrait
  assert.equal(resolveKeyboardLockedPortrait(true, 360, 290, true, true), true);
  // Keyboard closes on landscape screen: unfreezes and switches to landscape
  assert.equal(resolveKeyboardLockedPortrait(true, 800, 360, false, true), false);
  // When rotation is disallowed (e.g. J.A.R.V.I.S. open), always false
  assert.equal(resolveKeyboardLockedPortrait(false, 360, 752, true, true), false);
  // Portrait remote stream (e.g. Android 540x960 or 1080x2400) should NOT be rotated sideways
  assert.equal(resolveKeyboardLockedPortrait(true, 360, 752, false, false, 540, 960), false);
});

test('shouldOpenRemoteTouchKeyboard opens only on touch taps inside visible text-input regions', () => {
  // Regions ordered top-to-bottom: Chromium occludes part of Terminal below it
  const regions = [
    { x: 0, y: 676, width: 1280, height: 44, textInput: false }, // tint2 taskbar
    { x: 100, y: 50, width: 550, height: 400, textInput: false }, // Chromium window on top
    { x: 490, y: 95, width: 610, height: 274, textInput: true }, // Terminal behind Chromium on left
  ];

  // Tapping wallpaper -> false
  assert.equal(isPointInRemoteTextInput(30, 30, regions), false);
  // Tapping taskbar -> false
  assert.equal(isPointInRemoteTextInput(200, 700, regions), false);
  // Tapping Chromium where Terminal is underneath -> false (Chromium occludes it)
  assert.equal(isPointInRemoteTextInput(550, 200, regions), false);
  // Tapping exposed Terminal body -> true
  assert.equal(
    shouldOpenRemoteTouchKeyboard({
      pointerType: 'touch',
      touchCapable: true,
      x: 800,
      y: 220,
      screenRegions: regions,
    }),
    true,
  );
  // Mouse click on a touch-capable laptop -> never opens touch keyboard
  assert.equal(
    shouldOpenRemoteTouchKeyboard({
      pointerType: 'mouse',
      touchCapable: true,
      x: 800,
      y: 220,
      screenRegions: regions,
    }),
    false,
  );
  // Real Windows PC without screenRegions -> false on wallpaper/screen taps
  assert.equal(
    shouldOpenRemoteTouchKeyboard({
      pointerType: 'touch',
      touchCapable: true,
      x: 400,
      y: 300,
      screenRegions: undefined,
    }),
    false,
  );
});

test('isExitFullscreenShortcut matches Ctrl+Shift+E regardless of layout', () => {
  assert.equal(
    isExitFullscreenShortcut({ key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true }),
    true,
  );
  assert.equal(
    isExitFullscreenShortcut({ key: 'У', code: 'KeyE', ctrlKey: true, shiftKey: true }),
    true,
  );
  assert.equal(
    isExitFullscreenShortcut({ key: 'e', code: 'KeyE', ctrlKey: true, shiftKey: false }),
    false,
  );
  assert.equal(
    isExitFullscreenShortcut({ key: 'A', code: 'KeyA', ctrlKey: true, shiftKey: true }),
    false,
  );
  assert.equal(
    isExitFullscreenShortcut({ key: 'E', code: 'KeyE', ctrlKey: true, shiftKey: true, altKey: true }),
    false,
  );
});

test('mapKeyboardEventToRemoteAction maps combos, F-keys, layouts, and typing accurately', () => {
  assert.deepEqual(
    mapKeyboardEventToRemoteAction({ key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true }),
    { kind: 'key', key: 'Ctrl+Shift+T' },
  );
  // Cyrillic layout Ctrl+Ф with KeyA maps cleanly to Ctrl+A
  assert.deepEqual(
    mapKeyboardEventToRemoteAction({ key: 'ф', code: 'KeyA', ctrlKey: true }),
    { kind: 'key', key: 'Ctrl+A' },
  );
  assert.deepEqual(
    mapKeyboardEventToRemoteAction({ key: 'F4', code: 'F4', altKey: true }),
    { kind: 'key', key: 'Alt+F4' },
  );
  assert.deepEqual(
    mapKeyboardEventToRemoteAction({ key: 'Tab', code: 'Tab', shiftKey: true }),
    { kind: 'key', key: 'Shift+Tab' },
  );
  assert.deepEqual(
    mapKeyboardEventToRemoteAction({ key: 'A', code: 'KeyA', shiftKey: true }),
    { kind: 'type', text: 'A', enter: false },
  );
  assert.deepEqual(
    mapKeyboardEventToRemoteAction({ key: 'r', code: 'KeyR', metaKey: true }),
    { kind: 'key', key: 'Win+R' },
  );
  assert.deepEqual(
    mapKeyboardEventToRemoteAction({ key: 'F5', code: 'F5' }),
    { kind: 'key', key: 'F5' },
  );
  assert.deepEqual(
    mapKeyboardEventToRemoteAction({ key: '=', code: 'Equal', ctrlKey: true }),
    { kind: 'key', key: 'Ctrl+Equal' },
  );
  assert.deepEqual(
    mapKeyboardEventToRemoteAction({ key: 'Escape', code: 'Escape' }),
    { kind: 'key', key: 'Escape' },
  );
  assert.deepEqual(
    mapKeyboardEventToRemoteAction({ key: ' ', code: 'Space' }),
    { kind: 'key', key: 'Space' },
  );
  assert.deepEqual(
    mapKeyboardEventToRemoteAction({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }),
    { kind: 'ignore' },
  );
});
