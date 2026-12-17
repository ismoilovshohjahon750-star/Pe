import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Heart,
  Home,
  Instagram,
  Lock,
  Maximize2,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  Square,
  Unlock,
  Volume2,
  VolumeX,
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
  resolveKeyboardLockedPortrait,
  shouldOpenRemoteTouchKeyboard,
} from '../utils/remoteKeyboard.ts';
import {
  focusMobileKeyboardInput,
  RemoteScreenKeyboardBridge,
} from './RemoteScreenKeyboardBridge.tsx';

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

interface RealWin10ViewProps {
  status: RealAgentStatus;
  frame: RealAgentFrame | null;
  allowRotate?: boolean;
  onMoveAt?: (x: number, y: number) => void;
  onDragAt?: (startX: number, startY: number, endX: number, endY: number, button: 'left' | 'right') => void;
  onClickAt: (x: number, y: number, button: 'left' | 'right' | 'double') => void;
  onScrollAt: (x: number, y: number, deltaY: number) => void;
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
  const pointerDownRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    x: number;
    y: number;
    button: number;
    moved: boolean;
  } | null>(null);
  const suppressNextClickRef = useRef(false);
  const historyPushedRef = useRef(false);
  const exitHintTimerRef = useRef<number | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [showExitHint, setShowExitHint] = useState(false);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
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

  const enterExpanded = useCallback(() => {
    setExpanded(true);
    setShowExitHint(true);
    if (exitHintTimerRef.current !== null) {
      window.clearTimeout(exitHintTimerRef.current);
    }
    exitHintTimerRef.current = window.setTimeout(() => {
      setShowExitHint(false);
      exitHintTimerRef.current = null;
    }, 2800);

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
      if (exitHintTimerRef.current !== null) {
        window.clearTimeout(exitHintTimerRef.current);
      }
      if (typeof window !== 'undefined' && historyPushedRef.current) {
        historyPushedRef.current = false;
        try {
          window.history.back();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const isPhone = status.deviceType === 'phone' || /android/i.test(status.osVersion || '');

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
  const screenW = status.screenWidth || frame?.width || (isPhone ? 1080 : 1920);
  const screenH = status.screenHeight || frame?.height || (isPhone ? 2400 : 1080);
  const isLocked = Boolean(frame?.locked ?? status.locked);
  const isReconnecting = Boolean(status.reconnecting);
  const igState = status.instagramAutoSkip;
  const igEnabled = Boolean(igState?.enabled);
  const igMode = igState?.mode || 'auto';

  const effectiveAllowRotate = allowRotate && screenW >= screenH;
  const isPortrait = resolveKeyboardLockedPortrait(
    effectiveAllowRotate,
    boxSize.width,
    boxSize.height,
    keyboardFocused,
    prevPortraitRef.current,
  );
  prevPortraitRef.current = isPortrait;

  const availW = isPortrait ? boxSize.height : boxSize.width;
  const availH = isPortrait ? boxSize.width : boxSize.height;
  const scale = Math.max(0.1, Math.min(availW / screenW, availH / screenH));
  const fitW = Math.floor(screenW * scale);
  const fitH = Math.floor(screenH * scale);

  const mapCoords = (e: React.MouseEvent<HTMLImageElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return mapClientPointToScreen(e.clientX, e.clientY, rect, screenW, screenH, isPortrait);
  };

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
        onTypeText(action.text, action.enter);
        return true;
      }
      return false;
    },
    [onPressKey, onTypeText],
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
      if (target === mobileInputRef.current) {
        return;
      }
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

  const shouldShowUnlockBar = !isPhone && (isLocked || manualUnlockBar);

  const handleUnlockSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!unlockCode || unlocking) return;
    setUnlocking(true);
    setUnlockStatus('Yuborilmoqda...');
    try {
      if (onUnlockPc) {
        const res = await onUnlockPc({ pin: unlockCode, wake: true });
        setUnlockStatus(res.ok ? 'PIN yuborildi!' : (res.error || 'Xatolik'));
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
          ? 'fixed inset-0 z-[80] w-screen h-[100dvh] flex items-center justify-center bg-[#03060C] overflow-hidden focus:outline-none select-none'
          : 'relative flex-1 min-h-0 w-full flex items-center justify-center bg-[#03060C] overflow-hidden focus:outline-none'
      }
    >
      {frame?.data ? (
        <>
          <img
            src={`data:${frame.mimeType};base64,${frame.data}`}
            alt={isPhone ? 'Connected Android phone live stream' : 'Connected real PC live stream'}
            draggable={false}
            decoding="sync"
            style={{
              width: `${fitW}px`,
              height: `${fitH}px`,
              maxWidth: 'none',
              maxHeight: 'none',
              touchAction: expanded ? 'none' : 'manipulation',
              transform: isPortrait ? 'rotate(90deg)' : undefined,
            }}
            onPointerDown={(e) => {
              lastPointerTypeRef.current = e.pointerType || '';
              if (e.button === 0 || e.button === 2) {
                const { x, y } = mapCoords(e);
                pointerDownRef.current = {
                  pointerId: e.pointerId,
                  clientX: e.clientX,
                  clientY: e.clientY,
                  x,
                  y,
                  button: e.button,
                  moved: false,
                };
              }
            }}
            onPointerMove={(e) => {
              const down = pointerDownRef.current;
              if (down && down.pointerId === e.pointerId) {
                if (!down.moved && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) >= 10) {
                  down.moved = true;
                }
                return;
              }
              if (isPhone || e.pointerType !== 'mouse' || !onMoveAt) return;
              const now = Date.now();
              if (now - lastMoveAt.current < 85) return;
              lastMoveAt.current = now;
              const { x, y } = mapCoords(e);
              onMoveAt(x, y);
            }}
            onPointerUp={(e) => {
              const down = pointerDownRef.current;
              if (!down || down.pointerId !== e.pointerId) return;
              pointerDownRef.current = null;
              if (down.moved) {
                const { x, y } = mapCoords(e);
                suppressNextClickRef.current = true;
                window.setTimeout(() => {
                  suppressNextClickRef.current = false;
                }, 150);
                if (onDragAt) {
                  onDragAt(down.x, down.y, x, y, down.button === 2 ? 'right' : 'left');
                } else {
                  onClickAt(x, y, down.button === 2 ? 'right' : 'left');
                }
              }
            }}
            onPointerCancel={() => {
              pointerDownRef.current = null;
            }}
            onClick={(e) => {
              if (suppressNextClickRef.current) {
                suppressNextClickRef.current = false;
                return;
              }
              const { x, y } = mapCoords(e);
              onClickAt(x, y, 'left');
              const openKeyboard = shouldOpenRemoteTouchKeyboard({
                pointerType: lastPointerTypeRef.current,
                touchCapable: isTouchCapableEnvironment(),
                x,
                y,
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
            }}
            onDoubleClick={(e) => {
              const { x, y } = mapCoords(e);
              onClickAt(x, y, 'double');
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (suppressNextClickRef.current) {
                suppressNextClickRef.current = false;
                return;
              }
              const { x, y } = mapCoords(e);
              onClickAt(x, y, 'right');
            }}
            onWheel={(e) => {
              const now = Date.now();
              if (now - lastWheelAt.current < 80) return;
              lastWheelAt.current = now;
              const { x, y } = mapCoords(e);
              onScrollAt(x, y, e.deltaY);
            }}
            className="shrink-0 select-none cursor-default"
          />

          {!expanded && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={enterExpanded}
              aria-label="Ekranni kattalashtirish"
              title="Ekranni kattalashtirish (Chiqish: Ctrl+Shift+E)"
              className="absolute top-3 right-3 z-30 inline-flex items-center justify-center w-9 h-9 rounded-full bg-[#0F172A]/85 supports-[backdrop-filter]:bg-white/10 supports-[backdrop-filter]:backdrop-blur-xl border border-white/25 text-white/85 hover:text-white hover:bg-white/20 shadow-[0_4px_14px_rgba(0,0,0,0.45)] transition-all duration-150 cursor-pointer"
            >
              <Maximize2 className="w-4 h-4" strokeWidth={1.75} />
            </button>
          )}

          {expanded && showExitHint && (
            <div
              role="status"
              aria-live="polite"
              className="pointer-events-none fixed top-3 left-1/2 -translate-x-1/2 z-[90] px-3.5 py-1.5 rounded-xl bg-[#0B1220]/90 supports-[backdrop-filter]:bg-[#0B1220]/75 supports-[backdrop-filter]:backdrop-blur-xl border border-cyan-300/35 text-[11px] font-medium text-cyan-100 shadow-[0_8px_24px_rgba(0,0,0,0.6)] whitespace-nowrap"
            >
              Chiqish: Shift+Ctrl+E (Kompyuter) · Orqaga (Telefon)
            </div>
          )}

          {!expanded && (isReconnecting || !status.connected) && (
            <div
              role="status"
              aria-live="polite"
              className="absolute top-3 left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#0F172A]/90 supports-[backdrop-filter]:bg-[#0F172A]/75 supports-[backdrop-filter]:backdrop-blur-xl border border-amber-300/35 text-xs font-medium text-amber-100 shadow-[0_6px_20px_rgba(0,0,0,0.5)]"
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

          {!expanded && isPhone && status.connected && (
            <>
              {/* Top floating Instagram Reels Auto-Skip Bar */}
              <div
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
                className="absolute top-3 left-1/2 -translate-x-1/2 z-20 max-w-[calc(100%-1.5rem)] flex flex-wrap items-center justify-center gap-1.5 px-3 py-2 rounded-2xl bg-[#0B1220]/90 supports-[backdrop-filter]:bg-[#0B1220]/75 supports-[backdrop-filter]:backdrop-blur-2xl border border-pink-400/30 shadow-[0_10px_28px_rgba(0,0,0,0.55)] text-xs"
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
                  <span>{igEnabled ? "Instagram Avto: YOQIQ" : "Instagram Avto-o'tkazish"}</span>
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

              {/* Bottom floating Android quick navigation + Reel controls */}
              <div
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
                className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 max-w-[calc(100%-1.5rem)] flex flex-wrap items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-full bg-[#0B1220]/90 supports-[backdrop-filter]:bg-[#0B1220]/75 supports-[backdrop-filter]:backdrop-blur-2xl border border-white/20 shadow-[0_8px_24px_rgba(0,0,0,0.6)]"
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

          {!expanded && shouldShowUnlockBar && (
            <form
              onSubmit={handleUnlockSubmit}
              onKeyDown={(e) => e.stopPropagation()}
              aria-label="Windows qulfini ochish"
              className="absolute bottom-14 sm:bottom-3 left-1/2 -translate-x-1/2 z-20 w-[calc(100%-1.5rem)] max-w-md flex flex-wrap sm:flex-nowrap items-center gap-2 px-3 py-2 rounded-2xl bg-[#0B1220]/92 supports-[backdrop-filter]:bg-[#0B1220]/80 supports-[backdrop-filter]:backdrop-blur-2xl border border-cyan-300/35 shadow-[0_12px_32px_rgba(0,0,0,0.65)]"
            >
              <button
                type="button"
                onClick={() => onPressKey('Space')}
                title="Qulf ekranini uyg'otish (Space)"
                aria-label="Qulf ekranini uyg'otish"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/20 text-[11px] font-medium text-cyan-100 whitespace-nowrap cursor-pointer transition-colors"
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
                  className="w-full pl-3 pr-8 py-1.5 rounded-xl bg-black/40 border border-white/20 text-xs text-white placeholder:text-slate-400 focus:outline-none focus:border-cyan-300/60 disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={() => setShowCode((prev) => !prev)}
                  aria-label={showCode ? 'Kodni yashirish' : "Kodni ko'rsatish"}
                  className="absolute right-2 text-slate-300 hover:text-white cursor-pointer"
                >
                  {showCode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>

              <button
                type="submit"
                disabled={!unlockCode || unlocking}
                aria-label="Kodni yuborib ochish"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-cyan-500/30 hover:bg-cyan-500/45 disabled:opacity-45 border border-cyan-300/50 text-xs font-semibold text-white whitespace-nowrap cursor-pointer transition-colors"
              >
                <Unlock className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>{unlocking ? 'Ochilmoqda...' : 'Ochish'}</span>
              </button>

              {unlockStatus && (
                <span className="text-[10px] text-cyan-300 font-medium px-1">
                  {unlockStatus}
                </span>
              )}
            </form>
          )}

          {!expanded && !isPhone && (
            <div className="absolute bottom-3 right-14 z-20 flex flex-wrap items-center justify-end gap-1.5 max-w-[calc(100%-5rem)]">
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
                      ? status.audioDevice || 'PC ovozi: Yoqiq (Brauzerda)'
                      : 'Brauzer ovozini yoqish uchun bosing'
                    : 'PC ovozi: O‘chiq')
                }
                className={`inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-full border text-[11px] font-medium transition-all duration-150 cursor-pointer ${
                  speakerEnabled
                    ? audioUnlocked
                      ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-100 shadow-[0_0_16px_rgba(52,211,153,0.3)]'
                      : 'bg-amber-500/30 border-amber-300/75 text-amber-100 shadow-[0_0_16px_rgba(251,191,36,0.35)] animate-pulse'
                    : 'bg-[#0F172A]/85 supports-[backdrop-filter]:bg-white/10 supports-[backdrop-filter]:backdrop-blur-xl border-white/25 text-white/85 hover:text-white hover:bg-white/20 shadow-[0_4px_14px_rgba(0,0,0,0.45)]'
                }`}
              >
                {speakerEnabled ? (
                  <Volume2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                ) : (
                  <VolumeX className="w-3.5 h-3.5" strokeWidth={1.75} />
                )}
                <span>
                  {!speakerEnabled
                    ? 'Ovozsiz'
                    : audioUnlocked
                      ? 'Ovoz'
                      : 'Ovozni yoqish'}
                </span>
                {speakerEnabled && receivingAudio && audioUnlocked && (
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-300" aria-hidden="true" />
                )}
              </button>

              {speakerEnabled && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleTogglePcKarnay}
                  aria-label={mutePcSpeaker ? 'PC karnayini yoqish' : 'PC karnayini o‘chirish'}
                  title={
                    status.audioError ||
                    (mutePcSpeaker
                      ? 'PC karnayi o‘chiq (ovoz faqat veb-saytga keladi)'
                      : 'PC karnayi yoqiq (ovoz PC va saytda)')
                  }
                  className={`inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-full border text-[11px] font-medium transition-all duration-150 cursor-pointer ${
                    mutePcSpeaker && (status.speakerMuted ?? true)
                      ? 'bg-cyan-500/25 border-cyan-300/60 text-cyan-100 shadow-[0_0_14px_rgba(34,211,238,0.3)]'
                      : 'bg-amber-500/20 border-amber-300/50 text-amber-100'
                  }`}
                >
                  <span>
                    {mutePcSpeaker && (status.speakerMuted ?? true)
                      ? 'Karnay: O‘chiq'
                      : 'Karnay: Yoqiq'}
                  </span>
                </button>
              )}

              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setManualUnlockBar((prev) => !prev)}
                aria-label="PIN kiritish panelini ochish/yopish"
                title="PIN kiritish panelini ochish/yopish"
                className={`inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-full border text-[11px] font-medium transition-all duration-150 cursor-pointer ${
                  shouldShowUnlockBar
                    ? 'bg-cyan-500/30 border-cyan-300/70 text-cyan-100 shadow-[0_0_16px_rgba(34,211,238,0.4)]'
                    : 'bg-[#0F172A]/85 supports-[backdrop-filter]:bg-white/10 supports-[backdrop-filter]:backdrop-blur-xl border-white/25 text-white/85 hover:text-white hover:bg-white/20 shadow-[0_4px_14px_rgba(0,0,0,0.45)]'
                }`}
              >
                <Unlock className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>PIN Panel</span>
              </button>

              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onPressKey('Win+L')}
                aria-label="PC ni qulflash (Win+L)"
                title="PC ni qulflash (Win+L)"
                className={`inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-full border text-[11px] font-medium transition-all duration-150 cursor-pointer ${
                  isLocked
                    ? 'bg-cyan-500/30 border-cyan-300/70 text-cyan-100 shadow-[0_0_16px_rgba(34,211,238,0.4)]'
                    : 'bg-[#0F172A]/85 supports-[backdrop-filter]:bg-white/10 supports-[backdrop-filter]:backdrop-blur-xl border-white/25 text-white/85 hover:text-white hover:bg-white/20 shadow-[0_4px_14px_rgba(0,0,0,0.45)]'
                }`}
              >
                <Lock className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>Win+L</span>
              </button>
            </div>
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
            hideToggleButton={expanded}
            onTypeText={onTypeText}
            onPressKey={onPressKey}
          />
        </>
      ) : (
        <div className="text-center space-y-3 p-6 max-w-md">
          <div className="text-sm font-medium text-slate-100">
            Telefon yoki haqiqiy kompyuter ekrani kutilmoqda...
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Android telefoningizda (Termux / ADB) <span className="font-mono text-cyan-200">jarvis-phone-agent.sh</span> ni yoki Windows / Kali Linux kompyuteringizda agentni ishga tushiring — jonli ekran shu yerda ochiladi.
          </p>
          {onOpenPcModal && (
            <button
              type="button"
              onClick={onOpenPcModal}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-medium bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-300/45 text-cyan-100 transition-colors cursor-pointer"
            >
              <span>Telefon / PC Ulash</span>
              <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.75} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
