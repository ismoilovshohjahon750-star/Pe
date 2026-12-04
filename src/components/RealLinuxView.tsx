import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Volume2, VolumeX } from 'lucide-react';
import {
  mapClientPointToScreen,
  type LinuxDesktopStatus,
  type RealAgentFrame,
} from '../desktop/bridge.ts';
import {
  base64ToFloat32Pcm,
  downsampleFloat32ToInt16,
  int16ToBase64,
} from '../utils/remoteAudio.ts';
import {
  isTouchCapableEnvironment,
  resolveKeyboardLockedPortrait,
  shouldOpenRemoteTouchKeyboard,
} from '../utils/remoteKeyboard.ts';
import {
  focusMobileKeyboardInput,
  RemoteScreenKeyboardBridge,
} from './RemoteScreenKeyboardBridge.tsx';

interface AudioPacket {
  sampleRate: number;
  channels: number;
  data: string;
}

interface RealLinuxViewProps {
  status: LinuxDesktopStatus;
  frame: RealAgentFrame | null;
  allowRotate?: boolean;
  onClickAt: (x: number, y: number, button: 'left' | 'right' | 'double') => void;
  onScrollAt: (x: number, y: number, deltaY: number) => void;
  onTypeText: (text: string, enter: boolean) => void;
  onPressKey: (key: string) => void;
  registerAudioHandler?: (handler: ((packet: AudioPacket) => void) | null) => void;
  onSpeakerToggle?: (enabled: boolean) => void;
  onMicStateChange?: (enabled: boolean) => void;
  onMicAudio?: (base64Pcm: string) => void;
  onRetry?: () => void;
}

const SPECIAL_KEY_MAP: Record<string, string> = {
  Enter: 'Return',
  Escape: 'Escape',
  Backspace: 'BackSpace',
  Tab: 'Tab',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
  PageUp: 'Prior',
  PageDown: 'Next',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ' ': 'space',
};

export function RealLinuxView({
  status,
  frame,
  allowRotate = true,
  onClickAt,
  onScrollAt,
  onTypeText,
  onPressKey,
  registerAudioHandler,
  onSpeakerToggle,
  onMicStateChange,
  onMicAudio,
  onRetry,
}: RealLinuxViewProps) {
  const lastWheelAt = useRef(0);
  const lastPointerTypeRef = useRef<string>('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const [speakerEnabled, setSpeakerEnabled] = useState(true);
  const [micEnabled, setMicEnabled] = useState(false);
  const [audioNotice, setAudioNotice] = useState<string | null>(null);
  const speakerEnabledRef = useRef(true);
  const speakerCtxRef = useRef<AudioContext | null>(null);
  const nextPlayTimeRef = useRef(0);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const micProcRef = useRef<ScriptProcessorNode | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const micGainRef = useRef<GainNode | null>(null);

  const registerAudioHandlerRef = useRef(registerAudioHandler);
  registerAudioHandlerRef.current = registerAudioHandler;
  const onSpeakerToggleRef = useRef(onSpeakerToggle);
  onSpeakerToggleRef.current = onSpeakerToggle;
  const onMicStateChangeRef = useRef(onMicStateChange);
  onMicStateChangeRef.current = onMicStateChange;
  const onMicAudioRef = useRef(onMicAudio);
  onMicAudioRef.current = onMicAudio;

  const prevPortraitRef = useRef(false);
  const [boxSize, setBoxSize] = useState({ width: 1280, height: 720 });

  const showAudioNotice = useCallback((msg: string) => {
    setAudioNotice(msg);
    setTimeout(() => {
      setAudioNotice((cur) => (cur === msg ? null : cur));
    }, 3500);
  }, []);

  const ensureSpeakerAudioContext = useCallback((): AudioContext | null => {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    if (!speakerCtxRef.current || speakerCtxRef.current.state === 'closed') {
      try {
        speakerCtxRef.current = new AudioCtx({ latencyHint: 'interactive' });
      } catch {
        speakerCtxRef.current = new AudioCtx();
      }
      nextPlayTimeRef.current = speakerCtxRef.current.currentTime + 0.05;
    }
    if (speakerCtxRef.current.state === 'suspended') {
      void speakerCtxRef.current.resume().catch(() => {});
    }
    return speakerCtxRef.current;
  }, []);

  const stopMicCapture = useCallback(() => {
    try {
      micProcRef.current?.disconnect();
    } catch {}
    try {
      micSourceRef.current?.disconnect();
    } catch {}
    try {
      micGainRef.current?.disconnect();
    } catch {}
    micProcRef.current = null;
    micSourceRef.current = null;
    micGainRef.current = null;

    if (micStreamRef.current) {
      for (const track of micStreamRef.current.getTracks()) {
        track.stop();
      }
      micStreamRef.current = null;
    }
    if (micCtxRef.current) {
      void micCtxRef.current.close().catch(() => {});
      micCtxRef.current = null;
    }
    setMicEnabled(false);
    onMicStateChangeRef.current?.(false);
  }, []);

  const stopSpeakerPlayback = useCallback(() => {
    speakerEnabledRef.current = false;
    setSpeakerEnabled(false);
    nextPlayTimeRef.current = 0;
    if (speakerCtxRef.current) {
      void speakerCtxRef.current.close().catch(() => {});
      speakerCtxRef.current = null;
    }
    onSpeakerToggleRef.current?.(false);
  }, []);

  // Auto-subscribe Zorin OS speaker stream and unlock AudioContext on first user gesture
  useEffect(() => {
    onSpeakerToggleRef.current?.(true);

    const unlockOnGesture = () => {
      if (!speakerEnabledRef.current) return;
      ensureSpeakerAudioContext();
    };
    window.addEventListener('pointerdown', unlockOnGesture, { passive: true });
    window.addEventListener('touchend', unlockOnGesture, { passive: true });
    window.addEventListener('click', unlockOnGesture, { passive: true });
    window.addEventListener('keydown', unlockOnGesture, { passive: true });

    return () => {
      window.removeEventListener('pointerdown', unlockOnGesture);
      window.removeEventListener('touchend', unlockOnGesture);
      window.removeEventListener('click', unlockOnGesture);
      window.removeEventListener('keydown', unlockOnGesture);
    };
  }, [ensureSpeakerAudioContext]);

  useEffect(() => {
    const reg = registerAudioHandlerRef.current;
    if (!reg) return;
    reg((packet) => {
      if (!speakerEnabledRef.current) return;
      const ctx = ensureSpeakerAudioContext();
      if (!ctx || ctx.state !== 'running') return;

      const samples = base64ToFloat32Pcm(packet.data);
      if (samples.length === 0) return;

      const sampleRate = packet.sampleRate || 24000;
      const audioBuffer = ctx.createBuffer(1, samples.length, sampleRate);
      audioBuffer.copyToChannel(new Float32Array(samples), 0);

      const src = ctx.createBufferSource();
      src.buffer = audioBuffer;
      src.connect(ctx.destination);

      const now = ctx.currentTime;
      if (nextPlayTimeRef.current < now - 0.02 || nextPlayTimeRef.current > now + 0.45) {
        nextPlayTimeRef.current = now + 0.05;
      } else if (nextPlayTimeRef.current < now) {
        nextPlayTimeRef.current = now + 0.005;
      }
      src.start(nextPlayTimeRef.current);
      nextPlayTimeRef.current += audioBuffer.duration;
    });
    return () => registerAudioHandlerRef.current?.(null);
  }, [ensureSpeakerAudioContext]);

  // Clean up Speaker & Mic only when RealLinuxView truly unmounts
  useEffect(() => {
    return () => {
      stopSpeakerPlayback();
      stopMicCapture();
    };
  }, [stopMicCapture, stopSpeakerPlayback]);

  const handleToggleSpeaker = () => {
    if (speakerEnabledRef.current) {
      stopSpeakerPlayback();
      return;
    }
    speakerEnabledRef.current = true;
    setSpeakerEnabled(true);
    const ctx = ensureSpeakerAudioContext();
    if (!ctx) {
      showAudioNotice('Brauzer audio ijroni qo‘llamaydi.');
      return;
    }
    onSpeakerToggleRef.current?.(true);
  };

  const handleToggleMic = async () => {
    if (micEnabled) {
      stopMicCapture();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      showAudioNotice('Mikrofon faqat HTTPS yoki localhost muhitida ishlaydi.');
      return;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      showAudioNotice('Brauzer AudioContext ni qo‘llamaydi.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(1024, 1, 1);
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      processor.onaudioprocess = (ev) => {
        const input = ev.inputBuffer.getChannelData(0);
        const pcm = downsampleFloat32ToInt16(input, ctx.sampleRate, 16000);
        if (pcm.length > 0) {
          onMicAudioRef.current?.(int16ToBase64(pcm));
        }
      };

      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);

      micStreamRef.current = stream;
      micCtxRef.current = ctx;
      micSourceRef.current = source;
      micProcRef.current = processor;
      micGainRef.current = silentGain;
      setMicEnabled(true);
      onMicStateChangeRef.current?.(true);
    } catch {
      stopMicCapture();
      showAudioNotice('Mikrofonga ruxsat berilmadi yoki qurilma topilmadi.');
    }
  };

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
  }, []);

  const screenW = frame?.width || status.screenWidth || 1280;
  const screenH = frame?.height || status.screenHeight || 720;

  // Keep Linux screen horizontal (landscape) unless stacked vertically with J.A.R.V.I.S.,
  // and freeze rotation while the mobile virtual keyboard shrinks viewport height.
  const isPortrait = resolveKeyboardLockedPortrait(
    allowRotate,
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

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target === mobileInputRef.current) return;
    if (e.metaKey) return;
    if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) return;

    if (e.ctrlKey && e.key.length === 1) {
      e.preventDefault();
      onPressKey(`ctrl+${e.key.toLowerCase()}`);
      return;
    }

    if (e.altKey && e.key === 'F4') {
      e.preventDefault();
      onPressKey('alt+F4');
      return;
    }

    const mapped = SPECIAL_KEY_MAP[e.key];
    if (mapped) {
      e.preventDefault();
      onPressKey(mapped);
      return;
    }

    if (e.key.length === 1 && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      onTypeText(e.key, false);
    }
  };

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label="Linux Desktop Screen"
      className="relative flex-1 min-h-0 w-full flex items-center justify-center bg-[#03060C] overflow-hidden focus:outline-none"
    >
      {frame?.data ? (
        <>
          <img
            src={`data:${frame.mimeType};base64,${frame.data}`}
            alt="Debian 12 Linux X11 desktop live stream"
            draggable={false}
            decoding="sync"
            style={{
              width: `${fitW}px`,
              height: `${fitH}px`,
              maxWidth: 'none',
              maxHeight: 'none',
              touchAction: 'manipulation',
              transform: isPortrait ? 'rotate(90deg)' : undefined,
            }}
            onPointerDown={(e) => {
              lastPointerTypeRef.current = e.pointerType || '';
            }}
            onClick={(e) => {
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
                containerRef.current?.focus({ preventScroll: true });
              }
            }}
            onDoubleClick={(e) => {
              const { x, y } = mapCoords(e);
              onClickAt(x, y, 'double');
            }}
            onContextMenu={(e) => {
              e.preventDefault();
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

          {audioNotice && (
            <div
              role="status"
              aria-live="polite"
              className="absolute bottom-14 right-3 z-20 px-3 py-1.5 rounded-full bg-[#0B1220]/90 border border-amber-300/35 text-[11px] font-medium text-amber-100 shadow-[0_6px_20px_rgba(0,0,0,0.5)]"
            >
              {audioNotice}
            </div>
          )}

          <div className="absolute bottom-3 right-14 z-20 flex items-center gap-2">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void handleToggleMic()}
              aria-pressed={micEnabled}
              aria-label={micEnabled ? 'Zorin mikrofonini o‘chirish' : 'Telefon/PC mikrofonini Zorin OS ga ulash'}
              title={micEnabled ? 'Mikrofon yoqilgan (o‘chirish)' : 'Mikrofonni Zorin OS ga ulash'}
              className={`inline-flex items-center justify-center w-9 h-9 rounded-full border transition-all duration-150 cursor-pointer ${
                micEnabled
                  ? 'bg-emerald-500/35 border-emerald-300/75 text-emerald-100 shadow-[0_0_18px_rgba(16,185,129,0.45)]'
                  : 'bg-[#0F172A]/85 supports-[backdrop-filter]:bg-white/10 supports-[backdrop-filter]:backdrop-blur-xl border-white/25 text-white/85 hover:text-white hover:bg-white/20 shadow-[0_4px_14px_rgba(0,0,0,0.45)]'
              }`}
            >
              {micEnabled ? (
                <Mic className="w-4 h-4" strokeWidth={1.75} />
              ) : (
                <MicOff className="w-4 h-4" strokeWidth={1.75} />
              )}
            </button>

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleToggleSpeaker}
              aria-pressed={speakerEnabled}
              aria-label={speakerEnabled ? 'Zorin OS ovozini o‘chirish' : 'Zorin OS ovozini yoqish'}
              title={speakerEnabled ? 'Ovoz yoqilgan (o‘chirish)' : 'Zorin OS ovozini eshitish'}
              className={`inline-flex items-center justify-center w-9 h-9 rounded-full border transition-all duration-150 cursor-pointer ${
                speakerEnabled
                  ? 'bg-cyan-500/35 border-cyan-300/75 text-cyan-100 shadow-[0_0_18px_rgba(34,211,238,0.45)]'
                  : 'bg-[#0F172A]/85 supports-[backdrop-filter]:bg-white/10 supports-[backdrop-filter]:backdrop-blur-xl border-white/25 text-white/85 hover:text-white hover:bg-white/20 shadow-[0_4px_14px_rgba(0,0,0,0.45)]'
              }`}
            >
              {speakerEnabled ? (
                <Volume2 className="w-4 h-4" strokeWidth={1.75} />
              ) : (
                <VolumeX className="w-4 h-4" strokeWidth={1.75} />
              )}
            </button>
          </div>

          <RemoteScreenKeyboardBridge
            inputRef={mobileInputRef}
            keyboardFocused={keyboardFocused}
            onFocusChange={setKeyboardFocused}
            specialKeyMap={SPECIAL_KEY_MAP}
            enterKey="Return"
            backspaceKey="BackSpace"
            ctrlKeyCase="lower"
            altF4Key="alt+F4"
            onTypeText={onTypeText}
            onPressKey={onPressKey}
          />
        </>
      ) : (
        <div className="text-center space-y-2.5 p-6 max-w-md">
          <div className="text-sm font-medium text-slate-200">
            {status.error ? 'Linux X11 xatoligi' : 'Linux ekrani ishga tushmoqda...'}
          </div>
          {status.error && (
            <>
              <p className="text-xs text-slate-400 break-words">{status.error}</p>
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="px-3.5 py-1.5 rounded-full text-xs font-medium bg-white/10 hover:bg-white/15 border border-white/15 text-slate-100 transition-colors cursor-pointer"
                >
                  Qayta urinish
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
