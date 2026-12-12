import { useState } from 'react';
import { Check, Copy, Download, Monitor, Terminal, Unplug, X } from 'lucide-react';
import type { ExecutionTarget, RealAgentStatus } from '../desktop/bridge.ts';
import { copyTextCrossBrowser } from '../utils/clipboard.ts';
import {
  LIQUID_CARD,
  LIQUID_ICON_BTN,
  LIQUID_INPUT,
  LIQUID_MODAL_BACKDROP,
  LIQUID_MODAL_SHELL,
  LIQUID_PILL_BTN,
} from './liquidGlass.ts';

interface PcConnectModalProps {
  open: boolean;
  status: RealAgentStatus;
  executionTarget: ExecutionTarget;
  onSwitchTarget: (target: ExecutionTarget) => void;
  onDisconnectPc?: () => Promise<boolean>;
  onClose: () => void;
}

export function PcConnectModal({
  open,
  status,
  executionTarget,
  onSwitchTarget,
  onDisconnectPc,
  onClose,
}: PcConnectModalProps) {
  const [copiedStep, setCopiedStep] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);

  if (!open) return null;

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const exeBuildCommand = `cd $HOME; curl.exe -sL "${origin}/api/real-pc-agent-builder.bat" -o JarvisPcAgent-Setup.bat; .\\JarvisPcAgent-Setup.bat`;
  const kaliRunCommand = `curl -sL "${origin}/api/kali-agent.sh" -o ~/jarvis-kali-agent.sh && chmod +x ~/jarvis-kali-agent.sh && ~/jarvis-kali-agent.sh`;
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
      aria-label="Haqiqiy kompyuterni ulash"
      className={LIQUID_MODAL_BACKDROP}
    >
      <div className={`${LIQUID_MODAL_SHELL} max-w-2xl`}>
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/15 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-full backdrop-blur-xl bg-white/[0.1] border border-white/25 shadow-[inset_1px_1px_1px_rgba(255,255,255,0.5)] flex items-center justify-center shrink-0">
              <Monitor className="w-4 h-4 text-white/95" strokeWidth={1.75} />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">Haqiqiy PC ni ulash</h2>
              <p className="text-xs text-white/65 mt-0.5">
                Kompyuteringiz ekranini jonli uzating yoki Python agent orqali to‘liq MCP boshqaruviga ulang.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close PC modal"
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
                    ? `Ulandi: ${status.hostname || 'Real PC'} (${status.screenWidth}×${status.screenHeight})`
                    : 'Haqiqiy PC kutilmoqda (ulanmagan)'}
                </div>
                {status.connected && (
                  <div className="text-white/65 mt-0.5">
                    {status.osVersion || 'PC'} · {status.username || 'User'} · {status.fps} FPS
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
                    <span className="relative z-10">Linux ekraniga qaytish</span>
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
                    <span className="relative z-10">Haqiqiy PC ekranini ochish</span>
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
                    aria-label="Ulangan PC ni ajratish"
                    className={`${LIQUID_PILL_BTN} bg-rose-500/25 supports-[backdrop-filter]:bg-rose-500/25 !border-rose-400/60 hover:bg-rose-500/35 hover:supports-[backdrop-filter]:bg-rose-500/35 text-rose-50`}
                  >
                    <Unplug className="w-3.5 h-3.5 relative z-10" strokeWidth={1.75} />
                    <span className="relative z-10">
                      {disconnecting ? 'Ajratilmoqda...' : 'PC ni ajratish'}
                    </span>
                  </button>
                )}
              </div>
            )}
          </div>



          {/* Option 1: Native Windows .exe Background Agent */}
          <div className={`${LIQUID_CARD} p-4 space-y-3.5`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-white">
                <Monitor className="w-4 h-4 text-cyan-300" strokeWidth={1.75} />
                <span>1-usul: Fonda ishlovchi Windows .exe Agent (Tavsiya etiladi · Win+L qulfini ochish bilan)</span>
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
            <div className="rounded-2xl bg-cyan-500/10 border border-cyan-300/25 px-3.5 py-2.5 text-cyan-100/90 leading-relaxed">
              <strong>Win+L (Qulf ekrani va PIN/Parol bilan ochish):</strong> O‘rnatish vaqtida Administrator (UAC)
              ruxsatini tasdiqlasangiz, <span className="font-mono-tabular">Win+L</span> bosilganda ham aloqa uzilmaydi,
              qulf ekrani (<span className="font-mono-tabular">Winlogon</span>) jonli ko‘rinadi va PIN/parolingizni
              yozib (yoki J.A.R.V.I.S. ga "qulfni och" deb aytib) kompyuter qulfini masofadan ochishingiz mumkin.
            </div>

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

          {/* Option 2: Kali Linux / Debian .sh Agent */}
          <div className={`${LIQUID_CARD} p-4 space-y-3.5`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-white">
                <Terminal className="w-4 h-4 text-emerald-300" strokeWidth={1.75} />
                <span>2-usul: Haqiqiy Kali Linux / Debian (.sh Agent)</span>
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

          {/* Option 3: Python Agent */}
          <div className={`${LIQUID_CARD} p-4 space-y-3.5`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-white">
                <Terminal className="w-4 h-4 text-white/90" strokeWidth={1.75} />
                <span>3-usul: Python Agent (Win+L himoyasi bilan)</span>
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
            <p className="text-white/65 leading-relaxed">
              PowerShell <span className="font-mono-tabular text-white/90">irm | iex</span> Windows Defender
              AMSI tomonidan bloklanadi. Sichqoncha, klaviatura va terminalni ham boshqarish uchun rasmiy
              Python kutubxonalaridan foydalaning:
            </p>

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
      </div>
    </div>
  );
}
