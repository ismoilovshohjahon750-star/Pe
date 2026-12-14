import type { RemoteScreenRegion } from '../desktop/bridge.ts';

export const KEYBOARD_SENTINEL = ' ';

export interface KeyboardDeltaResult {
  text: string;
  enter: boolean;
  backspaceCount: number;
}

/**
 * Extracts typed text, Enter, or Backspace from a sentinel-buffered hidden `<input>`.
 * A single space sentinel lets mobile soft keyboards (Android Gboard, Samsung, iOS)
 * report Backspace even when visually empty (`value === ''`) via `onChange`/`onInput`,
 * and avoids keyCode 229 / `'Unidentified'` swallows.
 */
export function extractKeyboardDelta(
  rawValue: string,
  sentinel: string = KEYBOARD_SENTINEL,
): KeyboardDeltaResult {
  if (rawValue.length === 0) {
    return { text: '', enter: false, backspaceCount: 1 };
  }

  let body = rawValue;
  if (sentinel.length > 0) {
    if (body.startsWith(sentinel)) {
      body = body.slice(sentinel.length);
    } else if (body.endsWith(sentinel)) {
      body = body.slice(0, body.length - sentinel.length);
    }
  }

  if (body.length === 0) {
    return { text: '', enter: false, backspaceCount: 0 };
  }

  const normalized = body.replace(/\r\n/g, '\n');
  if (normalized.endsWith('\n')) {
    return {
      text: normalized.slice(0, -1),
      enter: true,
      backspaceCount: 0,
    };
  }

  return {
    text: normalized,
    enter: false,
    backspaceCount: 0,
  };
}

/**
 * Keeps screen rotation locked while the mobile virtual keyboard is open so a sudden
 * viewport height drop (`boxSize.height < boxSize.width`) does not flip the streamed
 * desktop 90 degrees mid-typing.
 */
export function resolveKeyboardLockedPortrait(
  allowRotate: boolean,
  boxWidth: number,
  boxHeight: number,
  keyboardFocused: boolean,
  previousPortrait: boolean,
  screenWidth: number = 1280,
  screenHeight: number = 720,
): boolean {
  if (!allowRotate) return false;
  if (screenHeight > screenWidth) return false;
  if (keyboardFocused) return previousPortrait;
  return boxWidth > 0 && boxHeight > boxWidth;
}

export function isTouchCapableEnvironment(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
      return true;
    }
  } catch {
    // ignore matchMedia failures on legacy browsers
  }
  if (typeof navigator !== 'undefined' && (navigator.maxTouchPoints || 0) > 0) {
    return true;
  }
  return 'ontouchstart' in window;
}

/**
 * Checks top-to-bottom ordered screen regions and returns whether the topmost
 * region under `(x, y)` is a genuine text-input area (Terminal, Editor, Search bar).
 */
export function isPointInRemoteTextInput(
  x: number,
  y: number,
  regions?: readonly RemoteScreenRegion[],
): boolean {
  if (!regions || regions.length === 0) return false;
  for (const r of regions) {
    if (
      r.width > 0 &&
      r.height > 0 &&
      x >= r.x &&
      x <= r.x + r.width &&
      y >= r.y &&
      y <= r.y + r.height
    ) {
      return r.textInput;
    }
  }
  return false;
}

/**
 * Only auto-opens the mobile virtual keyboard when a touch/pen tap lands inside
 * an explicit remote text-input region; mouse clicks and taps on wallpaper,
 * icons, taskbar, or buttons keep the keyboard closed.
 */
export function shouldOpenRemoteTouchKeyboard(params: {
  pointerType?: string;
  touchCapable: boolean;
  x: number;
  y: number;
  screenRegions?: readonly RemoteScreenRegion[];
}): boolean {
  if (params.pointerType === 'mouse') return false;
  const isTouchInput =
    params.pointerType === 'touch' ||
    params.pointerType === 'pen' ||
    (!params.pointerType && params.touchCapable);
  if (!isTouchInput) return false;
  return isPointInRemoteTextInput(params.x, params.y, params.screenRegions);
}

export interface KeyboardEventLike {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  altGraph?: boolean;
}

export type RemoteKeyboardAction =
  | { kind: 'ignore' }
  | { kind: 'key'; key: string }
  | { kind: 'type'; text: string; enter: boolean };

const MODIFIER_ONLY_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'OS',
  'AltGraph',
]);

const REMOTE_SPECIAL_KEYS: Record<string, string> = {
  Enter: 'Enter',
  Escape: 'Escape',
  Backspace: 'Backspace',
  Tab: 'Tab',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  CapsLock: 'CapsLock',
  PrintScreen: 'PrintScreen',
  Pause: 'Pause',
  ContextMenu: 'Apps',
  F1: 'F1',
  F2: 'F2',
  F3: 'F3',
  F4: 'F4',
  F5: 'F5',
  F6: 'F6',
  F7: 'F7',
  F8: 'F8',
  F9: 'F9',
  F10: 'F10',
  F11: 'F11',
  F12: 'F12',
};

const CODE_TO_COMBO_KEY: Record<string, string> = {
  Minus: 'Minus',
  Equal: 'Equal',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  Space: 'Space',
  NumpadAdd: 'Plus',
  NumpadSubtract: 'Minus',
  NumpadMultiply: '*',
  NumpadDivide: '/',
  NumpadDecimal: '.',
};

function resolveComboBaseKey(e: KeyboardEventLike): string | null {
  const special = REMOTE_SPECIAL_KEYS[e.key];
  if (special) return special;
  if (e.key === ' ') return 'Space';

  const code = e.code || '';
  if (/^Key[A-Z]$/.test(code)) {
    return code.slice(3);
  }
  if (/^Digit[0-9]$/.test(code)) {
    return code.slice(5);
  }
  if (/^Numpad[0-9]$/.test(code)) {
    return code.slice(6);
  }
  if (CODE_TO_COMBO_KEY[code]) {
    return CODE_TO_COMBO_KEY[code];
  }
  if (e.key.length === 1) {
    if (e.key === '+') return 'Plus';
    if (e.key === '=') return 'Equal';
    if (e.key === '-') return 'Minus';
    return /^[a-z]$/i.test(e.key) ? e.key.toUpperCase() : e.key;
  }
  return null;
}

export function isExitFullscreenShortcut(e: KeyboardEventLike): boolean {
  const isE = e.code === 'KeyE' || e.key.toLowerCase() === 'e';
  return Boolean(e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && isE);
}

/**
 * Converts a browser KeyboardEvent into a remote PC/phone action, forwarding
 * arbitrary modifier combos (Ctrl+Shift+T, Ctrl+Z, Alt+Tab, Shift+Arrow, Win+R,
 * F1..F12, etc.) layout-independently while preserving Shift+char typing.
 */
export function mapKeyboardEventToRemoteAction(
  e: KeyboardEventLike,
  ctrlCase: 'lower' | 'upper' = 'upper',
): RemoteKeyboardAction {
  if (e.isComposing || e.key === 'Unidentified' || e.keyCode === 229) {
    return { kind: 'ignore' };
  }
  if (MODIFIER_ONLY_KEYS.has(e.key)) {
    return { kind: 'ignore' };
  }

  const ctrl = Boolean(e.ctrlKey);
  const alt = Boolean(e.altKey);
  const shift = Boolean(e.shiftKey);
  const meta = Boolean(e.metaKey);

  // AltGr on European keyboards types a single symbol directly
  if (e.altGraph && e.key.length === 1) {
    return { kind: 'type', text: e.key, enter: false };
  }

  const hasCommandModifier = ctrl || alt || meta;
  const special = REMOTE_SPECIAL_KEYS[e.key];

  if (special || hasCommandModifier) {
    const base = resolveComboBaseKey(e);
    if (!base) return { kind: 'ignore' };

    const mods: string[] = [];
    if (ctrl) mods.push(ctrlCase === 'lower' ? 'ctrl' : 'Ctrl');
    if (alt) mods.push(ctrlCase === 'lower' ? 'alt' : 'Alt');
    if (shift) mods.push(ctrlCase === 'lower' ? 'shift' : 'Shift');
    if (meta) mods.push(ctrlCase === 'lower' ? 'win' : 'Win');

    const formattedBase =
      ctrlCase === 'lower' && base.length === 1 ? base.toLowerCase() : base;

    return {
      kind: 'key',
      key: mods.length > 0 ? `${mods.join('+')}+${formattedBase}` : base,
    };
  }

  if (e.key === ' ') {
    return { kind: 'key', key: 'Space' };
  }

  if (e.key.length === 1) {
    return { kind: 'type', text: e.key, enter: false };
  }

  return { kind: 'ignore' };
}
