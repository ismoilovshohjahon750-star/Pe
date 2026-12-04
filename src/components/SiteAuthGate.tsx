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
  LIQUID_PILL_BTN,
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
    <div className="min-h-screen min-h-[100dvh] w-full bg-[#03060C] text-slate-100 flex items-center justify-center p-4 relative overflow-hidden">
      <div
        className="pointer-events-none absolute -top-32 left-1/2 -translate-x-1/2 w-[520px] h-[520px] rounded-full bg-cyan-500/10 blur-3xl"
        aria-hidden="true"
      />
      <div className={`${LIQUID_MODAL_SHELL} max-w-md w-full p-6 sm:p-7 space-y-5 relative z-10`}>
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-cyan-500/15 border border-cyan-300/35 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5 text-cyan-200" strokeWidth={1.75} />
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
            className="p-3 rounded-xl bg-rose-500/20 border border-rose-400/45 text-rose-100 text-xs flex items-start gap-2.5 leading-relaxed"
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
            className={`${LIQUID_PILL_BTN} w-full justify-center py-2.5 bg-cyan-500/30 border-cyan-300/60 hover:bg-cyan-500/40 text-xs font-medium disabled:opacity-50`}
          >
            <LogIn className="w-4 h-4 relative z-10" strokeWidth={1.75} />
            <span className="relative z-10">{submitting ? 'Tekshirilmoqda...' : 'Kirish'}</span>
          </button>
        </form>

        <div className="flex items-center gap-3 text-[11px] text-white/45">
          <div className="h-px flex-1 bg-white/15" />
          <span>yoki Firebase orqali</span>
          <div className="h-px flex-1 bg-white/15" />
        </div>

        <button
          type="button"
          onClick={() => void handleGoogleSignIn()}
          disabled={submitting || googleBusy}
          className={`${LIQUID_CARD} w-full py-2.5 px-4 flex items-center justify-center gap-2.5 text-xs font-medium text-white hover:bg-white/[0.12] transition-colors cursor-pointer disabled:opacity-50`}
        >
          <span className="w-2 h-2 rounded-full bg-emerald-400" aria-hidden="true" />
          <span>{googleBusy ? 'Google tekshirilmoqda...' : 'Google bilan kirish (Firebase)'}</span>
        </button>

        <p className="text-[11px] text-white/45 text-center leading-relaxed">
          Ruxsat etilmagan email bilan kirishga urinilganda tizim avtomatik rad etadi.
        </p>
      </div>
    </div>
  );
}
