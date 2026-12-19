import { useEffect, useState } from 'react';
import {
  Bookmark,
  Check,
  Key,
  LogOut,
  Monitor,
  Plus,
  Save,
  Settings,
  Sparkles,
  Trash2,
  Unplug,
  User,
  X,
} from 'lucide-react';
import type {
  AuthenticatedOperator,
  JarvisResponseTone,
  PreferredLanguage,
  ThemeAccent,
  UserPersonalizationSettings,
  WorkspaceNoteItem,
} from '../desktop/authTypes.ts';
import type { ExecutionTarget, RealAgentStatus } from '../desktop/bridge.ts';
import {
  LIQUID_CARD,
  LIQUID_CARD_SUBTLE,
  LIQUID_ICON_BTN,
  LIQUID_INPUT,
  LIQUID_MODAL_BACKDROP,
  LIQUID_MODAL_SHELL,
  LIQUID_PILL_BTN,
  LIQUID_PILL_BTN_PRIMARY,
  LIQUID_SEGMENTED_TAB_ACTIVE,
  LIQUID_SEGMENTED_TAB_IDLE,
  LIQUID_SEGMENTED_TRACK,
  LIQUID_SELECT,
} from './liquidGlass';
import { authFetch } from '../utils/siteAuthClient.ts';

interface SettingsModalProps {
  open: boolean;
  executionTarget: ExecutionTarget;
  realAgentStatus: RealAgentStatus;
  operator: AuthenticatedOperator;
  userSettings: UserPersonalizationSettings;
  userNotes: WorkspaceNoteItem[];
  firebaseSyncActive: boolean;
  onSavePersonalization: (next: UserPersonalizationSettings) => Promise<void>;
  onSaveNote: (note: {
    title: string;
    content: string;
    category: 'task' | 'command' | 'note';
    pinned: boolean;
  }) => Promise<void>;
  onDeleteNote: (noteId: string) => Promise<void>;
  onRunQuickPrompt: (prompt: string) => void;
  onSwitchTarget: (target: ExecutionTarget) => void;
  onDisconnectPc: () => Promise<boolean>;
  onOpenPcModal: () => void;
  onLogout: () => void;
  onClose: () => void;
}

type SettingsTab = 'system' | 'profile';

export function SettingsModal({
  open,
  executionTarget,
  realAgentStatus,
  operator,
  userSettings,
  userNotes,
  firebaseSyncActive,
  onSavePersonalization,
  onSaveNote,
  onDeleteNote,
  onRunQuickPrompt,
  onSwitchTarget,
  onDisconnectPc,
  onOpenPcModal,
  onLogout,
  onClose,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('system');
  const [geminiText, setGeminiText] = useState('');
  const [groqText, setGroqText] = useState('');
  const [openRouterText, setOpenRouterText] = useState('');
  const [saving, setSaving] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Personalization form state
  const [fullName, setFullName] = useState(userSettings.fullName);
  const [assistantGreeting, setAssistantGreeting] = useState(userSettings.assistantGreeting);
  const [preferredTarget, setPreferredTarget] = useState<'linux' | 'real-win10'>(
    userSettings.preferredTarget,
  );
  const [language, setLanguage] = useState<PreferredLanguage>(userSettings.language);
  const [responseTone, setResponseTone] = useState<JarvisResponseTone>(userSettings.responseTone);
  const [themeAccent, setThemeAccent] = useState<ThemeAccent>(userSettings.themeAccent);
  const [autoOpenJarvis, setAutoOpenJarvis] = useState(userSettings.autoOpenJarvis);
  const [quickPromptsText, setQuickPromptsText] = useState(userSettings.quickPrompts.join('\n'));

  // Personal Note / Preset composer
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [noteCategory, setNoteCategory] = useState<'task' | 'command' | 'note'>('task');
  const [savingNote, setSavingNote] = useState(false);

  useEffect(() => {
    if (open) {
      setMessage(null);
      setFullName(userSettings.fullName);
      setAssistantGreeting(userSettings.assistantGreeting);
      setPreferredTarget(userSettings.preferredTarget);
      setLanguage(userSettings.language);
      setResponseTone(userSettings.responseTone);
      setThemeAccent(userSettings.themeAccent);
      setAutoOpenJarvis(userSettings.autoOpenJarvis);
      setQuickPromptsText((userSettings.quickPrompts || []).join('\n'));

      authFetch('/api/settings/keys')
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { geminiKeys?: string[]; groqKeys?: string[]; openRouterKeys?: string[] } | null) => {
          if (!data) return;
          setGeminiText((data.geminiKeys || []).join('\n'));
          setGroqText((data.groqKeys || []).join('\n'));
          setOpenRouterText((data.openRouterKeys || []).join('\n'));
        })
        .catch(() => {});
    }
  }, [open, userSettings]);

  if (!open) return null;

  const handleSaveSystemKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);

    const parseKeys = (txt: string) =>
      txt
        .split(/[\n,;]+/)
        .map((k) => k.trim())
        .filter((k) => k.length >= 8 && !k.startsWith('MY_') && !k.startsWith('YOUR_'));

    try {
      const res = await authFetch('/api/settings/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          geminiKeys: parseKeys(geminiText),
          groqKeys: parseKeys(groqText),
          openRouterKeys: parseKeys(openRouterText),
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || data.error) {
        throw new Error(data.error || 'Saqlashda xatolik yuz berdi');
      }
      setMessage({ kind: 'ok', text: 'API kalitlari muvaffaqiyatli saqlandi va faollashtirildi!' });
      setTimeout(() => {
        onClose();
      }, 1200);
    } catch (err) {
      setMessage({ kind: 'err', text: (err as Error).message || 'Xatolik yuz berdi' });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      const parsedPrompts = quickPromptsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 8);
      await onSavePersonalization({
        ...userSettings,
        fullName: fullName.trim() || operator.fullName,
        assistantGreeting:
          assistantGreeting.trim() || `Salom, ${fullName.trim() || operator.fullName}!`,
        preferredTarget,
        language,
        responseTone,
        themeAccent,
        autoOpenJarvis,
        quickPrompts: parsedPrompts,
        updatedAt: new Date().toISOString(),
      });
      setMessage({ kind: 'ok', text: 'Foydalanuvchi moslashuvi muvaffaqiyatli saqlandi!' });
    } catch (err) {
      setMessage({ kind: 'err', text: (err as Error).message || 'Moslashuvni saqlashda xatolik yuz berdi.' });
    } finally {
      setSaving(false);
    }
  };

  const handleAddNote = async () => {
    if (!noteTitle.trim() || !noteContent.trim() || savingNote) return;
    setSavingNote(true);
    setMessage(null);
    try {
      await onSaveNote({
        title: noteTitle.trim(),
        content: noteContent.trim(),
        category: noteCategory,
        pinned: false,
      });
      setNoteTitle('');
      setNoteContent('');
      setMessage({ kind: 'ok', text: 'Shaxsiy shablon/eslatma muvaffaqiyatli saqlandi!' });
    } catch (err) {
      setMessage({ kind: 'err', text: (err as Error).message || 'Saqlashda xatolik.' });
    } finally {
      setSavingNote(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Sozlamalar va Foydalanuvchi Moslashuvi"
      className={LIQUID_MODAL_BACKDROP}
    >
      <div className={`${LIQUID_MODAL_SHELL} max-w-xl max-h-[90vh] flex flex-col`}>
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/15 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-full backdrop-blur-xl bg-white/[0.1] border border-white/25 shadow-[inset_1px_1px_1px_rgba(255,255,255,0.5)] flex items-center justify-center shrink-0">
              <Settings className="w-4 h-4 text-white/95" strokeWidth={1.75} />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-white truncate">Sozlamalar</h2>
              <p className="text-xs text-white/65 mt-0.5 truncate">
                {operator.fullName} · {operator.email}
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close settings" className={LIQUID_ICON_BTN}>
            <X className="w-4 h-4 relative z-10" strokeWidth={1.75} />
          </button>
        </div>

        {/* Section Switcher Tabs */}
        <div className="px-5 pt-3 pb-2.5 border-b border-white/[0.1] flex items-center justify-between gap-2 shrink-0">
          <div className={`inline-flex items-center gap-1 ${LIQUID_SEGMENTED_TRACK}`}>
            <button
              type="button"
              onClick={() => {
                setMessage(null);
                setActiveTab('system');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium cursor-pointer transition-all duration-150 ${
                activeTab === 'system' ? LIQUID_SEGMENTED_TAB_ACTIVE : LIQUID_SEGMENTED_TAB_IDLE
              }`}
            >
              <Key className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>Tizim va API</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMessage(null);
                setActiveTab('profile');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium cursor-pointer transition-all duration-150 ${
                activeTab === 'profile'
                  ? 'bg-cyan-400/22 text-cyan-50 border border-cyan-200/35 shadow-[inset_0_1px_0_rgba(255,255,255,0.34),0_4px_12px_rgba(6,182,212,0.18)]'
                  : LIQUID_SEGMENTED_TAB_IDLE
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>Profil va Moslashuv</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-500/18 hover:bg-rose-500/28 border border-rose-300/35 text-rose-100 text-xs font-medium cursor-pointer transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>Chiqish</span>
          </button>
        </div>

        {activeTab === 'system' ? (
          <form onSubmit={handleSaveSystemKeys} className="flex-1 overflow-y-auto win10-scroll p-5 space-y-4 text-xs">
            {/* Screen Target & PC Agent Controls */}
            <div className={`${LIQUID_CARD} p-4 space-y-3`}>
              <div className="font-semibold text-white flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5">
                  <Monitor className="w-3.5 h-3.5 text-cyan-300" strokeWidth={1.75} />
                  <span>Ekran va Haqiqiy PC</span>
                </span>
                <span className="text-[10px] text-white/60">
                  {realAgentStatus.connected
                    ? `Ulangan: ${realAgentStatus.hostname || (realAgentStatus.deviceType === 'phone' ? 'Telefon' : 'Real PC')}`
                    : 'Qurilma ulanmagan'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onSwitchTarget('linux')}
                  className={`${LIQUID_PILL_BTN} ${
                    executionTarget !== 'real-win10'
                      ? 'bg-cyan-500/25 border-cyan-300/60 text-white'
                      : ''
                  }`}
                >
                  <Monitor className="w-3.5 h-3.5 text-white/95 relative z-10" strokeWidth={1.75} />
                  <span className="relative z-10">Bosh ekran</span>
                </button>

                <button
                  type="button"
                  onClick={() => onSwitchTarget('real-win10')}
                  className={`${LIQUID_PILL_BTN} ${
                    executionTarget === 'real-win10'
                      ? 'bg-emerald-500/25 border-emerald-300/60 text-white'
                      : ''
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full relative z-10 ${
                      realAgentStatus.connected ? 'bg-emerald-400 animate-pulse' : 'bg-slate-400'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="relative z-10">
                    {realAgentStatus.deviceType === 'phone' ? 'Real Telefon' : 'Real PC / Telefon'}
                  </span>
                </button>

                <button type="button" onClick={onOpenPcModal} className={LIQUID_PILL_BTN}>
                  {realAgentStatus.connected ? (
                    <span className="w-2 h-2 rounded-full bg-emerald-400 relative z-10" aria-hidden="true" />
                  ) : (
                    <Monitor className="w-3.5 h-3.5 text-white/95 relative z-10" strokeWidth={1.75} />
                  )}
                  <span className="relative z-10">Telefon / PC Agent Ulash</span>
                </button>

                <button
                  type="button"
                  disabled={(!realAgentStatus.connected && !realAgentStatus.reconnecting) || disconnecting}
                  onClick={() => {
                    if (disconnecting) return;
                    setDisconnecting(true);
                    void onDisconnectPc()
                      .then((ok) => {
                        setMessage(
                          ok
                            ? {
                                kind: 'ok',
                                text: 'Ulangan PC muvaffaqiyatli ajratildi. Qayta ulash uchun JarvisPcAgent-Setup.bat faylini qayta ishga tushiring.',
                              }
                            : { kind: 'err', text: 'PC ni ajratishda xatolik yuz berdi.' },
                        );
                      })
                      .finally(() => setDisconnecting(false));
                  }}
                  aria-label="Ulangan PC ni ajratish"
                  title="Ulangan PC ni to'liq ajratish (qayta ulash uchun .bat ni qayta ishga tushirish kerak)"
                  className={`${LIQUID_PILL_BTN} ${
                    realAgentStatus.connected || realAgentStatus.reconnecting
                      ? 'bg-rose-500/25 supports-[backdrop-filter]:bg-rose-500/25 !border-rose-400/60 hover:bg-rose-500/35 hover:supports-[backdrop-filter]:bg-rose-500/35 text-rose-50'
                      : 'opacity-45 cursor-not-allowed'
                  }`}
                >
                  <Unplug className="w-3.5 h-3.5 relative z-10" strokeWidth={1.75} />
                  <span className="relative z-10">
                    {disconnecting ? 'Ajratilmoqda...' : 'PC ni ajratish'}
                  </span>
                </button>
              </div>
              {(realAgentStatus.connected || realAgentStatus.reconnecting) && (
                <p className="text-[11px] text-white/60 leading-relaxed">
                  “PC ni ajratish” bosilganda Windows xizmati va agent jarayoni to‘xtatiladi; qayta ulash uchun <span className="font-mono text-white/85">JarvisPcAgent-Setup.bat</span> ni qayta ishga tushiring.
                </p>
              )}
            </div>

            <div className="flex items-center gap-2 pt-1 text-white/75 font-medium">
              <Key className="w-3.5 h-3.5 text-white/70" strokeWidth={1.75} />
              <span>API Kalitlari (.env)</span>
            </div>

            {message && (
              <div
                className={`p-3 rounded-xl border text-xs ${
                  message.kind === 'ok'
                    ? 'bg-emerald-500/20 border-emerald-300/40 text-emerald-100'
                    : 'bg-rose-500/20 border-rose-300/40 text-rose-100'
                }`}
              >
                {message.text}
              </div>
            )}

            {/* Gemini Keys */}
            <div className={`${LIQUID_CARD} p-4 space-y-2`}>
              <div className="font-semibold text-white flex items-center justify-between">
                <span>Gemini API Kalitlari (Asosiy)</span>
                <span className="text-[10px] text-white/50">10 tagacha qo‘llab-quvvatlanadi</span>
              </div>
              <p className="text-white/65 text-[11px]">
                AIza... bilan boshlanuvchi Gemini API kalitlari. Limit tugasa yoki server joylashuvi bloklansa, avtomatik Groq / OpenRouter zaxira kalitlariga o‘tadi.
              </p>
              <textarea
                rows={4}
                value={geminiText}
                onChange={(e) => setGeminiText(e.target.value)}
                placeholder="AIzaSy...&#10;AIzaSy..."
                className={`${LIQUID_INPUT} w-full font-mono text-[11px] resize-y`}
              />
            </div>

            {/* Groq Keys */}
            <div className={`${LIQUID_CARD} p-4 space-y-2`}>
              <div className="font-semibold text-white flex items-center justify-between">
                <span>Groq API Kalitlari (Zaxira 1)</span>
                <span className="text-[10px] text-white/50">Whisper STT & Chat</span>
              </div>
              <p className="text-white/65 text-[11px]">gsk_... bilan boshlanuvchi Groq API kalitlari.</p>
              <textarea
                rows={3}
                value={groqText}
                onChange={(e) => setGroqText(e.target.value)}
                placeholder="gsk_...&#10;gsk_..."
                className={`${LIQUID_INPUT} w-full font-mono text-[11px] resize-y`}
              />
            </div>

            {/* OpenRouter Keys */}
            <div className={`${LIQUID_CARD} p-4 space-y-2`}>
              <div className="font-semibold text-white flex items-center justify-between">
                <span>OpenRouter API Kalitlari (Zaxira 2)</span>
                <span className="text-[10px] text-white/50">Multimodal & Chat</span>
              </div>
              <p className="text-white/65 text-[11px]">sk-or-... bilan boshlanuvchi OpenRouter API kalitlari.</p>
              <textarea
                rows={3}
                value={openRouterText}
                onChange={(e) => setOpenRouterText(e.target.value)}
                placeholder="sk-or-...&#10;sk-or-..."
                className={`${LIQUID_INPUT} w-full font-mono text-[11px] resize-y`}
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button type="button" onClick={onClose} className={LIQUID_PILL_BTN}>
                <span className="relative z-10">Bekor qilish</span>
              </button>
              <button
                type="submit"
                disabled={saving}
                className={LIQUID_PILL_BTN_PRIMARY}
              >
                <Save className="w-3.5 h-3.5 relative z-10" strokeWidth={1.75} />
                <span className="relative z-10">{saving ? 'Saqlanmoqda...' : 'Saqlash va faollashtirish'}</span>
              </button>
            </div>
          </form>
        ) : (
          <div className="flex-1 overflow-y-auto win10-scroll p-5 space-y-4 text-xs">
            {message && (
              <div
                className={`p-3 rounded-xl border text-xs ${
                  message.kind === 'ok'
                    ? 'bg-emerald-500/20 border-emerald-300/40 text-emerald-100'
                    : 'bg-rose-500/20 border-rose-300/40 text-rose-100'
                }`}
              >
                {message.text}
              </div>
            )}

            {/* Operator Identity Card */}
            <div className={`${LIQUID_CARD} p-4 flex items-center justify-between gap-3`}>
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-full bg-cyan-500/20 border border-cyan-300/40 flex items-center justify-center shrink-0">
                  <User className="w-4 h-4 text-cyan-200" strokeWidth={1.75} />
                </div>
                <div className="min-w-0">
                  <div className="font-semibold text-white truncate">{operator.fullName}</div>
                  <div className="text-[11px] text-white/60 truncate">{operator.email}</div>
                </div>
              </div>
              <span
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium border shrink-0 ${
                  firebaseSyncActive
                    ? 'bg-emerald-500/20 border-emerald-300/40 text-emerald-100'
                    : 'bg-white/10 border-white/20 text-white/80'
                }`}
              >
                {firebaseSyncActive ? 'Firebase Firestore faol' : 'Server profili faol'}
              </span>
            </div>

            {/* Personalization Form */}
            <form onSubmit={handleSaveProfile} className={`${LIQUID_CARD} p-4 space-y-3`}>
              <div className="font-semibold text-white">Shaxsiy moslashuv (J.A.R.V.I.S. & Muhit)</div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-[11px] text-white/75">Ko‘rinadigan ism</label>
                  <input
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className={`${LIQUID_INPUT} w-full text-xs`}
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-white/75">Asosiy ekran muhiti</label>
                  <select
                    value={preferredTarget}
                    onChange={(e) => setPreferredTarget(e.target.value as 'linux' | 'real-win10')}
                    className={LIQUID_SELECT}
                  >
                    <option value="linux">Bosh ekran (Kutish)</option>
                    <option value="real-win10">Real PC / Telefon ekrani</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] text-white/75">J.A.R.V.I.S. javob uslubi</label>
                  <select
                    value={responseTone}
                    onChange={(e) => setResponseTone(e.target.value as JarvisResponseTone)}
                    className={LIQUID_SELECT}
                  >
                    <option value="jarvis">Klassik J.A.R.V.I.S.</option>
                    <option value="concise">Qisqa va lo‘nda</option>
                    <option value="technical">Texnik / Muhandis</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] text-white/75">Muloqot tili</label>
                  <select
                    value={language}
                    onChange={(e) => setLanguage(e.target.value as PreferredLanguage)}
                    className={LIQUID_SELECT}
                  >
                    <option value="uz">O‘zbek tili</option>
                    <option value="en">Ingliz tili</option>
                    <option value="ru">Rus tili</option>
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] text-white/75">Shaxsiy salomlashuv matni</label>
                <input
                  type="text"
                  value={assistantGreeting}
                  onChange={(e) => setAssistantGreeting(e.target.value)}
                  className={`${LIQUID_INPUT} w-full text-xs`}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                <div className="space-y-1">
                  <label className="block text-[11px] text-white/75">Interfeys urg‘u rangi</label>
                  <div className="flex items-center gap-2">
                    {(['cyan', 'emerald', 'violet'] as const).map((accent) => (
                      <button
                        key={accent}
                        type="button"
                        onClick={() => setThemeAccent(accent)}
                        className={`px-2.5 py-1 rounded-lg border text-[11px] capitalize cursor-pointer ${
                          themeAccent === accent
                            ? 'bg-white/20 border-white/50 text-white'
                            : 'bg-black/30 border-white/15 text-white/65'
                        }`}
                      >
                        {accent}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="flex items-center gap-2 text-[11px] text-white/85 cursor-pointer pt-3">
                  <input
                    type="checkbox"
                    checked={autoOpenJarvis}
                    onChange={(e) => setAutoOpenJarvis(e.target.checked)}
                    className="rounded border-white/30 bg-black/40"
                  />
                  <span>Kirgandan J.A.R.V.I.S. ni avtomatik ochish</span>
                </label>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] text-white/75">
                  Tezkor buyruqlar (har qatorga bittadan, max 8 ta)
                </label>
                <textarea
                  rows={3}
                  value={quickPromptsText}
                  onChange={(e) => setQuickPromptsText(e.target.value)}
                  className={`${LIQUID_INPUT} w-full text-[11px] resize-y`}
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={saving}
                  className={LIQUID_PILL_BTN_PRIMARY}
                >
                  <Check className="w-3.5 h-3.5 relative z-10" strokeWidth={1.75} />
                  <span className="relative z-10">
                    {saving ? 'Saqlanmoqda...' : 'Moslashuvni saqlash'}
                  </span>
                </button>
              </div>
            </form>

            {/* Personal Saved Notes & Task Templates */}
            <div className={`${LIQUID_CARD} p-4 space-y-3`}>
              <div className="font-semibold text-white flex items-center gap-1.5">
                <Bookmark className="w-3.5 h-3.5 text-cyan-300" strokeWidth={1.75} />
                <span>Shaxsiy shablonlar va eslatmalar</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                  placeholder="Sarlavha..."
                  className={`${LIQUID_INPUT} sm:col-span-2 text-xs`}
                />
                <select
                  value={noteCategory}
                  onChange={(e) => setNoteCategory(e.target.value as 'task' | 'command' | 'note')}
                  className={LIQUID_SELECT}
                >
                  <option value="task">Task shabloni</option>
                  <option value="command">Buyruq</option>
                  <option value="note">Eslatma</option>
                </select>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  placeholder="Shablon matni yoki topshiriq..."
                  className={`${LIQUID_INPUT} flex-1 text-xs`}
                />
                <button
                  type="button"
                  onClick={() => void handleAddNote()}
                  disabled={savingNote || !noteTitle.trim() || !noteContent.trim()}
                  className={`${LIQUID_PILL_BTN} disabled:opacity-45`}
                >
                  <Plus className="w-3.5 h-3.5 relative z-10" strokeWidth={1.75} />
                  <span className="relative z-10">Qo‘shish</span>
                </button>
              </div>

              {userNotes.length > 0 ? (
                <div className="space-y-2 max-h-48 overflow-y-auto win10-scroll">
                  {userNotes.map((item) => (
                    <div
                      key={item.id}
                      className={`p-3 ${LIQUID_CARD_SUBTLE} flex items-start justify-between gap-2`}
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="font-medium text-white truncate">{item.title}</div>
                        <div className="text-[11px] text-white/65 line-clamp-2">{item.content}</div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            onRunQuickPrompt(item.content);
                            onClose();
                          }}
                          className="px-2 py-1 rounded-md bg-cyan-500/25 hover:bg-cyan-500/40 border border-cyan-300/40 text-[10px] text-white cursor-pointer"
                        >
                          Ishlatish
                        </button>
                        <button
                          type="button"
                          aria-label="O‘chirish"
                          onClick={() => void onDeleteNote(item.id)}
                          className="p-1 text-white/55 hover:text-rose-300 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-white/45">
                  Hali shaxsiy shablonlar qo‘shilmagan.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
