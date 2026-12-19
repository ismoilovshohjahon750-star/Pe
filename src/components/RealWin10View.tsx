import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Hand,
  Heart,
  Home,
  Instagram,
  Keyboard,
  Lock,
  Maximize2,
  Minimize2,
  MousePointer2,
  Play,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Square,
  Unlock,
  Volume2,
  VolumeX,
  ZoomIn,
} from 'lucide-react';
import {
  isWinLockShortcut,
  mapClientPointToScreen,
  type RealAgentFrame,
  type RealAgentStatus,
} from '../desktop/bridge.ts';
import { base64ToFloat32Pcm } from '../utils/remoteAudio.ts';
import {
  isExitFullscreenShortcut,
  isTouchCapableEnvironment,
  mapKeyboardEventToRemoteAction,
  shouldOpenRemoteTouchKeyboard,
} from '../utils/remoteKeyboard.ts';
import {
  applyTrackpadDelta,
  clampPanOffset,
  clampScrollClicks,
  clampZoom,
  DEFAULT_STICKY_MODIFIERS,
  formatShortcutWithModifiers,
  getPointerDistance,
  getPointerMidpoint,
  getRemoteCursorPercent,
  hasActiveStickyModifiers,
  resolveOrientationPortrait,
  type OrientationMode,
  type PanOffset,
  type PointerControlMode,
  type StickyModifiers,
} from '../utils/remoteControl.ts';
import {
  focusMobileKeyboardInput,
  RemoteScreenKeyboardBridge,
} from './RemoteScreenKeyboardBridge.tsx';
import { RealPcActionsSheet } from './RealPcActionsSheet.tsx';
import {
  LIQUID_CARD,
  LIQUID_FLOAT_BAR,
  LIQUID_ICON_BTN,
  LIQUID_PILL_BTN_PRIMARY,
} from './liquidGlass.ts';

type PhoneActionType =
  | 'next_reel'
  | 'prev_reel'
  | 'open_instagram'
  | 'like_double_tap'
  | 'home'
  | 'back';

interface InstagramAutoSkipPayload {
  enabled?: boolean;
  mode?: 'auto' | 'media_session' | 'visual' | 'timer';
  fallbackIntervalSec?: number;
  resetCounter?: boolean;
}

interface TapRipple {
  id: number;
  leftPct: number;
  topPct: number;
  kind: 'left' | 'right' | 'double';
}

interface RealWin10ViewProps {
  status: RealAgentStatus;
  frame: RealAgentFrame | null;
  allowRotate?: boolean;
  onMoveAt?: (x: number, y: number) => void;
  onDragAt?: (startX: number, startY: number, endX: number, endY: number, button: 'left' | 'right') => void;
  onClickAt: (x: number, y: number, button: 'left' | 'right' | 'double') => void;
  onScrollAt: (
    x: number,
    y: number,
    deltaY: number,
    clicks?: number,
    direction?: 'up' | 'down' | 'left' | 'right',
  ) => void;
  onTypeText: (text: string, enter: boolean) => void;
  onPressKey: (key: string) => void;
  onUnlockPc?: (payload: { pin?: string; wake?: boolean; sas?: boolean }) => Promise<{ ok: boolean; message?: string; error?: string }>;
  onPhoneAction?: (action: PhoneActionType) => void;
  onInstagramAutoSkip?: (payload: InstagramAutoSkipPayload) => void;
  onAudioSubscribe?: (enabled: boolean, mutePcSpeaker: boolean) => void;
  registerAudioHandler?: (
    handler: ((packet: { data: string; sampleRate: number; channels?: number }) => void) | null,
  ) => void;
  onOpenPcModal?: () => void;
}

const SPECIAL_KEY_MAP: Record<string, string> = {
  Enter: 'Enter',
  Escape: 'Escape',
  Backspace: 'Backspace',
  Tab: 'Tab',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
};

const LONG_PRESS_MS = 480;
const DOUBLE_TAP_MS = 280;
const DOUBLE_TAP_DIST_PX = 28;
const MOVE_THROTTLE_MS = 42;
const WHEEL_THROTTLE_MS = 65;

function vibrateShort(ms = 14) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(ms);
    }
  } catch {
    // ignore unsupported vibration API
  }
}

export function RealWin10View({
  status,
  frame,
  allowRotate = true,
  onMoveAt,
  onDragAt,
  onClickAt,
  onScrollAt,
  onTypeText,
  onPressKey,
  onUnlockPc,
  onPhoneAction,
  onInstagramAutoSkip,
  onAudioSubscribe,
  registerAudioHandler,
  onOpenPcModal,
}: RealWin10ViewProps) {
  const lastWheelAt = useRef(0);
  const lastMoveAt = useRef(0);
  const lastPointerTypeRef = useRef<string>('');
  const activePointersRef = useRef<Map<number, { clientX: number; clientY: number }>>(new Map());
  const pinchStateRef = useRef<{
    startDist: number;
    startZoom: number;
    startMidX: number;
    startMidY: number;
    startPanX: number;
    startPanY: number;
    startTime: number;
    moved: boolean;
    scrollAccumY: number;
    didPinch: boolean;
  } | null>(null);
  const singlePointerRef = useRef<{
    pointerId: number;
    pointerType: string;
    startClientX: number;
    startClientY: number;
    lastClientX: number;
    lastClientY: number;
    startScreenX: number;
    startScreenY: number;
    button: number;
    moved: boolean;
    longPressFired: boolean;
    dragStartCursorX: number;
    dragStartCursorY: number;
  } | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const lastTouchTapRef = useRef<{ time: number; x: number; y: number; clientX: number; clientY: number } | null>(null);
  const suppressNextClickRef = useRef(false);
  const historyPushedRef = useRef(false);
  const exitHintTimerRef = useRef<number | null>(null);
  const rippleTimerRef = useRef<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);

  const [expanded, setExpanded] = useState(false);
  const [showExitHint, setShowExitHint] = useState(false);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const [controlMode, setControlMode] = useState<PointerControlMode>(() =>
    isTouchCapableEnvironment() ? 'trackpad' : 'direct',
  );
  const [orientationMode, setOrientationMode] = useState<OrientationMode>('auto');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<PanOffset>({ x: 0, y: 0 });
  const [dragLock, setDragLock] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [stickyMods, setStickyMods] = useState<StickyModifiers>(DEFAULT_STICKY_MODIFIERS);
  const [virtualCursor, setVirtualCursor] = useState<{ x: number; y: number }>({ x: 640, y: 360 });
  const virtualCursorRef = useRef<{ x: number; y: number }>({ x: 640, y: 360 });
  const hasUserMovedCursorRef = useRef(false);
  const [ripples, setRipples] = useState<TapRipple[]>([]);
  const [modeToast, setModeToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [speakerEnabled, setSpeakerEnabled] = useState(true);
  const [mutePcSpeaker, setMutePcSpeaker] = useState(true);
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [receivingAudio, setReceivingAudio] = useState(false);
  const speakerEnabledRef = useRef(true);
  speakerEnabledRef.current = speakerEnabled;
  const speakerCtxRef = useRef<AudioContext | null>(null);
  const nextPlayTimeRef = useRef(0);
  const audioActivityTimerRef = useRef<number | null>(null);
  const onAudioSubscribeRef = useRef(onAudioSubscribe);
  onAudioSubscribeRef.current = onAudioSubscribe;
  const registerAudioHandlerRef = useRef(registerAudioHandler);
  registerAudioHandlerRef.current = registerAudioHandler;

  const [unlockCode, setUnlockCode] = useState('');
  const [showCode, setShowCode] = useState(false);
  const [manualUnlockBar, setManualUnlockBar] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockStatus, setUnlockStatus] = useState<string | null>(null);
  const [timerSec, setTimerSec] = useState<number>(
    status.instagramAutoSkip?.fallbackIntervalSec && status.instagramAutoSkip.fallbackIntervalSec > 0
      ? status.instagramAutoSkip.fallbackIntervalSec
      : 12,
  );
  const prevPortraitRef = useRef(false);
  const [boxSize, setBoxSize] = useState({ width: 1280, height: 720 });

  const isPhone = status.deviceType === 'phone' || /android/i.test(status.osVersion || '');
  const screenW = status.screenWidth || frame?.width || (isPhone ? 1080 : 1920);
  const screenH = status.screenHeight || frame?.height || (isPhone ? 2400 : 1080);
  const isLocked = Boolean(frame?.locked ?? status.locked);
  const isReconnecting = Boolean(status.reconnecting);
  const igState = status.instagramAutoSkip;
  const igEnabled = Boolean(igState?.enabled);
  const igMode = igState?.mode || 'auto';

  const isPortrait = resolveOrientationPortrait({
    mode: orientationMode,
    allowAutoRotate: allowRotate,
    boxWidth: boxSize.width,
    boxHeight: boxSize.height,
    screenWidth: screenW,
    screenHeight: screenH,
    keyboardFocused,
    previousPortrait: prevPortraitRef.current,
  });
  prevPortraitRef.current = isPortrait;

  const availW = isPortrait ? boxSize.height : boxSize.width;
  const availH = isPortrait ? boxSize.width : boxSize.height;
  const scale = Math.max(0.1, Math.min(availW / screenW, availH / screenH));
  const fitW = Math.floor(screenW * scale);
  const fitH = Math.floor(screenH * scale);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef(pan);
  panRef.current = pan;
  const stickyModsRef = useRef(stickyMods);
  stickyModsRef.current = stickyMods;

  // Keep virtual cursor initialized from incoming agent frames before first manual move
  useEffect(() => {
    if (!frame || hasUserMovedCursorRef.current) return;
    if (typeof frame.cursorX === 'number' && typeof frame.cursorY === 'number') {
      const cx = Math.max(0, Math.min(screenW - 1, Math.round(frame.cursorX)));
      const cy = Math.max(0, Math.min(screenH - 1, Math.round(frame.cursorY)));
      virtualCursorRef.current = { x: cx, y: cy };
      setVirtualCursor({ x: cx, y: cy });
    }
  }, [frame?.cursorX, frame?.cursorY, screenW, screenH]);

  // Re-clamp pan when viewport, rotation, or zoom changes
  useEffect(() => {
    setPan((prev) =>
      clampPanOffset({
        panX: prev.x,
        panY: prev.y,
        zoom,
        fitWidth: fitW,
        fitHeight: fitH,
        boxWidth: boxSize.width,
        boxHeight: boxSize.height,
        rotated: isPortrait,
      }),
    );
  }, [zoom, fitW, fitH, boxSize.width, boxSize.height, isPortrait]);

  const showToast = useCallback((text: string) => {
    setModeToast(text);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setModeToast(null);
      toastTimerRef.current = null;
    }, 1500);
  }, []);

  const spawnRipple = useCallback(
    (screenX: number, screenY: number, kind: 'left' | 'right' | 'double') => {
      const { leftPct, topPct } = getRemoteCursorPercent(screenX, screenY, screenW, screenH);
      const id = Date.now() + Math.floor(Math.random() * 1000);
      setRipples((prev) => [...prev.slice(-3), { id, leftPct, topPct, kind }]);
      if (rippleTimerRef.current !== null) {
        window.clearTimeout(rippleTimerRef.current);
      }
      rippleTimerRef.current = window.setTimeout(() => {
        setRipples((prev) => prev.filter((r) => r.id !== id));
      }, 360);
    },
    [screenW, screenH],
  );

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const updateZoom = useCallback(
    (nextZoomRaw: number) => {
      const nextZoom = clampZoom(nextZoomRaw);
      setZoom(nextZoom);
      setPan((prev) =>
        clampPanOffset({
          panX: prev.x,
          panY: prev.y,
          zoom: nextZoom,
          fitWidth: fitW,
          fitHeight: fitH,
          boxWidth: boxSize.width,
          boxHeight: boxSize.height,
          rotated: isPortrait,
        }),
      );
    },
    [fitW, fitH, boxSize.width, boxSize.height, isPortrait],
  );

  const cycleZoomPreset = useCallback(() => {
    const next = zoom < 1.4 ? 1.75 : zoom < 2.4 ? 2.6 : 1;
    updateZoom(next);
    showToast(`Masshtab: ${Math.round(next * 100)}%`);
  }, [zoom, updateZoom, showToast]);

  const cycleOrientation = useCallback(() => {
    setOrientationMode((prev) => {
      const next: OrientationMode =
        prev === 'auto' ? 'rotated' : prev === 'rotated' ? 'landscape' : 'auto';
      showToast(
        next === 'rotated'
          ? 'Burilish: 90° (Katta)'
          : next === 'landscape'
            ? 'Burilish: Gorizontal'
            : 'Burilish: Avto',
      );
      return next;
    });
  }, [showToast]);

  const toggleControlMode = useCallback(() => {
    setControlMode((prev) => {
      const next: PointerControlMode = prev === 'trackpad' ? 'direct' : 'trackpad';
      if (next === 'direct') {
        setDragLock(false);
      }
      showToast(next === 'trackpad' ? 'Tachpad rejimi (aniq kursor)' : 'To‘g‘ri bosish rejimi');
      return next;
    });
  }, [showToast]);

  const sendKeyWithSticky = useCallback(
    (rawKey: string) => {
      const active = stickyModsRef.current;
      const combo = formatShortcutWithModifiers(rawKey, active);
      onPressKey(combo);
      if (hasActiveStickyModifiers(active)) {
        setStickyMods(DEFAULT_STICKY_MODIFIERS);
      }
    },
    [onPressKey],
  );

  const sendTypeWithSticky = useCallback(
    (text: string, enter: boolean) => {
      const active = stickyModsRef.current;
      if (hasActiveStickyModifiers(active) && text.length === 1 && !enter) {
        const keyBase = /^[a-z]$/i.test(text) ? text.toUpperCase() : text;
        onPressKey(formatShortcutWithModifiers(keyBase, active));
        setStickyMods(DEFAULT_STICKY_MODIFIERS);
        return;
      }
      onTypeText(text, enter);
    },
    [onPressKey, onTypeText],
  );

  const enterExpanded = useCallback(() => {
    setExpanded(true);
    setShowExitHint(true);
    if (exitHintTimerRef.current !== null) {
      window.clearTimeout(exitHintTimerRef.current);
    }
    exitHintTimerRef.current = window.setTimeout(() => {
      setShowExitHint(false);
      exitHintTimerRef.current = null;
    }, 2400);

    if (typeof window !== 'undefined' && !historyPushedRef.current) {
      try {
        const currentState =
          window.history.state && typeof window.history.state === 'object'
            ? window.history.state
            : {};
        window.history.pushState({ ...currentState, jarvisExpandedScreen: true }, '');
        historyPushedRef.current = true;
      } catch {
        // ignore history errors in restricted sandboxes
      }
    }
    window.requestAnimationFrame(() => {
      try {
        containerRef.current?.focus({ preventScroll: true });
      } catch {
        containerRef.current?.focus();
      }
    });
  }, []);

  const exitExpanded = useCallback((fromPopState = false) => {
    setExpanded(false);
    setShowExitHint(false);
    if (exitHintTimerRef.current !== null) {
      window.clearTimeout(exitHintTimerRef.current);
      exitHintTimerRef.current = null;
    }
    if (!fromPopState && typeof window !== 'undefined' && historyPushedRef.current) {
      historyPushedRef.current = false;
      try {
        window.history.back();
      } catch {
        // ignore
      }
    } else if (fromPopState) {
      historyPushedRef.current = false;
    }
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      setBoxSize({
        width: el.clientWidth || window.innerWidth || 1280,
        height: el.clientHeight || window.innerHeight || 720,
      });
    };
    update();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(update);
      ro.observe(el);
    }
    window.addEventListener('resize', update);
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    vv?.addEventListener('resize', update);

    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', update);
      vv?.removeEventListener('resize', update);
    };
  }, [expanded]);

  useEffect(() => {
    if (!expanded) return;
    const onPopState = () => {
      if (historyPushedRef.current) {
        exitExpanded(true);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
    };
  }, [expanded, exitExpanded]);

  useEffect(() => {
    return () => {
      clearLongPressTimer();
      if (exitHintTimerRef.current !== null) window.clearTimeout(exitHintTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (rippleTimerRef.current !== null) window.clearTimeout(rippleTimerRef.current);
      if (typeof window !== 'undefined' && historyPushedRef.current) {
        historyPushedRef.current = false;
        try {
          window.history.back();
        } catch {
          // ignore
        }
      }
    };
  }, [clearLongPressTimer]);

  const ensureSpeakerAudioContext = useCallback((fromGesture = false): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    try {
      const navAudio = (navigator as unknown as { audioSession?: { type?: string } }).audioSession;
      if (navAudio && navAudio.type !== 'playback') {
        navAudio.type = 'playback';
      }
    } catch {
      // ignore on browsers without AudioSession API
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!speakerCtxRef.current || speakerCtxRef.current.state === 'closed') {
      const created = new AudioCtx();
      created.onstatechange = () => {
        setAudioUnlocked(created.state === 'running');
      };
      speakerCtxRef.current = created;
      nextPlayTimeRef.current = 0;
    }
    const ctx = speakerCtxRef.current;
    if (ctx.state === 'running') {
      setAudioUnlocked(true);
    } else if (fromGesture || ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(() => {
          setAudioUnlocked(ctx.state === 'running');
        })
        .catch(() => {});
    }
    if (fromGesture) {
      try {
        const silentBuf = ctx.createBuffer(1, 1, ctx.sampleRate || 24000);
        const kick = ctx.createBufferSource();
        kick.buffer = silentBuf;
        kick.connect(ctx.destination);
        kick.start(0);
      } catch {
        // ignore silent kick errors
      }
    }
    return ctx;
  }, []);

  useEffect(() => {
    if (isPhone || !status.connected) return;
    onAudioSubscribeRef.current?.(speakerEnabled, mutePcSpeaker);
    if (!speakerEnabled || status.audioStreaming) return;
    const retry = window.setTimeout(() => {
      if (speakerEnabledRef.current) {
        onAudioSubscribeRef.current?.(true, mutePcSpeaker);
      }
    }, 2200);
    return () => window.clearTimeout(retry);
  }, [isPhone, status.connected, status.audioStreaming, speakerEnabled, mutePcSpeaker]);

  useEffect(() => {
    const unlockOnGesture = () => {
      if (!speakerEnabledRef.current || isPhone) return;
      ensureSpeakerAudioContext(true);
    };
    window.addEventListener('touchstart', unlockOnGesture, { passive: true, capture: true });
    window.addEventListener('pointerdown', unlockOnGesture, { passive: true, capture: true });
    window.addEventListener('touchend', unlockOnGesture, { passive: true, capture: true });
    window.addEventListener('click', unlockOnGesture, { passive: true, capture: true });
    window.addEventListener('keydown', unlockOnGesture, { passive: true, capture: true });
    return () => {
      window.removeEventListener('touchstart', unlockOnGesture, { capture: true });
      window.removeEventListener('pointerdown', unlockOnGesture, { capture: true });
      window.removeEventListener('touchend', unlockOnGesture, { capture: true });
      window.removeEventListener('click', unlockOnGesture, { capture: true });
      window.removeEventListener('keydown', unlockOnGesture, { capture: true });
    };
  }, [ensureSpeakerAudioContext, isPhone]);

  useEffect(() => {
    const reg = registerAudioHandlerRef.current;
    if (!reg) return;
    reg((packet) => {
      if (!speakerEnabledRef.current) return;
      setReceivingAudio(true);
      if (audioActivityTimerRef.current !== null) {
        window.clearTimeout(audioActivityTimerRef.current);
      }
      audioActivityTimerRef.current = window.setTimeout(() => {
        setReceivingAudio(false);
        audioActivityTimerRef.current = null;
      }, 1500);

      const ctx = ensureSpeakerAudioContext(false);
      if (!ctx || ctx.state !== 'running') {
        setAudioUnlocked(false);
        return;
      }
      setAudioUnlocked(true);

      try {
        const samples = base64ToFloat32Pcm(packet.data);
        if (samples.length === 0) return;

        const channels = packet.channels === 2 ? 2 : 1;
        const frameCount = Math.floor(samples.length / channels);
        if (frameCount <= 0) return;
        const rawRate = Number(packet.sampleRate) || 24000;
        const sampleRate = Math.max(8000, Math.min(96000, Math.round(rawRate)));
        const audioBuffer = ctx.createBuffer(channels, frameCount, sampleRate);

        if (channels === 1) {
          audioBuffer.copyToChannel(new Float32Array(samples.subarray(0, frameCount)), 0);
        } else {
          const left = new Float32Array(frameCount);
          const right = new Float32Array(frameCount);
          for (let i = 0; i < frameCount; i += 1) {
            left[i] = samples[i * 2];
            right[i] = samples[i * 2 + 1];
          }
          audioBuffer.copyToChannel(left, 0);
          audioBuffer.copyToChannel(right, 1);
        }

        const src = ctx.createBufferSource();
        src.buffer = audioBuffer;
        src.connect(ctx.destination);

        const now = ctx.currentTime;
        if (nextPlayTimeRef.current < now - 0.05 || nextPlayTimeRef.current > now + 0.85) {
          nextPlayTimeRef.current = now + 0.05;
        } else if (nextPlayTimeRef.current < now) {
          nextPlayTimeRef.current = now + 0.01;
        }
        src.start(nextPlayTimeRef.current);
        nextPlayTimeRef.current += audioBuffer.duration;
      } catch {
        // Ignore malformed or unsupported audio frames so live stream never crashes
      }
    });
    return () => registerAudioHandlerRef.current?.(null);
  }, [ensureSpeakerAudioContext]);

  useEffect(() => {
    return () => {
      if (audioActivityTimerRef.current !== null) {
        window.clearTimeout(audioActivityTimerRef.current);
        audioActivityTimerRef.current = null;
      }
      onAudioSubscribeRef.current?.(false, false);
      if (speakerCtxRef.current) {
        speakerCtxRef.current.onstatechange = null;
        void speakerCtxRef.current.close().catch(() => {});
        speakerCtxRef.current = null;
      }
    };
  }, []);

  const handleToggleSpeaker = () => {
    if (speakerEnabled && !audioUnlocked) {
      ensureSpeakerAudioContext(true);
      onAudioSubscribeRef.current?.(true, mutePcSpeaker);
      return;
    }
    const next = !speakerEnabled;
    speakerEnabledRef.current = next;
    setSpeakerEnabled(next);
    if (next) {
      ensureSpeakerAudioContext(true);
    } else {
      nextPlayTimeRef.current = 0;
      setReceivingAudio(false);
    }
    onAudioSubscribeRef.current?.(next, mutePcSpeaker);
  };

  const handleTogglePcKarnay = () => {
    const nextMute = !mutePcSpeaker;
    setMutePcSpeaker(nextMute);
    if (speakerEnabled) {
      ensureSpeakerAudioContext(true);
    }
    onAudioSubscribeRef.current?.(speakerEnabled, nextMute);
  };

  const mapClientCoords = useCallback(
    (clientX: number, clientY: number) => {
      const img = imgRef.current;
      if (!img) return { x: virtualCursorRef.current.x, y: virtualCursorRef.current.y };
      const rect = img.getBoundingClientRect();
      return mapClientPointToScreen(clientX, clientY, rect, screenW, screenH, isPortrait);
    },
    [screenW, screenH, isPortrait],
  );

  const emitRemoteMove = useCallback(
    (x: number, y: number) => {
      hasUserMovedCursorRef.current = true;
      virtualCursorRef.current = { x, y };
      setVirtualCursor({ x, y });
      if (!onMoveAt) return;
      const now = Date.now();
      if (now - lastMoveAt.current < MOVE_THROTTLE_MS) return;
      lastMoveAt.current = now;
      onMoveAt(x, y);
    },
    [onMoveAt],
  );

  const dispatchRemoteKeyboardEvent = useCallback(
    (e: {
      key: string;
      code?: string;
      ctrlKey?: boolean;
      shiftKey?: boolean;
      altKey?: boolean;
      metaKey?: boolean;
      isComposing?: boolean;
      keyCode?: number;
      altGraph?: boolean;
      preventDefault: () => void;
      stopPropagation?: () => void;
    }): boolean => {
      if (isWinLockShortcut(e.key, Boolean(e.metaKey), Boolean(e.ctrlKey), Boolean(e.altKey))) {
        e.preventDefault();
        e.stopPropagation?.();
        onPressKey('Win+L');
        return true;
      }

      const action = mapKeyboardEventToRemoteAction(e, 'upper');
      if (action.kind === 'key') {
        e.preventDefault();
        e.stopPropagation?.();
        onPressKey(action.key);
        return true;
      }
      if (action.kind === 'type') {
        e.preventDefault();
        e.stopPropagation?.();
        sendTypeWithSticky(action.text, action.enter);
        return true;
      }
      return false;
    },
    [onPressKey, sendTypeWithSticky],
  );

  useEffect(() => {
    if (!expanded) return;

    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (isExitFullscreenShortcut(e)) {
        e.preventDefault();
        e.stopPropagation();
        exitExpanded(false);
        return;
      }

      const target = e.target;
      if (target === mobileInputRef.current) return;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        return;
      }

      dispatchRemoteKeyboardEvent({
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        isComposing: e.isComposing,
        keyCode: e.keyCode,
        altGraph: e.getModifierState?.('AltGraph'),
        preventDefault: () => e.preventDefault(),
        stopPropagation: () => e.stopPropagation(),
      });
    };

    window.addEventListener('keydown', onWindowKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onWindowKeyDown, { capture: true });
    };
  }, [expanded, exitExpanded, dispatchRemoteKeyboardEvent]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (expanded) return;
    if (e.target === mobileInputRef.current) return;
    dispatchRemoteKeyboardEvent({
      key: e.key,
      code: e.code,
      ctrlKey: e.ctrlKey,
      shiftKey: e.shiftKey,
      altKey: e.altKey,
      metaKey: e.metaKey,
      isComposing: e.nativeEvent.isComposing,
      keyCode: e.keyCode,
      altGraph: e.getModifierState?.('AltGraph'),
      preventDefault: () => e.preventDefault(),
    });
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    lastPointerTypeRef.current = e.pointerType || '';
    activePointersRef.current.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });

    // Close open quick-actions sheet if user starts interacting with the PC screen
    if (actionsOpen) {
      setActionsOpen(false);
    }

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore unsupported capture
    }

    // Two-finger gesture started: pinch zoom, pan, smooth scroll, or two-finger right-click tap
    if (activePointersRef.current.size === 2) {
      clearLongPressTimer();
      singlePointerRef.current = null;
      const pts = Array.from(activePointersRef.current.values());
      const dist = getPointerDistance(pts[0], pts[1]);
      const mid = getPointerMidpoint(pts[0], pts[1]);
      pinchStateRef.current = {
        startDist: Math.max(10, dist),
        startZoom: zoomRef.current,
        startMidX: mid.x,
        startMidY: mid.y,
        startPanX: panRef.current.x,
        startPanY: panRef.current.y,
        startTime: Date.now(),
        moved: false,
        scrollAccumY: 0,
        didPinch: false,
      };
      return;
    }

    if (activePointersRef.current.size > 2) return;

    const pt = mapClientCoords(e.clientX, e.clientY);
    const isTouch = e.pointerType === 'touch' || e.pointerType === 'pen';
    singlePointerRef.current = {
      pointerId: e.pointerId,
      pointerType: e.pointerType || '',
      startClientX: e.clientX,
      startClientY: e.clientY,
      lastClientX: e.clientX,
      lastClientY: e.clientY,
      startScreenX: pt.x,
      startScreenY: pt.y,
      button: e.button,
      moved: false,
      longPressFired: false,
      dragStartCursorX: virtualCursorRef.current.x,
      dragStartCursorY: virtualCursorRef.current.y,
    };

    // Enable long-press -> Right Click on touch (for both direct and trackpad PC modes)
    if (isTouch && !isPhone) {
      clearLongPressTimer();
      longPressTimerRef.current = window.setTimeout(() => {
        const sp = singlePointerRef.current;
        if (!sp || sp.moved || activePointersRef.current.size !== 1) return;
        sp.longPressFired = true;
        suppressNextClickRef.current = true;
        const targetX = controlMode === 'trackpad' ? virtualCursorRef.current.x : sp.startScreenX;
        const targetY = controlMode === 'trackpad' ? virtualCursorRef.current.y : sp.startScreenY;
        vibrateShort(18);
        spawnRipple(targetX, targetY, 'right');
        onClickAt(targetX, targetY, 'right');
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 250);
      }, LONG_PRESS_MS);
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
    }

    // Two-finger pinch zoom / pan / scroll
    if (activePointersRef.current.size >= 2 && pinchStateRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = getPointerDistance(pts[0], pts[1]);
      const mid = getPointerMidpoint(pts[0], pts[1]);
      const ps = pinchStateRef.current;

      const distRatio = dist / ps.startDist;
      const distDelta = Math.abs(dist - ps.startDist);
      const midDeltaX = mid.x - ps.startMidX;
      const midDeltaY = mid.y - ps.startMidY;

      if (Math.hypot(midDeltaX, midDeltaY) > 10 || distDelta > 12) {
        ps.moved = true;
      }

      if (!isPhone && (distDelta > 16 || ps.didPinch)) {
        ps.didPinch = true;
        const nextZoom = clampZoom(ps.startZoom * distRatio);
        const clampedPan = clampPanOffset({
          panX: ps.startPanX + midDeltaX,
          panY: ps.startPanY + midDeltaY,
          zoom: nextZoom,
          fitWidth: fitW,
          fitHeight: fitH,
          boxWidth: boxSize.width,
          boxHeight: boxSize.height,
          rotated: isPortrait,
        });
        setZoom(nextZoom);
        setPan(clampedPan);
      } else if (!isPhone && zoomRef.current <= 1.02 && Math.abs(midDeltaY) > 22) {
        // Two-finger vertical drag at 1x -> smooth remote scroll
        const now = Date.now();
        if (now - lastWheelAt.current >= 95) {
          lastWheelAt.current = now;
          const stepDelta = midDeltaY - ps.scrollAccumY;
          if (Math.abs(stepDelta) >= 20) {
            ps.scrollAccumY = midDeltaY;
            const direction = stepDelta < 0 ? 'down' : 'up';
            const targetX = controlMode === 'trackpad' ? virtualCursorRef.current.x : mapClientCoords(mid.x, mid.y).x;
            const targetY = controlMode === 'trackpad' ? virtualCursorRef.current.y : mapClientCoords(mid.x, mid.y).y;
            onScrollAt(targetX, targetY, direction === 'down' ? 120 : -120, 2, direction);
          }
        }
      } else if (!isPhone && zoomRef.current > 1.02) {
        const clampedPan = clampPanOffset({
          panX: ps.startPanX + midDeltaX,
          panY: ps.startPanY + midDeltaY,
          zoom: zoomRef.current,
          fitWidth: fitW,
          fitHeight: fitH,
          boxWidth: boxSize.width,
          boxHeight: boxSize.height,
          rotated: isPortrait,
        });
        setPan(clampedPan);
      }
      return;
    }

    const sp = singlePointerRef.current;
    if (sp && sp.pointerId === e.pointerId) {
      const dx = e.clientX - sp.lastClientX;
      const dy = e.clientY - sp.lastClientY;
      sp.lastClientX = e.clientX;
      sp.lastClientY = e.clientY;

      const totalMoved = Math.hypot(e.clientX - sp.startClientX, e.clientY - sp.startClientY);
      if (!sp.moved && totalMoved >= (controlMode === 'trackpad' && !isPhone ? 4 : 9)) {
        sp.moved = true;
        clearLongPressTimer();
      }

      if (!isPhone && controlMode === 'trackpad' && (sp.pointerType === 'touch' || sp.pointerType === 'pen') && sp.moved && !sp.longPressFired) {
        const nextCursor = applyTrackpadDelta({
          cursorX: virtualCursorRef.current.x,
          cursorY: virtualCursorRef.current.y,
          deltaClientX: dx,
          deltaClientY: dy,
          screenWidth: screenW,
          screenHeight: screenH,
          fitWidth: fitW,
          fitHeight: fitH,
          zoom: zoomRef.current,
          rotated: isPortrait,
          sensitivity: 1.3,
        });
        emitRemoteMove(nextCursor.x, nextCursor.y);
      }
      return;
    }

    // Desktop mouse hover (no buttons pressed)
    if (isPhone || e.pointerType !== 'mouse' || !onMoveAt) return;
    const now = Date.now();
    if (now - lastMoveAt.current < 75) return;
    lastMoveAt.current = now;
    const { x, y } = mapClientCoords(e.clientX, e.clientY);
    hasUserMovedCursorRef.current = true;
    virtualCursorRef.current = { x, y };
    setVirtualCursor({ x, y });
    onMoveAt(x, y);
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    activePointersRef.current.delete(e.pointerId);

    // Handle finishing two-finger quick tap -> Right-Click!
    if (pinchStateRef.current && activePointersRef.current.size === 0) {
      const ps = pinchStateRef.current;
      pinchStateRef.current = null;
      if (!isPhone && !ps.moved && !ps.didPinch && Date.now() - ps.startTime < 320) {
        const target =
          controlMode === 'trackpad'
            ? virtualCursorRef.current
            : mapClientCoords(ps.startMidX, ps.startMidY);
        suppressNextClickRef.current = true;
        vibrateShort(16);
        spawnRipple(target.x, target.y, 'right');
        onClickAt(target.x, target.y, 'right');
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 240);
      }
      return;
    }

    const sp = singlePointerRef.current;
    if (!sp || sp.pointerId !== e.pointerId) return;
    singlePointerRef.current = null;
    clearLongPressTimer();

    if (sp.longPressFired) {
      return;
    }

    const isTouch = sp.pointerType === 'touch' || sp.pointerType === 'pen';
    const endPt = mapClientCoords(e.clientX, e.clientY);

    // Trackpad mode on touch
    if (!isPhone && controlMode === 'trackpad' && isTouch) {
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 220);

      const cur = virtualCursorRef.current;
      if (sp.moved) {
        if (dragLock && onDragAt) {
          onDragAt(sp.dragStartCursorX, sp.dragStartCursorY, cur.x, cur.y, 'left');
          setDragLock(false);
          spawnRipple(cur.x, cur.y, 'left');
        } else if (onMoveAt) {
          // Ensure final exact cursor position reaches PC
          onMoveAt(cur.x, cur.y);
        }
        return;
      }

      // Quick tap in trackpad mode (supports double-tap -> double-click)
      const now = Date.now();
      const prevTap = lastTouchTapRef.current;
      if (
        prevTap &&
        now - prevTap.time <= DOUBLE_TAP_MS &&
        Math.hypot(e.clientX - prevTap.clientX, e.clientY - prevTap.clientY) <= DOUBLE_TAP_DIST_PX
      ) {
        lastTouchTapRef.current = null;
        spawnRipple(cur.x, cur.y, 'double');
        onClickAt(cur.x, cur.y, 'double');
      } else {
        lastTouchTapRef.current = { time: now, x: cur.x, y: cur.y, clientX: e.clientX, clientY: e.clientY };
        spawnRipple(cur.x, cur.y, 'left');
        onClickAt(cur.x, cur.y, 'left');
      }
      return;
    }

    // Direct drag (mouse or direct touch)
    if (sp.moved) {
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 180);
      if (onDragAt) {
        onDragAt(sp.startScreenX, sp.startScreenY, endPt.x, endPt.y, sp.button === 2 ? 'right' : 'left');
      } else {
        onClickAt(endPt.x, endPt.y, sp.button === 2 ? 'right' : 'left');
      }
      return;
    }

    // Direct touch tap (supports double-tap -> clean double-click!)
    if (isTouch && !isPhone) {
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 220);

      const now = Date.now();
      const prevTap = lastTouchTapRef.current;
      if (
        prevTap &&
        now - prevTap.time <= DOUBLE_TAP_MS &&
        Math.hypot(e.clientX - prevTap.clientX, e.clientY - prevTap.clientY) <= DOUBLE_TAP_DIST_PX
      ) {
        lastTouchTapRef.current = null;
        spawnRipple(endPt.x, endPt.y, 'double');
        onClickAt(endPt.x, endPt.y, 'double');
      } else {
        lastTouchTapRef.current = { time: now, x: endPt.x, y: endPt.y, clientX: e.clientX, clientY: e.clientY };
        spawnRipple(endPt.x, endPt.y, 'left');
        onClickAt(endPt.x, endPt.y, 'left');
      }

      hasUserMovedCursorRef.current = true;
      virtualCursorRef.current = endPt;
      setVirtualCursor(endPt);

      if (
        shouldOpenRemoteTouchKeyboard({
          pointerType: sp.pointerType,
          touchCapable: isTouchCapableEnvironment(),
          x: endPt.x,
          y: endPt.y,
          screenRegions: frame?.screenRegions,
        })
      ) {
        focusMobileKeyboardInput(mobileInputRef.current);
      }
    }
  };

  const handleStagePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(e.pointerId);
    clearLongPressTimer();
    if (singlePointerRef.current?.pointerId === e.pointerId) {
      singlePointerRef.current = null;
    }
    if (activePointersRef.current.size < 2) {
      pinchStateRef.current = null;
    }
  };

  const handleMouseClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if (lastPointerTypeRef.current === 'touch' || lastPointerTypeRef.current === 'pen') {
      if (!isPhone) return;
    }
    const pt = mapClientCoords(e.clientX, e.clientY);
    hasUserMovedCursorRef.current = true;
    virtualCursorRef.current = pt;
    setVirtualCursor(pt);
    spawnRipple(pt.x, pt.y, 'left');
    onClickAt(pt.x, pt.y, 'left');

    const openKeyboard = shouldOpenRemoteTouchKeyboard({
      pointerType: lastPointerTypeRef.current,
      touchCapable: isTouchCapableEnvironment(),
      x: pt.x,
      y: pt.y,
      screenRegions: frame?.screenRegions,
    });
    if (openKeyboard) {
      focusMobileKeyboardInput(mobileInputRef.current);
    } else {
      if (keyboardFocused) {
        mobileInputRef.current?.blur();
      }
      try {
        containerRef.current?.focus({ preventScroll: true });
      } catch {
        containerRef.current?.focus();
      }
    }
  };

  const handleMouseDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (lastPointerTypeRef.current === 'touch' || lastPointerTypeRef.current === 'pen') {
      if (!isPhone) return;
    }
    const pt = mapClientCoords(e.clientX, e.clientY);
    spawnRipple(pt.x, pt.y, 'double');
    onClickAt(pt.x, pt.y, 'double');
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    const pt = mapClientCoords(e.clientX, e.clientY);
    spawnRipple(pt.x, pt.y, 'right');
    onClickAt(pt.x, pt.y, 'right');
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    // Ctrl + Wheel on desktop zooms the viewer locally for effortless reading
    if (e.ctrlKey && !isPhone) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      updateZoom(zoomRef.current + delta);
      return;
    }
    const now = Date.now();
    if (now - lastWheelAt.current < WHEEL_THROTTLE_MS) return;
    lastWheelAt.current = now;
    const pt = mapClientCoords(e.clientX, e.clientY);
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    const rawMag = horizontal ? Math.abs(e.deltaX) : Math.abs(e.deltaY);
    const clicks = clampScrollClicks(Math.max(1, Math.round(rawMag / 40)));
    const direction = horizontal
      ? e.deltaX > 0
        ? 'right'
        : 'left'
      : e.deltaY > 0
        ? 'down'
        : 'up';
    onScrollAt(pt.x, pt.y, horizontal ? e.deltaX : e.deltaY, clicks, direction);
  };

  const shouldShowUnlockBar = !isPhone && (isLocked || manualUnlockBar);

  const handleUnlockSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!unlockCode || unlocking) return;
    setUnlocking(true);
    setUnlockStatus('Yuborilmoqda...');
    try {
      if (onUnlockPc) {
        const res = await onUnlockPc({ pin: unlockCode, wake: true });
        setUnlockStatus(res.ok ? 'PIN yuborildi!' : res.error || 'Xatolik');
      } else {
        onTypeText(unlockCode, true);
        setUnlockStatus('PIN yuborildi');
      }
      setUnlockCode('');
    } catch {
      setUnlockStatus('Aloqada xatolik');
    } finally {
      setUnlocking(false);
      setTimeout(() => setUnlockStatus(null), 3500);
    }
  };

  const cursorPct = getRemoteCursorPercent(virtualCursor.x, virtualCursor.y, screenW, screenH);
  const canManualRotate = !isPhone && screenW >= screenH && boxSize.height > boxSize.width * 0.9;
  const stickyActive = hasActiveStickyModifiers(stickyMods);

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label={isPhone ? 'Real Phone Screen' : 'Real PC Screen'}
      data-locked={isLocked ? 'true' : 'false'}
      data-reconnecting={isReconnecting ? 'true' : 'false'}
      data-expanded={expanded ? 'true' : 'false'}
      className={
        expanded
          ? 'fixed inset-0 z-[80] w-screen h-[100dvh] flex items-center justify-center bg-[#04070F] overflow-hidden focus:outline-none select-none'
          : 'relative flex-1 min-h-0 w-full flex items-center justify-center bg-transparent overflow-hidden focus:outline-none select-none'
      }
    >
      {frame?.data ? (
        <>
          {/* Interactive Remote Screen Viewport Stage */}
          <div
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={handleStagePointerUp}
            onPointerCancel={handleStagePointerCancel}
            onClick={handleMouseClick}
            onDoubleClick={handleMouseDoubleClick}
            onContextMenu={handleContextMenu}
            onWheel={handleWheel}
            style={{
              touchAction: 'none',
              WebkitTouchCallout: 'none',
            }}
            className="w-full h-full flex items-center justify-center overflow-hidden relative cursor-default"
          >
            <div
              style={{
                width: `${fitW}px`,
                height: `${fitH}px`,
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})${isPortrait ? ' rotate(90deg)' : ''}`,
                transformOrigin: 'center center',
              }}
              className="relative shrink-0 will-change-transform"
            >
              <img
                ref={imgRef}
                src={`data:${frame.mimeType};base64,${frame.data}`}
                alt={isPhone ? 'Connected Android phone live stream' : 'Connected real PC live stream'}
                draggable={false}
                decoding="sync"
                style={{
                  width: '100%',
                  height: '100%',
                  maxWidth: 'none',
                  maxHeight: 'none',
                  WebkitTouchCallout: 'none',
                }}
                className="block select-none pointer-events-none rounded-[4px]"
              />

              {/* Crisp virtual cursor reticle in Trackpad mode */}
              {!isPhone && controlMode === 'trackpad' && (
                <div
                  aria-hidden="true"
                  style={{
                    left: `${cursorPct.leftPct}%`,
                    top: `${cursorPct.topPct}%`,
                    transform: `translate(-2px, -2px) scale(${Math.max(0.42, 1 / zoom)})`,
                    transformOrigin: 'top left',
                  }}
                  className="pointer-events-none absolute z-10"
                >
                  <svg
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    className={
                      dragLock
                        ? 'drop-shadow-[0_2px_6px_rgba(34,211,238,0.85)]'
                        : 'drop-shadow-[0_2px_5px_rgba(0,0,0,0.85)]'
                    }
                  >
                    <path
                      d="M4 3L19 11.2L12.1 13.1L9.6 20L4 3Z"
                      fill={dragLock ? '#22d3ee' : '#ffffff'}
                      stroke="#050b14"
                      strokeWidth="1.8"
                      strokeLinejoin="round"
                    />
                  </svg>
                  {dragLock && (
                    <span className="absolute -top-1.5 -left-1.5 w-4 h-4 rounded-full border-2 border-cyan-300/90 animate-ping" />
                  )}
                </div>
              )}

              {/* Subtle tactile tap ripples for instant feedback over network latency */}
              {ripples.map((r) => (
                <span
                  key={r.id}
                  aria-hidden="true"
                  style={{
                    left: `${r.leftPct}%`,
                    top: `${r.topPct}%`,
                    transform: `translate(-50%, -50%) scale(${Math.max(0.5, 1 / zoom)})`,
                  }}
                  className={`pointer-events-none absolute z-20 w-8 h-8 rounded-full border-2 animate-ping ${
                    r.kind === 'right'
                      ? 'border-amber-300/85 bg-amber-300/15'
                      : r.kind === 'double'
                        ? 'border-emerald-300/90 bg-emerald-300/15'
                        : 'border-cyan-200/85 bg-cyan-200/15'
                  }`}
                />
              ))}
            </div>
          </div>

          {/* Brief mode / zoom feedback toast */}
          {modeToast && (
            <div
              role="status"
              aria-live="polite"
              className={`pointer-events-none fixed top-14 sm:top-4 left-1/2 -translate-x-1/2 z-[90] px-3.5 py-1.5 rounded-full ${LIQUID_FLOAT_BAR} border-cyan-200/35 text-[11px] font-medium text-cyan-50 whitespace-nowrap`}
            >
              {modeToast}
            </div>
          )}

          {/* Top-right compact Rotate + Fullscreen / Exit controls */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className="absolute top-3 right-3 z-30 flex items-center gap-1.5"
          >
            {canManualRotate && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={cycleOrientation}
                aria-label="Ekran yo‘nalishini aylantirish"
                title={
                  orientationMode === 'rotated'
                    ? 'Burilish: 90°'
                    : orientationMode === 'landscape'
                      ? 'Burilish: Gorizontal'
                      : 'Burilish: Avto'
                }
                className={`w-9 h-9 ${
                  orientationMode === 'rotated'
                    ? 'inline-flex items-center justify-center rounded-full bg-cyan-400/28 backdrop-blur-xl border border-cyan-200/55 text-cyan-50 cursor-pointer'
                    : LIQUID_ICON_BTN
                }`}
              >
                <RotateCw className="w-4 h-4 relative z-10" strokeWidth={1.75} />
              </button>
            )}

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={expanded ? () => exitExpanded(false) : enterExpanded}
              aria-label={expanded ? 'To‘liq ekrandan chiqish' : 'Ekranni kattalashtirish'}
              title={
                expanded
                  ? 'Chiqish (Ctrl+Shift+E)'
                  : 'Ekranni kattalashtirish (Chiqish: Ctrl+Shift+E)'
              }
              className={
                expanded
                  ? `inline-flex items-center gap-1.5 h-9 px-3 rounded-full ${LIQUID_FLOAT_BAR} text-[11px] font-medium text-white cursor-pointer`
                  : `w-9 h-9 ${LIQUID_ICON_BTN}`
              }
            >
              {expanded ? (
                <>
                  <Minimize2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>Chiqish</span>
                </>
              ) : (
                <Maximize2 className="w-4 h-4 relative z-10" strokeWidth={1.75} />
              )}
            </button>
          </div>

          {expanded && showExitHint && (
            <div
              role="status"
              aria-live="polite"
              className={`pointer-events-none fixed top-3 left-1/2 -translate-x-1/2 z-[90] px-4 py-1.5 rounded-full ${LIQUID_FLOAT_BAR} border-cyan-200/35 text-[11px] font-medium text-cyan-50 whitespace-nowrap`}
            >
              Chiqish: Yuqoridagi tugma · Ctrl+Shift+E
            </div>
          )}

          {!expanded && (isReconnecting || !status.connected) && (
            <div
              role="status"
              aria-live="polite"
              className={`absolute top-3 left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-2 px-4 py-1.5 rounded-full ${LIQUID_FLOAT_BAR} border-amber-300/35 text-xs font-medium text-amber-100`}
            >
              <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" aria-hidden="true" />
              <span>
                {isReconnecting
                  ? 'Aloqa tiklanmoqda...'
                  : isPhone
                    ? 'Telefon ulanishi kutilmoqda...'
                    : 'PC ulanishi kutilmoqda...'}
              </span>
            </div>
          )}

          {/* Android Phone Mode Controls (unchanged functionality, frosted glass styling) */}
          {!expanded && isPhone && status.connected && (
            <>
              <div
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
                className={`absolute top-3 left-1/2 -translate-x-1/2 z-20 max-w-[calc(100%-1.5rem)] flex flex-wrap items-center justify-center gap-1.5 px-3 py-2 rounded-2xl ${LIQUID_FLOAT_BAR} border-pink-300/30 text-xs`}
              >
                <button
                  type="button"
                  onClick={() =>
                    onInstagramAutoSkip?.({
                      enabled: !igEnabled,
                      mode: igMode,
                      fallbackIntervalSec: igMode === 'timer' ? timerSec : 0,
                    })
                  }
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl border font-medium transition-all cursor-pointer ${
                    igEnabled
                      ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-100 shadow-[0_0_16px_rgba(52,211,153,0.3)]'
                      : 'bg-white/10 border-white/20 text-white/85 hover:bg-white/15'
                  }`}
                >
                  {igEnabled ? (
                    <Square className="w-3 h-3 fill-current" strokeWidth={2} />
                  ) : (
                    <Play className="w-3 h-3 fill-current" strokeWidth={2} />
                  )}
                  <span>{igEnabled ? 'Instagram Avto: YOQIQ' : "Instagram Avto-o'tkazish"}</span>
                </button>

                <select
                  aria-label="Instagram avto-o'tkazish rejimi"
                  value={igMode}
                  onChange={(e) => {
                    const nextMode = e.target.value as 'auto' | 'media_session' | 'visual' | 'timer';
                    onInstagramAutoSkip?.({
                      mode: nextMode,
                      fallbackIntervalSec: nextMode === 'timer' ? timerSec : 0,
                    });
                  }}
                  className="px-2 py-1 rounded-xl bg-black/50 border border-white/20 text-[11px] text-white focus:outline-none focus:border-cyan-300/60"
                >
                  <option value="auto">Avto (Aqlli)</option>
                  <option value="media_session">MediaSession</option>
                  <option value="visual">Vizual chiziq</option>
                  <option value="timer">Taymer (sekund)</option>
                </select>

                {igMode === 'timer' && (
                  <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-xl bg-black/40 border border-white/15">
                    <input
                      type="number"
                      min={3}
                      max={120}
                      value={timerSec}
                      onChange={(e) => {
                        const val = Math.max(3, Math.min(120, Number(e.target.value) || 12));
                        setTimerSec(val);
                        onInstagramAutoSkip?.({ mode: 'timer', fallbackIntervalSec: val });
                      }}
                      aria-label="Taymer soniyasi"
                      className="w-11 bg-transparent text-center text-[11px] text-cyan-200 focus:outline-none"
                    />
                    <span className="text-[10px] text-white/60">sek</span>
                  </div>
                )}

                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white/[0.06] border border-white/15 text-[11px] text-cyan-100 font-mono-tabular">
                  <span>O‘tkazildi: {igState?.skippedCount ?? 0}</span>
                  <button
                    type="button"
                    title="Hisoblagichni nolga tushirish"
                    aria-label="Hisoblagichni nolga tushirish"
                    onClick={() => onInstagramAutoSkip?.({ resetCounter: true })}
                    className="ml-0.5 text-white/60 hover:text-white cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" strokeWidth={1.75} />
                  </button>
                </span>

                {igState?.lastEvent && (
                  <span className="hidden sm:inline text-[11px] text-white/65 max-w-[200px] truncate px-1">
                    {igState.lastEvent}
                  </span>
                )}
              </div>

              <div
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
                className={`absolute bottom-3 left-1/2 -translate-x-1/2 z-20 max-w-[calc(100%-1.5rem)] flex flex-wrap items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-full ${LIQUID_FLOAT_BAR}`}
              >
                <button
                  type="button"
                  onClick={() => onPhoneAction?.('back')}
                  title="Orqaga (Back)"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-[11px] text-white/90 cursor-pointer transition-colors"
                >
                  <ChevronLeft className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>Orqaga</span>
                </button>
                <button
                  type="button"
                  onClick={() => onPhoneAction?.('home')}
                  title="Uy ekrani (Home)"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-[11px] text-white/90 cursor-pointer transition-colors"
                >
                  <Home className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>Uy</span>
                </button>
                <button
                  type="button"
                  onClick={() => onPhoneAction?.('open_instagram')}
                  title="Instagramni ochish"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-pink-500/25 hover:bg-pink-500/35 border border-pink-400/40 text-[11px] text-pink-100 cursor-pointer transition-colors"
                >
                  <Instagram className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>Instagram</span>
                </button>
                <button
                  type="button"
                  onClick={() => onPhoneAction?.('prev_reel')}
                  title="Oldingi Reel"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-[11px] text-white/90 cursor-pointer transition-colors"
                >
                  <SkipBack className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>Oldingi</span>
                </button>
                <button
                  type="button"
                  onClick={() => onPhoneAction?.('next_reel')}
                  title="Keyingi Reel ga o'tkazish"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-cyan-500/30 hover:bg-cyan-500/45 border border-cyan-300/45 text-[11px] font-medium text-cyan-50 cursor-pointer transition-colors"
                >
                  <span>Keyingi</span>
                  <SkipForward className="w-3.5 h-3.5" strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  onClick={() => onPhoneAction?.('like_double_tap')}
                  title="Ikki marta bosib layk qo'yish"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/40 text-[11px] text-rose-100 cursor-pointer transition-colors"
                >
                  <Heart className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>Layk</span>
                </button>
              </div>
            </>
          )}

          {/* Windows Unlock PIN Floating Bar */}
          {!expanded && shouldShowUnlockBar && (
            <form
              onSubmit={handleUnlockSubmit}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              aria-label="Windows qulfini ochish"
              className={`absolute bottom-16 left-1/2 -translate-x-1/2 z-30 w-[calc(100%-1.5rem)] max-w-md flex flex-wrap sm:flex-nowrap items-center gap-2 px-3 py-2 rounded-2xl ${LIQUID_FLOAT_BAR} border-cyan-200/35`}
            >
              <button
                type="button"
                onClick={() => onPressKey('Space')}
                title="Qulf ekranini uyg'otish (Space)"
                aria-label="Qulf ekranini uyg'otish"
                className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/20 text-[11px] font-medium text-cyan-100 whitespace-nowrap cursor-pointer transition-colors"
              >
                <Lock className="w-3.5 h-3.5 text-cyan-300" strokeWidth={1.75} />
                <span>Uyg‘otish</span>
              </button>

              <div className="relative flex-1 min-w-[140px] flex items-center">
                <input
                  type={showCode ? 'text' : 'password'}
                  value={unlockCode}
                  onChange={(e) => setUnlockCode(e.target.value)}
                  placeholder="PIN yoki parol..."
                  aria-label="PIN yoki parol"
                  autoComplete="off"
                  disabled={unlocking}
                  className="w-full pl-3 pr-8 py-2 rounded-xl bg-black/40 border border-white/20 text-xs text-white placeholder:text-slate-400 focus:outline-none focus:border-cyan-300/60 disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={() => setShowCode((prev) => !prev)}
                  aria-label={showCode ? 'Kodni yashirish' : "Kodni ko'rsatish"}
                  className="absolute right-2.5 text-slate-300 hover:text-white cursor-pointer"
                >
                  {showCode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>

              <button
                type="submit"
                disabled={!unlockCode || unlocking}
                aria-label="Kodni yuborib ochish"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-cyan-500/30 hover:bg-cyan-500/45 disabled:opacity-45 border border-cyan-300/50 text-xs font-semibold text-white whitespace-nowrap cursor-pointer transition-colors"
              >
                <Unlock className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>{unlocking ? 'Ochilmoqda...' : 'Ochish'}</span>
              </button>

              {unlockStatus && (
                <span className="text-[10px] text-cyan-300 font-medium px-1">{unlockStatus}</span>
              )}
            </form>
          )}

          {/* Unified Real PC Glassmorphic Bottom Thumb Dock (desktop + mobile + fullscreen) */}
          {!isPhone && (
            <>
              <RealPcActionsSheet
                open={actionsOpen}
                onClose={() => setActionsOpen(false)}
                zoom={zoom}
                onZoomIn={() => updateZoom(zoom + 0.5)}
                onZoomOut={() => updateZoom(zoom - 0.5)}
                onZoomReset={() => updateZoom(1)}
                dragLock={dragLock}
                onToggleDragLock={() => {
                  setDragLock((prev) => {
                    const next = !prev;
                    if (next && controlMode !== 'trackpad') {
                      setControlMode('trackpad');
                    }
                    showToast(next ? 'Surish yoqildi: ekranda barmoq suring' : 'Surish o‘chirildi');
                    return next;
                  });
                }}
                onClickAction={(btn) => {
                  const pt = virtualCursorRef.current;
                  spawnRipple(pt.x, pt.y, btn);
                  onClickAt(pt.x, pt.y, btn);
                }}
                onScrollAction={(dir, clicks = 4) => {
                  const pt = virtualCursorRef.current;
                  const delta = dir === 'down' || dir === 'right' ? 120 : -120;
                  onScrollAt(pt.x, pt.y, delta, clicks, dir);
                }}
                onSendKey={sendKeyWithSticky}
                stickyMods={stickyMods}
                onToggleStickyMod={(mod) =>
                  setStickyMods((prev) => ({ ...prev, [mod]: !prev[mod] }))
                }
                onClearStickyMods={() => setStickyMods(DEFAULT_STICKY_MODIFIERS)}
                speakerEnabled={speakerEnabled}
                audioUnlocked={audioUnlocked}
                mutePcSpeaker={mutePcSpeaker}
                speakerMutedState={status.speakerMuted ?? true}
                onToggleSpeaker={handleToggleSpeaker}
                onTogglePcKarnay={handleTogglePcKarnay}
                showUnlockBar={shouldShowUnlockBar}
                onToggleUnlockBar={() => setManualUnlockBar((prev) => !prev)}
                isLocked={isLocked}
              />

              <div
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
                aria-label="Real PC boshqaruv paneli"
                className={`absolute bottom-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1 p-1 rounded-full ${LIQUID_FLOAT_BAR} max-w-[calc(100%-1rem)]`}
              >
                {/* Mode Toggle: Trackpad <-> Direct */}
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={toggleControlMode}
                  aria-pressed={controlMode === 'trackpad'}
                  title={
                    controlMode === 'trackpad'
                      ? 'Hozir: Tachpad rejimi (almashtirish uchun bosing)'
                      : 'Hozir: To‘g‘ri bosish rejimi (almashtirish uchun bosing)'
                  }
                  className={`inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-full text-[11px] font-medium whitespace-nowrap transition-all duration-150 cursor-pointer shrink-0 ${
                    controlMode === 'trackpad'
                      ? 'bg-cyan-400/24 border border-cyan-200/45 text-cyan-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.3)]'
                      : 'bg-white/[0.06] hover:bg-white/[0.14] border border-transparent text-white/88'
                  }`}
                >
                  {controlMode === 'trackpad' ? (
                    <MousePointer2 className="w-3.5 h-3.5 text-cyan-200" strokeWidth={1.75} />
                  ) : (
                    <Hand className="w-3.5 h-3.5" strokeWidth={1.75} />
                  )}
                  <span className="hidden sm:inline">
                    {controlMode === 'trackpad' ? 'Tachpad' : 'To‘g‘ri'}
                  </span>
                </button>

                {/* Quick Right-Click button (essential on mobile phones!) */}
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const pt = virtualCursorRef.current;
                    vibrateShort(10);
                    spawnRipple(pt.x, pt.y, 'right');
                    onClickAt(pt.x, pt.y, 'right');
                  }}
                  title="O‘ng tugmani bosish (Right Click)"
                  aria-label="O‘ng tugmani bosish"
                  className="inline-flex items-center justify-center h-9 px-2.5 rounded-full bg-white/[0.06] hover:bg-white/[0.15] text-[11px] font-medium text-white/88 whitespace-nowrap transition-colors cursor-pointer shrink-0"
                >
                  <span>O‘ng</span>
                </button>

                {/* Quick Zoom cycle */}
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={cycleZoomPreset}
                  title="Masshtabni almashtirish (yoki 2 barmoq bilan kattalashtiring)"
                  aria-label="Masshtabni almashtirish"
                  className={`inline-flex items-center justify-center gap-1 h-9 px-2.5 rounded-full text-[11px] font-mono-tabular whitespace-nowrap transition-colors cursor-pointer shrink-0 ${
                    zoom > 1.02
                      ? 'bg-cyan-400/22 border border-cyan-200/40 text-cyan-100'
                      : 'bg-white/[0.06] hover:bg-white/[0.15] border border-transparent text-white/88'
                  }`}
                >
                  <ZoomIn className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>{Math.round(zoom * 100)}%</span>
                </button>

                {/* Speaker Audio Toggle */}
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleToggleSpeaker}
                  aria-label={
                    speakerEnabled
                      ? audioUnlocked
                        ? 'PC ovozini o‘chirish'
                        : 'Telefon ovozini yoqish uchun bosing'
                      : 'PC ovozini eshitish'
                  }
                  title={
                    status.audioError ||
                    (speakerEnabled
                      ? audioUnlocked
                        ? status.audioDevice || 'PC ovozi: Yoqiq'
                        : 'Ovozni yoqish uchun bosing'
                      : 'PC ovozi: O‘chiq')
                  }
                  className={`inline-flex items-center justify-center gap-1 h-9 px-2.5 rounded-full text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer shrink-0 ${
                    speakerEnabled
                      ? audioUnlocked
                        ? 'bg-emerald-500/24 border border-emerald-300/45 text-emerald-100'
                        : 'bg-amber-500/28 border border-amber-300/60 text-amber-100 animate-pulse'
                      : 'bg-white/[0.06] hover:bg-white/[0.15] border border-transparent text-white/85'
                  }`}
                >
                  {speakerEnabled ? (
                    <Volume2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                  ) : (
                    <VolumeX className="w-3.5 h-3.5" strokeWidth={1.75} />
                  )}
                  {speakerEnabled && receivingAudio && audioUnlocked && (
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-300" aria-hidden="true" />
                  )}
                </button>

                {/* Virtual Keyboard Trigger */}
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (keyboardFocused) {
                      mobileInputRef.current?.blur();
                    } else {
                      focusMobileKeyboardInput(mobileInputRef.current);
                    }
                  }}
                  aria-pressed={keyboardFocused}
                  aria-label={keyboardFocused ? 'Klaviaturani yopish' : 'Ekran klaviaturasini ochish'}
                  title={keyboardFocused ? 'Klaviaturani yopish' : 'Klaviatura'}
                  className={`inline-flex items-center justify-center w-9 h-9 rounded-full transition-colors cursor-pointer shrink-0 ${
                    keyboardFocused
                      ? 'bg-cyan-400/28 border border-cyan-200/55 text-cyan-50'
                      : 'bg-white/[0.06] hover:bg-white/[0.15] border border-transparent text-white/90'
                  }`}
                >
                  <Keyboard className="w-4 h-4" strokeWidth={1.75} />
                </button>

                {/* Expandable Quick Actions & Shortcuts Sheet Trigger */}
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setActionsOpen((prev) => !prev)}
                  aria-expanded={actionsOpen}
                  aria-label="Tezkor tugmalar va amallar"
                  title="Tezkor tugmalar, Alt+Tab, Ctrl+C/V, Win+L, scroll"
                  className={`inline-flex items-center justify-center gap-1 h-9 px-3 rounded-full text-[11px] font-medium whitespace-nowrap transition-all duration-150 cursor-pointer shrink-0 ${
                    actionsOpen || stickyActive || dragLock
                      ? 'bg-cyan-400/28 border border-cyan-200/55 text-cyan-50'
                      : 'bg-white/[0.09] hover:bg-white/[0.17] border border-white/[0.12] text-white/95'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span>Amallar</span>
                </button>
              </div>
            </>
          )}

          <RemoteScreenKeyboardBridge
            inputRef={mobileInputRef}
            keyboardFocused={keyboardFocused}
            onFocusChange={setKeyboardFocused}
            specialKeyMap={SPECIAL_KEY_MAP}
            enterKey="Enter"
            backspaceKey="Backspace"
            ctrlKeyCase="upper"
            altF4Key="Alt+F4"
            hideToggleButton={!isPhone || expanded}
            onTypeText={sendTypeWithSticky}
            onPressKey={sendKeyWithSticky}
          />
        </>
      ) : (
        <div className={`${LIQUID_CARD} rounded-3xl text-center space-y-4 p-7 sm:p-8 max-w-md mx-4 border-white/[0.17]`}>
          <div className="text-base font-semibold text-white tracking-tight">
            Telefon yoki haqiqiy kompyuter ekrani kutilmoqda...
          </div>
          <p className="text-xs text-white/65 leading-relaxed">
            Android telefoningizda (Termux / ADB) <span className="font-mono text-cyan-200">jarvis-phone-agent.sh</span> ni yoki Windows / Kali Linux kompyuteringizda agentni ishga tushiring — jonli ekran shu yerda ochiladi.
          </p>
          {onOpenPcModal && (
            <button
              type="button"
              onClick={onOpenPcModal}
              className={`${LIQUID_PILL_BTN_PRIMARY} py-2.5 mx-auto`}
            >
              <span className="relative z-10">Telefon / PC Ulash</span>
              <ChevronRight className="w-3.5 h-3.5 relative z-10" strokeWidth={1.75} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
