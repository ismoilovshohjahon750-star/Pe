export type PointerControlMode = 'direct' | 'trackpad';
export type OrientationMode = 'auto' | 'landscape' | 'rotated';

export interface PanOffset {
  x: number;
  y: number;
}

export interface StickyModifiers {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  win: boolean;
}

export const DEFAULT_STICKY_MODIFIERS: StickyModifiers = {
  ctrl: false,
  alt: false,
  shift: false,
  win: false,
};

export function clampZoom(zoom: number, min = 1, max = 4): number {
  if (!Number.isFinite(zoom)) return min;
  const clamped = Math.max(min, Math.min(max, zoom));
  return Math.round(clamped * 100) / 100;
}

export function clampScrollClicks(clicks: number, fallback = 3): number {
  if (!Number.isFinite(clicks)) return fallback;
  return Math.max(1, Math.min(12, Math.round(clicks)));
}

/**
 * Keeps a zoomed/panned remote screen frame anchored inside the visible viewport
 * so users cannot accidentally pan the entire desktop off-screen.
 */
export function clampPanOffset(params: {
  panX: number;
  panY: number;
  zoom: number;
  fitWidth: number;
  fitHeight: number;
  boxWidth: number;
  boxHeight: number;
  rotated: boolean;
}): PanOffset {
  const { panX, panY, zoom, fitWidth, fitHeight, boxWidth, boxHeight, rotated } = params;
  const z = clampZoom(zoom);
  if (z <= 1.01) return { x: 0, y: 0 };

  const visualW = (rotated ? fitHeight : fitWidth) * z;
  const visualH = (rotated ? fitWidth : fitHeight) * z;

  const maxX = Math.max(0, (visualW - boxWidth) / 2);
  const maxY = Math.max(0, (visualH - boxHeight) / 2);

  return {
    x: Math.max(-maxX, Math.min(maxX, panX)),
    y: Math.max(-maxY, Math.min(maxY, panY)),
  };
}

/**
 * Converts a touch/pointer drag delta in viewport pixels into an updated remote
 * screen cursor coordinate, accounting for zoom, orientation (90° CW), and
 * subtle acceleration so slow drags give pixel precision and fast flicks cross
 * the screen effortlessly.
 */
export function applyTrackpadDelta(params: {
  cursorX: number;
  cursorY: number;
  deltaClientX: number;
  deltaClientY: number;
  screenWidth: number;
  screenHeight: number;
  fitWidth: number;
  fitHeight: number;
  zoom: number;
  rotated: boolean;
  sensitivity?: number;
}): { x: number; y: number } {
  const {
    cursorX,
    cursorY,
    deltaClientX,
    deltaClientY,
    screenWidth,
    screenHeight,
    fitWidth,
    fitHeight,
    zoom,
    rotated,
    sensitivity = 1.25,
  } = params;

  const z = clampZoom(zoom);
  const baseScaleX = fitWidth > 0 ? screenWidth / (fitWidth * z) : 1;
  const baseScaleY = fitHeight > 0 ? screenHeight / (fitHeight * z) : 1;

  // Mild speed curve: small drags stay exact, quick swipes travel further
  const speed = Math.hypot(deltaClientX, deltaClientY);
  const accel = speed > 18 ? 1.45 : speed > 8 ? 1.18 : 1;

  // When rendered with CSS rotate(90deg) clockwise:
  // viewport +Y maps to remote +X, viewport -X maps to remote +Y
  const remoteDx = (rotated ? deltaClientY : deltaClientX) * baseScaleX * sensitivity * accel;
  const remoteDy = (rotated ? -deltaClientX : deltaClientY) * baseScaleY * sensitivity * accel;

  return {
    x: Math.max(0, Math.min(screenWidth - 1, Math.round(cursorX + remoteDx))),
    y: Math.max(0, Math.min(screenHeight - 1, Math.round(cursorY + remoteDy))),
  };
}

/**
 * Maps a remote coordinate back into percentage coordinates (0..100) relative
 * to the unrotated image box so a virtual cursor overlay stays locked to the
 * exact remote pixel across zoom, pan, and 90° rotation.
 */
export function getRemoteCursorPercent(
  cursorX: number,
  cursorY: number,
  screenWidth: number,
  screenHeight: number,
): { leftPct: number; topPct: number } {
  const safeW = Math.max(1, screenWidth);
  const safeH = Math.max(1, screenHeight);
  return {
    leftPct: Math.max(0, Math.min(100, (cursorX / safeW) * 100)),
    topPct: Math.max(0, Math.min(100, (cursorY / safeH) * 100)),
  };
}

export function hasActiveStickyModifiers(mods: StickyModifiers): boolean {
  return mods.ctrl || mods.alt || mods.shift || mods.win;
}

/**
 * Combines latched sticky modifier toggles with a tapped shortcut key name.
 */
export function formatShortcutWithModifiers(baseKey: string, mods: StickyModifiers): string {
  const prefix: string[] = [];
  const lower = baseKey.toLowerCase();
  if (mods.ctrl && !lower.includes('ctrl')) prefix.push('Ctrl');
  if (mods.alt && !lower.includes('alt')) prefix.push('Alt');
  if (mods.shift && !lower.includes('shift')) prefix.push('Shift');
  if (mods.win && !lower.includes('win')) prefix.push('Win');
  return prefix.length > 0 ? `${prefix.join('+')}+${baseKey}` : baseKey;
}

/**
 * Computes pinch distance between two active touch pointers.
 */
export function getPointerDistance(
  p1: { clientX: number; clientY: number },
  p2: { clientX: number; clientY: number },
): number {
  return Math.hypot(p2.clientX - p1.clientX, p2.clientY - p1.clientY);
}

export function getPointerMidpoint(
  p1: { clientX: number; clientY: number },
  p2: { clientX: number; clientY: number },
): { x: number; y: number } {
  return {
    x: (p1.clientX + p2.clientX) / 2,
    y: (p1.clientY + p2.clientY) / 2,
  };
}

/**
 * Resolves effective portrait rotation honoring explicit user preference while
 * keeping keyboard focus locked so opening a phone keyboard never spins the PC.
 */
export function resolveOrientationPortrait(params: {
  mode: OrientationMode;
  allowAutoRotate: boolean;
  boxWidth: number;
  boxHeight: number;
  screenWidth: number;
  screenHeight: number;
  keyboardFocused: boolean;
  previousPortrait: boolean;
}): boolean {
  const {
    mode,
    allowAutoRotate,
    boxWidth,
    boxHeight,
    screenWidth,
    screenHeight,
    keyboardFocused,
    previousPortrait,
  } = params;

  if (keyboardFocused) return previousPortrait;
  if (screenHeight > screenWidth) return false;
  if (mode === 'rotated') return true;
  if (mode === 'landscape') return false;
  if (!allowAutoRotate) return false;
  return boxWidth > 0 && boxHeight > boxWidth;
}
