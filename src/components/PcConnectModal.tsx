import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Globe,
  Instagram,
  Loader2,
  Monitor,
  Smartphone,
  Terminal,
  Unplug,
  X,
} from 'lucide-react';
import type { ExecutionTarget, RealAgentStatus } from '../desktop/bridge.ts';
import { copyTextCrossBrowser } from '../utils/clipboard.ts';
import { authFetch } from '../utils/siteAuthClient.ts';
import {
  LIQUID_CARD,
  LIQUID_ICON_BTN,
  LIQUID_INPUT,
  LIQUID_MODAL_BACKDROP,
  LIQUID_MODAL_SHELL,
  LIQUID_PILL_BTN,
  LIQUID_SEGMENTED_TAB_IDLE,
  LIQUID_SEGMENTED_TRACK,
} from './liquidGlass.ts';

interface PcConnectModalProps {
  open: boolean;
  status: RealAgentStatus;
  executionTarget: ExecutionTarget;
  onSwitchTarget: (target: ExecutionTarget) => void;
  onDisconnectPc?: () => Promise<boolean>;
  onClose: () => void;
}

type DeviceTab = 'phone' | 'windows' | 'kali';

export function PcConnectModal({
  open,
  status,
  executionTarget,
  onSwitchTarget,
  onDisconnectPc,
  onClose,
}: PcConnectModalProps) {
  const isPhoneConnected =
    status.deviceType === 'phone' || /android/i.test(status.osVersion || '');
  const [activeTab, setActiveTab] = useState<DeviceTab>('phone');
  const [copiedStep, setCopiedStep] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [tunnelUrl, setTunnelUrl] = useState<string | null>(null);
  const [startingTunnel, setStartingTunnel] = useState(false);
  const [tunnelError, setTunnelError] = useState<string | null>(null);
  const [adbTargetInput, setAdbTargetInput] = useState('');
  const [noAdbChecked, setNoAdbChecked] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    authFetch('/api/vps/tunnel', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { running?: boolean; tunnelUrl?: string | null } | null) => {
        if (!active || !data) return;
        if (data.running && data.tunnelUrl && data.tunnelUrl.includes('trycloudflare.com')) {
          setTunnelUrl(data.tunnelUrl.replace(/\/+$/, ''));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open]);

  if (!open) return null;

  const browserOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const isIapPreviewHost =
    typeof window !== 'undefined' && /\.run\.app$/i.test(window.location.hostname);
  const hasPublicTunnel = Boolean(tunnelUrl && tunnelUrl.includes('trycloudflare.com'));
  const origin = isIapPreviewHost && hasPublicTunnel ? tunnelUrl! : browserOrigin;

  const startQuickTunnel = async () => {
    if (startingTunnel) return;
    setStartingTunnel(true);
    setTunnelError(null);
    try {
      const res = await authFetch('/api/vps/tunnel/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ port: 3000 }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        tunnelUrl?: string | null;
        error?: string | null;
      };
      if (data.tunnelUrl && data.tunnelUrl.includes('trycloudflare.com')) {
        setTunnelUrl(data.tunnelUrl.replace(/\/+$/, ''));
      } else {
        setTunnelError(data.error || 'trycloudflare.com tunnelini ochib bo‘lmadi.');
      }
    } catch {
      setTunnelError('Tunnel ochishda tarmoq xatoligi.');
    } finally {
      setStartingTunnel(false);
    }
  };

  const cleanAdbTarget = adbTargetInput.trim().replace(/[^0-9a-zA-Z.:_-]/g, '');
  const phoneRunArgs = noAdbChecked
    ? '~/jarvis-phone-agent.sh --no-adb'
    : cleanAdbTarget
      ? `ADB_TARGET=${cleanAdbTarget} ~/jarvis-phone-agent.sh`
      : '~/jarvis-phone-agent.sh';
  const phoneTermuxCommand = `(curl -fsSL "${origin}/api/phone-agent.sh" -o ~/jarvis-phone-agent.sh 2>/dev/null || python3 -c "import os,urllib.request; urllib.request.urlretrieve('${origin}/api/phone-agent.sh',os.path.expanduser('~/jarvis-phone-agent.sh'))" || python -c "import os,urllib.request; urllib.request.urlretrieve('${origin}/api/phone-agent.sh',os.path.expanduser('~/jarvis-phone-agent.sh'))") && (head -n 1 ~/jarvis-phone-agent.sh | grep -q '^#!' || { echo "XATO: Public URL emas (HTML qaytdi). Cloudflare Tunnel (trycloudflare.com) ni yoqing!"; false; }) && chmod +x ~/jarvis-phone-agent.sh && ${phoneRunArgs}`;
  const phoneWirelessCommand = cleanAdbTarget
    ? `ADB_TARGET=${cleanAdbTarget} ~/jarvis-phone-agent.sh`
    : `ADB_TARGET=192.168.1.10:37193 ~/jarvis-phone-agent.sh`;
  const exeBuildCommand = `cd $HOME; curl.exe -sL "${origin}/api/real-pc-agent-builder.bat" -o JarvisPcAgent-Setup.bat; .\\JarvisPcAgent-Setup.bat`;
  const kaliRunCommand = `curl -fsSL "${origin}/api/kali-agent.sh" -o ~/jarvis-kali-agent.sh && (head -n 1 ~/jarvis-kali-agent.sh | grep -q '^#!' || { echo "XATO: Cloudflare Tunnel (trycloudflare.com) ni yoqing!"; false; }) && chmod +x ~/jarvis-kali-agent.sh && ~/jarvis-kali-agent.sh`;
  const kaliServiceCommand = `~/jarvis-kali-agent.sh --service`;
  const pipCommand = 'pip install mss pillow pyautogui websockets';
  const pyRunCommand = `cd $HOME; python -c "import urllib.request,runpy; urllib.request.urlretrieve('${origin}/api/real-pc-agent.py','real-pc-agent.py'); runpy.run_path('real-pc-agent.py',run_name='__main__')"`;

  const copyText = (key: string, text: string) => {
    void copyTextCrossBrowser(text).then((ok) => {
      if (ok) {
        setCopiedStep(key);
        setTimeout(() => setCopiedStep(null), 1800);
      }
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Telefon va kompyuterni ulash"
      className={LIQUID_MODAL_BACKDROP}
    >
      <div className={`${LIQUID_MODAL_SHELL} max-w-2xl`}>
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/15 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-full backdrop-blur-xl bg-white/[0.1] border border-white/25 shadow-[inset_1px_1px_1px_rgba(255,255,255,0.5)] flex items-center justify-center shrink-0">
              {isPhoneConnected || activeTab === 'phone' ? (
                <Smartphone className="w-4 h-4 text-pink-200" strokeWidth={1.75} />
              ) : (
                <Monitor className="w-4 h-4 text-white/95" strokeWidth={1.75} />
              )}
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">
                Telefon va Kompyuterni Ulash
              </h2>
              <p className="text-xs text-white/65 mt-0.5">
                Android telefon (Instagram Reels avto-o‘tkazish), Windows PC yoki Kali Linux ni ulang.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className={LIQUID_ICON_BTN}
          >
            <X className="w-4 h-4 relative z-10" strokeWidth={1.75} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto win10-scroll p-5 space-y-4 text-xs">
          {/* Live Status */}
          <div className={`${LIQUID_CARD} p-4 flex flex-wrap items-center justify-between gap-3`}>
            <div className="flex items-center gap-2.5">
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  status.connected ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]' : 'bg-amber-400'
                }`}
                aria-hidden="true"
              />
              <div>
                <div className="font-medium text-white">
                  {status.connected
                    ? `Ulandi (${isPhoneConnected ? 'Telefon' : 'PC'}): ${status.hostname || 'Qurilma'} (${status.screenWidth}×${status.screenHeight})`
                    : 'Qurilma ulanishi kutilmoqda'}
                </div>
                {status.connected && (
                  <div className="text-white/65 mt-0.5">
                    {status.osVersion || 'Device'} · {status.username || 'User'} · {status.fps} FPS
                    {isPhoneConnected && status.instagramAutoSkip
                      ? ` · Instagram Avto: ${status.instagramAutoSkip.enabled ? 'YOQIQ' : "O'CHIQ"} (${status.instagramAutoSkip.skippedCount})`
                      : ''}
                  </div>
                )}
              </div>
            </div>

            {(status.connected || status.reconnecting) && (
              <div className="flex flex-wrap items-center gap-2">
                {executionTarget === 'real-win10' ? (
                  <button
                    type="button"
                    onClick={() => {
                      onSwitchTarget('linux');
                      onClose();
                    }}
                    className={LIQUID_PILL_BTN}
                  >
                    <span className="relative z-10">Ekranni yashirish</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      onSwitchTarget('real-win10');
                      onClose();
                    }}
                    className={LIQUID_PILL_BTN}
                  >
                    <span className="relative z-10">
                      {isPhoneConnected ? 'Telefon ekranini ochish' : 'Haqiqiy PC ekranini ochish'}
                    </span>
                  </button>
                )}

                {onDisconnectPc && (
                  <button
                    type="button"
                    disabled={disconnecting}
                    onClick={() => {
                      if (disconnecting) return;
                      setDisconnecting(true);
                      void onDisconnectPc().finally(() => setDisconnecting(false));
                    }}
                    aria-label="Ulangan qurilmani ajratish"
                    className={`${LIQUID_PILL_BTN} bg-rose-500/25 supports-[backdrop-filter]:bg-rose-500/25 !border-rose-400/60 hover:bg-rose-500/35 hover:supports-[backdrop-filter]:bg-rose-500/35 text-rose-50`}
                  >
                    <Unplug className="w-3.5 h-3.5 relative z-10" strokeWidth={1.75} />
                    <span className="relative z-10">
                      {disconnecting ? 'Ajratilmoqda...' : 'Ajratish'}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>

          {isIapPreviewHost && (
            <div
              className={`rounded-2xl border p-3.5 flex flex-wrap items-center justify-between gap-3 ${
                hasPublicTunnel
                  ? 'bg-emerald-500/10 border-emerald-400/35 text-emerald-100'
                  : 'bg-amber-500/15 border-amber-400/40 text-amber-100'
              }`}
            >
              <div className="space-y-0.5 max-w-md">
                <div className="font-semibold flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
                  <span>
                    {hasPublicTunnel
                      ? `Ochiq Tunnel faol: ${tunnelUrl}`
                      : 'Telefon / tashqi PC uchun ochiq tunnel (trycloudflare.com) kerak'}
                  </span>
                </div>
                <div className="text-[11px] opacity-85 leading-relaxed">
                  {hasPublicTunnel
                    ? 'Pastdagi buyruqlar avtomatik ravishda ochiq Cloudflare Tunnel manziliga yo‘naltirildi.'
                    : 'AI Studio preview (*.run.app) Google login talab qiladi va skript o‘rniga <!doctype html> qaytaradi. Avval Quick Tunnel ni yoqing:'}
                </div>
                {tunnelError && <div className="text-[11px] text-rose-200">{tunnelError}</div>}
              </div>

              {!hasPublicTunnel && (
                <button
                  type="button"
                  disabled={startingTunnel}
                  onClick={() => void startQuickTunnel()}
                  className={`${LIQUID_PILL_BTN} bg-amber-500/25 border-amber-300/60 text-white`}
                >
                  {startingTunnel ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin relative z-10" strokeWidth={1.75} />
                  ) : (
                    <Globe className="w-3.5 h-3.5 relative z-10" strokeWidth={1.75} />
                  )}
                  <span className="relative z-10">
                    {startingTunnel ? 'Ochilmoqda...' : 'Quick Tunnel Ochish'}
                  </span>
                </button>
              )}
            </div>
          )}

          {/* Tabs */}
          <div className={`grid grid-cols-3 gap-1.5 ${LIQUID_SEGMENTED_TRACK}`}>
            <button
              type="button"
              onClick={() => setActiveTab('phone')}
              className={`flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-semibold transition-all duration-150 cursor-pointer ${
                activeTab === 'phone'
                  ? 'bg-pink-400/22 border border-pink-200/38 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.34),0_6px_18px_rgba(236,72,153,0.2)]'
                  : LIQUID_SEGMENTED_TAB_IDLE
              }`}
            >
              <Smartphone className="w-4 h-4 text-pink-300" strokeWidth={1.75} />
              <span>Telefon (Android)</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('windows')}
              className={`flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-semibold transition-all duration-150 cursor-pointer ${
                activeTab === 'windows'
                  ? 'bg-cyan-400/22 border border-cyan-200/38 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.34),0_6px_18px_rgba(34,211,238,0.2)]'
                  : LIQUID_SEGMENTED_TAB_IDLE
              }`}
            >
              <Monitor className="w-4 h-4 text-cyan-300" strokeWidth={1.75} />
              <span>Windows PC</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('kali')}
              className={`flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-semibold transition-all duration-150 cursor-pointer ${
                activeTab === 'kali'
                  ? 'bg-emerald-400/22 border border-emerald-200/38 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.34),0_6px_18px_rgba(52,211,153,0.2)]'
                  : LIQUID_SEGMENTED_TAB_IDLE
              }`}
            >
              <Terminal className="w-4 h-4 text-emerald-300" strokeWidth={1.75} />
              <span>Kali Linux</span>
            </button>
          </div>

          {activeTab === 'phone' && (
            <div className="space-y-4">
              <div className={`${LIQUID_CARD} p-4 space-y-3.5`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-white">
                    <Instagram className="w-4 h-4 text-pink-300" strokeWidth={1.75} />
                    <span>Android Telefon + Instagram Reels Avto-o‘tkazish</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href="/api/phone-agent.sh"
                      download="jarvis-phone-agent.sh"
                      className={LIQUID_PILL_BTN}
                    >
                      <Download className="w-3.5 h-3.5 relative z-10" strokeWidth={1.75} />
                      <span className="relative z-10">jarvis-phone-agent.sh</span>
                    </a>
                    <a
                      href="/api/real-phone-agent.py"
                      download="real-phone-agent.py"
                      className={LIQUID_PILL_BTN}
                    >
                      <Download className="w-3.5 h-3.5 relative z-10" strokeWidth={1.75} />
                      <span className="relative z-10">real-phone-agent.py</span>
                    </a>
                  </div>
                </div>

                <div className="rounded-2xl bg-pink-500/10 border border-pink-400/25 px-3.5 py-2.5 text-pink-100/90 leading-relaxed">
                  <strong>Instagram video tugashi bilan avtomatik keyingi videoga o‘tish:</strong> Agent telefon
                  ekranini jonli uzatadi va Instagram ochilganda{' '}
                  <span className="font-mono-tabular">MediaSession</span> (playback tugashi / loop reset) hamda
                  ekran pastidagi progress chizig‘ini kuzatadi. Agar telefonda <strong>ADB ishlamasa</strong>, agent{' '}
                  <strong>avtomatik ravishda ADB-siz rejimga</strong> o‘tadi (Shizuku/Root bo‘lsa to‘liq ekran+swipe,
                  aks holda Termux mahalliy rejimda ishlaydi).
                </div>

                <div className="space-y-2 text-white/75 leading-relaxed">
                  <div className="font-semibold text-white">
                    A) Kompyutersiz — Termux orqali to‘g‘ridan-to‘g‘ri telefonda:
                  </div>
                  <ol className="list-decimal list-inside space-y-1 text-white/70">
                    <li>
                      Telefonga <strong>Termux</strong> (F-Droid yoki GitHub) o‘rnating.
                    </li>
                    <li>
                      <em>(Ixtiyoriy)</em> To‘liq ekran va avto-swipe uchun{' '}
                      <em>Sozlamalar → Dasturchi parametrlari → Simsiz nosozliklarni tuzatish (Wireless Debugging)</em>{' '}
                      yoqing (ADB ishlamasa ham avtomatik ADB-siz rejimga o‘tadi).
                    </li>
                    <li>Quyidagi bir buyruqni Termux ga tashlang:</li>
                  </ol>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2 items-center">
                  <input
                    type="text"
                    value={adbTargetInput}
                    disabled={noAdbChecked}
                    onChange={(e) => setAdbTargetInput(e.target.value)}
                    placeholder="ADB IP:PORT (100.x.x.x:5555 Tailscale, 127.0.0.1:5555, 192.168.1.10:37193)"
                    aria-label="Wireless yoki Tailscale ADB IP va Port"
                    className={`${LIQUID_INPUT} disabled:opacity-45`}
                  />
                  <button
                    type="button"
                    onClick={() => setNoAdbChecked((v) => !v)}
                    className={`${LIQUID_PILL_BTN} px-3.5 py-2 ${
                      noAdbChecked
                        ? 'bg-emerald-500/25 !border-emerald-400/60 text-emerald-100'
                        : 'text-white/80'
                    }`}
                  >
                    <span className="relative z-10">
                      {noAdbChecked ? 'ADB-siz rejim: YOQIQ' : 'ADB-siz (--no-adb)'}
                    </span>
                  </button>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11px] text-white/70">
                    <span>Termux / Kali / Linux terminalda o‘rnatish va ishga tushirish:</span>
                    <button
                      type="button"
                      onClick={() => copyText('phone', phoneTermuxCommand)}
                      className={`${LIQUID_PILL_BTN} px-3 py-1`}
                    >
                      {copiedStep === 'phone' ? (
                        <Check className="w-3 h-3 text-emerald-300 relative z-10" strokeWidth={2} />
                      ) : (
                        <Copy className="w-3 h-3 relative z-10" strokeWidth={1.75} />
                      )}
                      <span className="relative z-10">{copiedStep === 'phone' ? 'Nusxalandi' : 'Nusxalash'}</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    readOnly
                    value={phoneTermuxCommand}
                    onClick={(e) => e.currentTarget.select()}
                    aria-label="Telefon agentini o'rnatish buyrug'i"
                    className={LIQUID_INPUT}
                  />
                </div>

                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between text-[11px] text-white/70">
                    <span>B) To‘g‘ridan-to‘g‘ri ADB-siz rejim (yoki Wireless ADB port bilan):</span>
                    <button
                      type="button"
                      onClick={() => copyText('phone-wifi', `~/jarvis-phone-agent.sh --no-adb`)}
                      className={`${LIQUID_PILL_BTN} px-3 py-1`}
                    >
                      {copiedStep === 'phone-wifi' ? (
                        <Check className="w-3 h-3 text-emerald-300 relative z-10" strokeWidth={2} />
                      ) : (
                        <Copy className="w-3 h-3 relative z-10" strokeWidth={1.75} />
                      )}
                      <span className="relative z-10">{copiedStep === 'phone-wifi' ? 'Nusxalandi' : 'Nusxalash'}</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    readOnly
                    value={`~/jarvis-phone-agent.sh --no-adb   # yoki ${phoneWirelessCommand}`}
                    onClick={(e) => e.currentTarget.select()}
                    aria-label="ADB-siz rejim yoki Wireless ADB ulanish buyrug'i"
                    className={LIQUID_INPUT}
                  />
                </div>
              </div>
            </div>
          )}

          {activeTab === 'windows' && (
            <div className="space-y-4">
              {/* Native Windows .exe Background Agent */}
              <div className={`${LIQUID_CARD} p-4 space-y-3.5`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-white">
                    <Monitor className="w-4 h-4 text-cyan-300" strokeWidth={1.75} />
                    <span>1-usul: Fonda ishlovchi Windows .exe Agent (Win+L bilan)</span>
                  </div>
                  <a
                    href="/api/real-pc-agent-builder.bat"
                    download="JarvisPcAgent-Setup.bat"
                    className={LIQUID_PILL_BTN}
                  >
                    <Download className="w-3.5 h-3.5 relative z-10" strokeWidth={1.75} />
                    <span className="relative z-10">JarvisPcAgent-Setup.bat</span>
                  </a>
                </div>
                <p className="text-white/70 leading-relaxed">
                  Windows ichidagi tayyor <span className="font-mono-tabular text-white/95">.NET csc.exe</span> orqali{' '}
                  <span className="font-mono-tabular text-cyan-200">%ProgramData%\JarvisAgent\JarvisPcAgent.exe</span>{' '}
                  faylini tuzib, <span className="font-mono-tabular text-white/95">JarvisPcAgentService</span> (LocalSystem)
                  sifatida fonda ishga tushiradi va aloqa uzilsa avtomatik qayta ulanadi.
                </p>

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11px] text-white/70">
                    <span>PowerShell orqali .exe yaratish va fonda yoqish:</span>
                    <button
                      type="button"
                      onClick={() => copyText('exe', exeBuildCommand)}
                      className={`${LIQUID_PILL_BTN} px-3 py-1`}
                    >
                      {copiedStep === 'exe' ? (
                        <Check className="w-3 h-3 text-emerald-300 relative z-10" strokeWidth={2} />
                      ) : (
                        <Copy className="w-3 h-3 relative z-10" strokeWidth={1.75} />
                      )}
                      <span className="relative z-10">{copiedStep === 'exe' ? 'Nusxalandi' : 'Nusxalash'}</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    readOnly
                    value={exeBuildCommand}
                    onClick={(e) => e.currentTarget.select()}
                    aria-label="Windows exe agent yaratish buyrug'i"
                    className={LIQUID_INPUT}
                  />
                </div>
              </div>

              {/* Python Agent */}
              <div className={`${LIQUID_CARD} p-4 space-y-3.5`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-white">
                    <Terminal className="w-4 h-4 text-white/90" strokeWidth={1.75} />
                    <span>2-usul: Python Agent (Windows / macOS)</span>
                  </div>
                  <a
                    href="/api/real-pc-agent.py"
                    download="real-pc-agent.py"
                    className={LIQUID_PILL_BTN}
                  >
                    <Download className="w-3.5 h-3.5 relative z-10" strokeWidth={1.75} />
                    <span className="relative z-10">real-pc-agent.py</span>
                  </a>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11px] text-white/70">
                    <span>1-qadam: Kutubxonalarni o‘rnatish</span>
                    <button
                      type="button"
                      onClick={() => copyText('pip', pipCommand)}
                      className={`${LIQUID_PILL_BTN} px-3 py-1`}
                    >
                      {copiedStep === 'pip' ? (
                        <Check className="w-3 h-3 text-emerald-300 relative z-10" strokeWidth={2} />
                      ) : (
                        <Copy className="w-3 h-3 relative z-10" strokeWidth={1.75} />
                      )}
                      <span className="relative z-10">{copiedStep === 'pip' ? 'Nusxalandi' : 'Nusxalash'}</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    readOnly
                    value={pipCommand}
                    onClick={(e) => e.currentTarget.select()}
                    aria-label="Python kutubxonalarini o'rnatish buyrug'i"
                    className={LIQUID_INPUT}
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11px] text-white/70">
                    <span>2-qadam: Agentni ishga tushirish</span>
                    <button
                      type="button"
                      onClick={() => copyText('run', pyRunCommand)}
                      className={`${LIQUID_PILL_BTN} px-3 py-1`}
                    >
                      {copiedStep === 'run' ? (
                        <Check className="w-3 h-3 text-emerald-300 relative z-10" strokeWidth={2} />
                      ) : (
                        <Copy className="w-3 h-3 relative z-10" strokeWidth={1.75} />
                      )}
                      <span className="relative z-10">{copiedStep === 'run' ? 'Nusxalandi' : 'Nusxalash'}</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    readOnly
                    value={pyRunCommand}
                    onClick={(e) => e.currentTarget.select()}
                    aria-label="Python agentni ishga tushirish buyrug'i"
                    className={LIQUID_INPUT}
                  />
                </div>
              </div>
            </div>
          )}

          {activeTab === 'kali' && (
            <div className={`${LIQUID_CARD} p-4 space-y-3.5`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-white">
                  <Terminal className="w-4 h-4 text-emerald-300" strokeWidth={1.75} />
                  <span>Haqiqiy Kali Linux / Debian (.sh Agent)</span>
                </div>
                <a
                  href="/api/kali-agent.sh"
                  download="jarvis-kali-agent.sh"
                  className={LIQUID_PILL_BTN}
                >
                  <Download className="w-3.5 h-3.5 relative z-10" strokeWidth={1.75} />
                  <span className="relative z-10">jarvis-kali-agent.sh</span>
                </a>
              </div>
              <p className="text-white/70 leading-relaxed">
                Kali Linux PEP 668 xatolarisiz <span className="font-mono-tabular text-emerald-200">~/.jarvis-agent/venv</span>{' '}
                ichiga <span className="font-mono-tabular text-white/90">scrot, xdotool, xclip, wmctrl</span> va Python
                kutubxonalarini avtomatik o‘rnatib, Kali ish stolingizni jonli MCP boshqaruviga ulaydi.
              </p>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] text-white/70">
                  <span>Kali Terminalda bir buyruqda o‘rnatish va ulash:</span>
                  <button
                    type="button"
                    onClick={() => copyText('kali', kaliRunCommand)}
                    className={`${LIQUID_PILL_BTN} px-3 py-1`}
                  >
                    {copiedStep === 'kali' ? (
                      <Check className="w-3 h-3 text-emerald-300 relative z-10" strokeWidth={2} />
                    ) : (
                      <Copy className="w-3 h-3 relative z-10" strokeWidth={1.75} />
                    )}
                    <span className="relative z-10">{copiedStep === 'kali' ? 'Nusxalandi' : 'Nusxalash'}</span>
                  </button>
                </div>
                <input
                  type="text"
                  readOnly
                  value={kaliRunCommand}
                  onClick={(e) => e.currentTarget.select()}
                  aria-label="Kali Linux sh agent o'rnatish buyrug'i"
                  className={LIQUID_INPUT}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-white/60">
                <span>
                  Fonda doimiy servis sifatida yoqish:{' '}
                  <code className="text-emerald-200 font-mono-tabular">{kaliServiceCommand}</code>
                </span>
                <button
                  type="button"
                  onClick={() => copyText('kali-svc', kaliServiceCommand)}
                  className={`${LIQUID_PILL_BTN} px-3 py-1`}
                >
                  {copiedStep === 'kali-svc' ? (
                    <Check className="w-3 h-3 text-emerald-300 relative z-10" strokeWidth={2} />
                  ) : (
                    <Copy className="w-3 h-3 relative z-10" strokeWidth={1.75} />
                  )}
                  <span className="relative z-10">{copiedStep === 'kali-svc' ? 'Nusxalandi' : 'Servis'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
