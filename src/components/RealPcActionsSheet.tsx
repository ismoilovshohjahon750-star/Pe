import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Command,
  Lock,
  Minus,
  MousePointerClick,
  Move,
  Plus,
  RotateCcw,
  Unlock,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  formatShortcutWithModifiers,
  hasActiveStickyModifiers,
  type StickyModifiers,
} from '../utils/remoteControl.ts';
import { LIQUID_FLOAT_BAR } from './liquidGlass.ts';

interface RealPcActionsSheetProps {
  open: boolean;
  onClose: () => void;
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  dragLock: boolean;
  onToggleDragLock: () => void;
  onClickAction: (button: 'left' | 'right' | 'double') => void;
  onScrollAction: (direction: 'up' | 'down' | 'left' | 'right', clicks?: number) => void;
  onSendKey: (key: string) => void;
  stickyMods: StickyModifiers;
  onToggleStickyMod: (mod: keyof StickyModifiers) => void;
  onClearStickyMods: () => void;
  speakerEnabled: boolean;
  audioUnlocked: boolean;
  mutePcSpeaker: boolean;
  speakerMutedState: boolean;
  onToggleSpeaker: () => void;
  onTogglePcKarnay: () => void;
  showUnlockBar: boolean;
  onToggleUnlockBar: () => void;
  isLocked: boolean;
}

const SYSTEM_SHORTCUTS: Array<{ label: string; key: string; title: string }> = [
  { label: 'Alt+Tab', key: 'Alt+Tab', title: 'Oynalar orasida almashish' },
  { label: 'Win+D', key: 'Win+D', title: 'Ish stolini ko‘rsatish' },
  { label: 'Win+E', key: 'Win+E', title: 'Fayl boshqaruvchisi (Explorer)' },
  { label: 'Win+R', key: 'Win+R', title: 'Ishga tushirish (Run)' },
  { label: 'Task Mgr', key: 'Ctrl+Shift+Esc', title: 'Task Manager' },
  { label: 'Alt+F4', key: 'Alt+F4', title: 'Faol oynani yopish' },
];

const EDIT_SHORTCUTS: Array<{ label: string; key: string }> = [
  { label: 'Ctrl+C', key: 'Ctrl+C' },
  { label: 'Ctrl+V', key: 'Ctrl+V' },
  { label: 'Ctrl+Z', key: 'Ctrl+Z' },
  { label: 'Ctrl+A', key: 'Ctrl+A' },
  { label: 'Ctrl+S', key: 'Ctrl+S' },
  { label: 'Ctrl+W', key: 'Ctrl+W' },
  { label: 'Ctrl+T', key: 'Ctrl+T' },
  { label: 'Ctrl+F', key: 'Ctrl+F' },
];

const BASE_KEYS: Array<{ label: string; key: string }> = [
  { label: 'Esc', key: 'Escape' },
  { label: 'Tab', key: 'Tab' },
  { label: 'Enter', key: 'Enter' },
  { label: 'Space', key: 'Space' },
  { label: 'Bksp', key: 'Backspace' },
  { label: 'Del', key: 'Delete' },
  { label: 'Win', key: 'Win' },
  { label: 'F5', key: 'F5' },
];

const KEY_BTN =
  'min-h-[38px] px-2.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.15] active:scale-[0.97] border border-white/[0.14] text-[11px] font-medium text-white/92 whitespace-nowrap transition-all duration-150 cursor-pointer flex items-center justify-center gap-1 select-none';

const KEY_BTN_ACTIVE =
  'min-h-[38px] px-2.5 rounded-xl bg-cyan-400/26 border border-cyan-200/55 text-[11px] font-semibold text-cyan-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.34),0_0_14px_rgba(34,211,238,0.25)] whitespace-nowrap transition-all duration-150 cursor-pointer flex items-center justify-center gap-1 select-none';

export function RealPcActionsSheet({
  open,
  onClose,
  zoom,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  dragLock,
  onToggleDragLock,
  onClickAction,
  onScrollAction,
  onSendKey,
  stickyMods,
  onToggleStickyMod,
  onClearStickyMods,
  speakerEnabled,
  audioUnlocked,
  mutePcSpeaker,
  speakerMutedState,
  onToggleSpeaker,
  onTogglePcKarnay,
  showUnlockBar,
  onToggleUnlockBar,
  isLocked,
}: RealPcActionsSheetProps) {
  if (!open) return null;

  const modsActive = hasActiveStickyModifiers(stickyMods);

  const fireKey = (rawKey: string) => {
    const combo = formatShortcutWithModifiers(rawKey, stickyMods);
    onSendKey(combo);
    if (modsActive) onClearStickyMods();
  };

  return (
    <div
      role="region"
      aria-label="Tezkor PC boshqaruv paneli"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      className={`absolute bottom-16 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-1rem)] max-w-md max-h-[62vh] overflow-y-auto win10-scroll rounded-3xl ${LIQUID_FLOAT_BAR} p-3.5 space-y-3 text-xs`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 pb-1 border-b border-white/[0.1]">
        <div className="flex items-center gap-2 min-w-0">
          <Command className="w-3.5 h-3.5 text-cyan-200 shrink-0" strokeWidth={1.75} />
          <span className="font-semibold text-white truncate">Tezkor boshqaruv</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {/* Zoom inline controls */}
          <div className="inline-flex items-center gap-0.5 p-0.5 rounded-xl bg-black/30 border border-white/[0.12]">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onZoomOut}
              disabled={zoom <= 1.01}
              aria-label="Kichiklashtirish"
              className="w-7 h-7 rounded-lg flex items-center justify-center text-white/85 hover:bg-white/15 disabled:opacity-35 cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" strokeWidth={2} />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onZoomReset}
              aria-label="Masshtabni 100% ga qaytarish"
              title="100% ga qaytarish"
              className="px-1.5 h-7 rounded-lg text-[11px] font-mono-tabular text-cyan-100 hover:bg-white/10 cursor-pointer"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onZoomIn}
              disabled={zoom >= 3.99}
              aria-label="Kattalashtirish"
              className="w-7 h-7 rounded-lg flex items-center justify-center text-white/85 hover:bg-white/15 disabled:opacity-35 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" strokeWidth={2} />
            </button>
          </div>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onClose}
            aria-label="Panelni yopish"
            className="w-8 h-8 rounded-full flex items-center justify-center text-white/75 hover:text-white hover:bg-white/15 cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Mouse + Scroll + Drag Lock */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onClickAction('left')}
          className={KEY_BTN}
        >
          <MousePointerClick className="w-3.5 h-3.5 text-cyan-200" strokeWidth={1.75} />
          <span>Chap</span>
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onClickAction('right')}
          className={KEY_BTN}
        >
          <span>O‘ng</span>
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onClickAction('double')}
          className={KEY_BTN}
        >
          <span>2×</span>
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onToggleDragLock}
          aria-pressed={dragLock}
          title="Bir barmoq bilan oynalarni sudrash / belgilash"
          className={dragLock ? KEY_BTN_ACTIVE : KEY_BTN}
        >
          <Move className="w-3.5 h-3.5" strokeWidth={1.75} />
          <span>Surish</span>
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onScrollAction('up', 4)}
          aria-label="Yuqoriga aylantirish"
          className={KEY_BTN}
        >
          <ChevronUp className="w-4 h-4" strokeWidth={1.75} />
          <span className="sm:hidden">Tepa</span>
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onScrollAction('down', 4)}
          aria-label="Pastga aylantirish"
          className={KEY_BTN}
        >
          <ChevronDown className="w-4 h-4" strokeWidth={1.75} />
          <span className="sm:hidden">Past</span>
        </button>
      </div>

      {/* Audio & Lock controls */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onToggleSpeaker}
          className={
            speakerEnabled
              ? audioUnlocked
                ? 'min-h-[38px] px-2.5 rounded-xl bg-emerald-500/22 border border-emerald-300/45 text-[11px] font-medium text-emerald-50 flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap'
                : 'min-h-[38px] px-2.5 rounded-xl bg-amber-500/24 border border-amber-300/50 text-[11px] font-medium text-amber-50 flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap'
              : KEY_BTN
          }
        >
          {speakerEnabled ? (
            <Volume2 className="w-3.5 h-3.5" strokeWidth={1.75} />
          ) : (
            <VolumeX className="w-3.5 h-3.5" strokeWidth={1.75} />
          )}
          <span>{!speakerEnabled ? 'Ovozsiz' : audioUnlocked ? 'Ovoz: Ha' : 'Ovozni yoq'}</span>
        </button>

        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onTogglePcKarnay}
          disabled={!speakerEnabled}
          className={`${
            speakerEnabled && mutePcSpeaker && speakerMutedState ? KEY_BTN_ACTIVE : KEY_BTN
          } disabled:opacity-40`}
        >
          <span>{mutePcSpeaker && speakerMutedState ? 'Karnay: O‘ch' : 'Karnay: Yoq'}</span>
        </button>

        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            onToggleUnlockBar();
            onClose();
          }}
          className={showUnlockBar ? KEY_BTN_ACTIVE : KEY_BTN}
        >
          <Unlock className="w-3.5 h-3.5" strokeWidth={1.75} />
          <span>PIN Panel</span>
        </button>

        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onSendKey('Win+L')}
          className={isLocked ? KEY_BTN_ACTIVE : KEY_BTN}
        >
          <Lock className="w-3.5 h-3.5" strokeWidth={1.75} />
          <span>Win+L</span>
        </button>
      </div>

      {/* Sticky Modifiers */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[10px] text-white/55 px-0.5">
          <span>Modifikator tugmalar (keyingi tugma bilan qo‘shiladi)</span>
          {modsActive && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onClearStickyMods}
              className="inline-flex items-center gap-1 text-cyan-200 hover:text-white cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" strokeWidth={1.75} />
              <span>Tozalash</span>
            </button>
          )}
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          {(['ctrl', 'alt', 'shift', 'win'] as const).map((mod) => (
            <button
              key={mod}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onToggleStickyMod(mod)}
              aria-pressed={stickyMods[mod]}
              className={`capitalize ${stickyMods[mod] ? KEY_BTN_ACTIVE : KEY_BTN}`}
            >
              {mod}
            </button>
          ))}
        </div>
      </div>

      {/* Common Base Keys */}
      <div className="grid grid-cols-4 gap-1.5">
        {BASE_KEYS.map((item) => (
          <button
            key={item.key}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => fireKey(item.key)}
            className={KEY_BTN}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* System Shortcuts */}
      <div className="grid grid-cols-3 gap-1.5">
        {SYSTEM_SHORTCUTS.map((item) => (
          <button
            key={item.key}
            type="button"
            title={item.title}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onSendKey(item.key)}
            className={KEY_BTN}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Edit Shortcuts + Arrow D-Pad */}
      <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2.5 items-center pt-0.5">
        <div className="grid grid-cols-4 gap-1.5">
          {EDIT_SHORTCUTS.map((item) => (
            <button
              key={item.key}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSendKey(item.key)}
              className={`${KEY_BTN} px-1.5 font-mono-tabular text-[10px]`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* Arrow Keys D-Pad */}
        <div className="grid grid-cols-3 gap-1 w-32 mx-auto sm:mx-0">
          <div />
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => fireKey('ArrowUp')}
            aria-label="Yuqoriga o‘q"
            className="h-9 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] border border-white/[0.14] flex items-center justify-center text-white cursor-pointer"
          >
            <ArrowUp className="w-4 h-4" strokeWidth={1.75} />
          </button>
          <div />
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => fireKey('ArrowLeft')}
            aria-label="Chapga o‘q"
            className="h-9 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] border border-white/[0.14] flex items-center justify-center text-white cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => fireKey('ArrowDown')}
            aria-label="Pastga o‘q"
            className="h-9 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] border border-white/[0.14] flex items-center justify-center text-white cursor-pointer"
          >
            <ArrowDown className="w-4 h-4" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => fireKey('ArrowRight')}
            aria-label="O‘ngga o‘q"
            className="h-9 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] border border-white/[0.14] flex items-center justify-center text-white cursor-pointer"
          >
            <ArrowRight className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>
      </div>
    </div>
  );
}
