import { useState } from 'react';
import { AlertTriangle, Eye, EyeOff, Lock, LogIn, Mail, ShieldCheck } from 'lucide-react';
import type {
  AuthenticatedOperator,
  UserPersonalizationSettings,
  WorkspaceNoteItem,
} from '../desktop/authTypes.ts';
import { signInWithAllowedGooglePopup } from '../firebase.ts';
import { setSiteAuthToken } from '../utils/siteAuthClient.ts';
import {
  LIQUID_CARD,
  LIQUID_INPUT,
  LIQUID_MODAL_SHELL,
  LIQUID_PILL_BTN_PRIMARY,
} from './liquidGlass.ts';

export interface AuthSuccessPayload {
  token: string;
  user: AuthenticatedOperator;
  profile?: {
    settings?: UserPersonalizationSettings;
    notes?: WorkspaceNoteItem[];
  };
}

interface SiteAuthGateProps {
  onAuthenticated: (payload: AuthSuccessPayload) => void;
}

export function SiteAuthGate({ onAuthenticated }: SiteAuthGateProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || googleBusy) return;
    setError(null);
    setSubmitting(true);

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<AuthSuccessPayload> & {
        error?: string;
      };
      if (!res.ok || !data.token || !data.user) {
        setError(data.error || 'Kirish rad etildi.');
        return;
      }
      setSiteAuthToken(data.token);
      onAuthenticated({
        token: data.token,
        user: data.user,
        profile: data.profile,
      });
    } catch {
      setError('Server bilan bog‘lanib bo‘lmadi. Qayta urinib ko‘ring.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (submitting || googleBusy) return;
    setError(null);
    setGoogleBusy(true);
    try {
      const { idToken } = await signInWithAllowedGooglePopup();
      const res = await fetch('/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<AuthSuccessPayload> & {
        error?: string;
      };
      if (!res.ok || !data.token || !data.user) {
        setError(data.error || 'Ruxsat yo‘q: Google hisobi tasdiqlanmadi.');
        return;
      }
      setSiteAuthToken(data.token);
      onAuthenticated({
        token: data.token,
        user: data.user,
        profile: data.profile,
      });
    } catch (err) {
      const msg = (err as Error)?.message || 'Google orqali kirishda xatolik yuz berdi.';
      if (msg.includes('popup-closed-by-user')) {
        setError('Google oynasi yopildi. Qaytadan urining.');
      } else {
        setError(msg);
      }
    } finally {
      setGoogleBusy(false);
    }
  };

  return (
    <div className="min-h-screen min-h-[100dvh] w-full glass-canvas glass-canvas-cyan text-slate-100 flex items-center justify-center p-4 relative overflow-hidden">
      <div className="glass-grid-overlay fixed inset-0" aria-hidden="true" />
      <div
        className="pointer-events-none absolute -top-28 left-[18%] w-[460px] h-[460px] rounded-full bg-cyan-400/[0.13] blur-[110px]"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute -bottom-32 right-[16%] w-[440px] h-[440px] rounded-full bg-indigo-500/[0.14] blur-[120px]"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[560px] h-[340px] rounded-full bg-sky-400/[0.07] blur-[100px]"
        aria-hidden="true"
      />

      <div className={`${LIQUID_MODAL_SHELL} max-w-md w-full p-6 sm:p-7 space-y-5 relative z-10`}>
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-cyan-300/25 to-sky-500/15 backdrop-blur-xl border border-cyan-200/35 shadow-[inset_0_1px_0_rgba(255,255,255,0.38),0_8px_22px_rgba(6,182,212,0.18)] flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5 text-cyan-100" strokeWidth={1.75} />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-white tracking-tight">
              Tizimga kirish
            </h1>
            <p className="text-xs text-white/65 mt-0.5">
              Faqat ruxsat berilgan operator hisoblari kira oladi.
            </p>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="p-3 rounded-2xl bg-rose-500/18 backdrop-blur-md border border-rose-300/35 text-rose-100 text-xs flex items-start gap-2.5 leading-relaxed shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]"
          >
            <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" strokeWidth={1.75} />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handlePasswordSubmit} className="space-y-3.5">
          <div className="space-y-1.5">
            <label htmlFor="auth-email" className="block text-xs font-medium text-white/80">
              Email (Login)
            </label>
            <div className="relative">
              <Mail
                className="w-4 h-4 text-white/45 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                strokeWidth={1.75}
              />
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="email@gmail.com"
                className={`${LIQUID_INPUT} w-full pl-10 pr-3.5 text-xs`}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="auth-password" className="block text-xs font-medium text-white/80">
              Parol
            </label>
            <div className="relative">
              <Lock
                className="w-4 h-4 text-white/45 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                strokeWidth={1.75}
              />
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Parolingizni kiriting"
                className={`${LIQUID_INPUT} w-full pl-10 pr-10 text-xs`}
              />
              <button
                type="button"
                onClick={() => setShowPassword((p) => !p)}
                aria-label={showPassword ? 'Parolni yashirish' : 'Parolni ko‘rsatish'}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-white/55 hover:text-white cursor-pointer"
              >
                {showPassword ? (
                  <EyeOff className="w-4 h-4" strokeWidth={1.75} />
                ) : (
                  <Eye className="w-4 h-4" strokeWidth={1.75} />
                )}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting || googleBusy}
            className={`${LIQUID_PILL_BTN_PRIMARY} w-full py-2.5`}
          >
            <LogIn className="w-4 h-4 relative z-10" strokeWidth={1.75} />
            <span className="relative z-10">{submitting ? 'Tekshirilmoqda...' : 'Kirish'}</span>
          </button>
        </form>

        <div className="flex items-center gap-3 text-[11px] text-white/48">
          <div className="h-px flex-1 bg-white/[0.12]" />
          <span>yoki Firebase orqali</span>
          <div className="h-px flex-1 bg-white/[0.12]" />
        </div>

        <button
          type="button"
          onClick={() => void handleGoogleSignIn()}
          disabled={submitting || googleBusy}
          className={`${LIQUID_CARD} w-full py-2.5 px-4 flex items-center justify-center gap-2.5 text-xs font-medium text-white/95 hover:bg-white/[0.13] hover:border-white/[0.24] transition-all duration-150 cursor-pointer disabled:opacity-50`}
        >
          <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-white/15 border border-white/25 text-[10px] font-bold text-white" aria-hidden="true">G</span>
          <span>{googleBusy ? 'Google tekshirilmoqda...' : 'Google bilan kirish (Firebase)'}</span>
        </button>

        <p className="text-[11px] text-white/48 text-center leading-relaxed">
          Ruxsat etilmagan email bilan kirishga urinilganda tizim avtomatik rad etadi.
        </p>
      </div>
    </div>
  );
}
