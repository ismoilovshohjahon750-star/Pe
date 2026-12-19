import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { Cpu, LogOut, Menu, Mic, Plug, Settings, Smartphone, Square, User, Volume2, X } from 'lucide-react';
import {
  LIQUID_CARD,
  LIQUID_FLOAT_BAR,
  LIQUID_HEADER,
  LIQUID_MENU_POPOVER,
  LIQUID_PILL_BTN,
  LIQUID_PILL_BTN_PRIMARY,
  LIQUID_SIDEBAR,
} from './components/liquidGlass.ts';
import type {
  JarvisLiveVoiceSnapshot,
  JarvisVoiceHandle,
} from './components/JarvisModal.tsx';
import { SiteAuthGate, type AuthSuccessPayload } from './components/SiteAuthGate.tsx';
import type {
  AuthenticatedOperator,
  UserPersonalizationSettings,
  WorkspaceNoteItem,
} from './desktop/authTypes.ts';
import {
  createInitialRealAgentStatus,
  pickNewerFrame,
  type ExecutionTarget,
  type RealAgentFrame,
  type RealAgentStatus,
} from './desktop/bridge.ts';

const JarvisModal = lazy(() =>
  import('./components/JarvisModal.tsx').then((m) => ({ default: m.JarvisModal })),
);
const McpConnectModal = lazy(() =>
  import('./components/McpConnectModal.tsx').then((m) => ({ default: m.McpConnectModal })),
);
const PcConnectModal = lazy(() =>
  import('./components/PcConnectModal.tsx').then((m) => ({ default: m.PcConnectModal })),
);
const SettingsModal = lazy(() =>
  import('./components/SettingsModal.tsx').then((m) => ({ default: m.SettingsModal })),
);
const RealWin10View = lazy(() =>
  import('./components/RealWin10View.tsx').then((m) => ({ default: m.RealWin10View })),
);
import {
  auth,
  deleteUserNoteFromFirestore,
  isAllowedOperatorEmail,
  isFirestoreQuotaError,
  isFirestoreSyncDegraded,
  savePreferencesToFirestore,
  saveUserNoteToFirestore,
  signOutFirebase,
  subscribeToUserNotes,
  syncProfileAndPrefsFromFirestore,
} from './firebase.ts';
import {
  authFetch,
  getSiteAuthToken,
  setOnUnauthorized,
  setSiteAuthToken,
} from './utils/siteAuthClient.ts';

function buildFallbackPersonalization(op: AuthenticatedOperator): UserPersonalizationSettings {
  return {
    email: op.email,
    fullName: op.fullName,
    preferredTarget: 'linux',
    language: 'uz',
    assistantGreeting: `Salom, ${op.fullName}! Barcha tizimlar sizga moslashtirilgan, Janob.`,
    responseTone: 'jarvis',
    themeAccent: 'cyan',
    autoOpenJarvis: false,
    quickPrompts: [
      'Terminalni och va tizim holatini tekshir',
      'Brauzerda zamonaviy landing sayt yarat',
      'Real Windows PC ulanish holatini ko‘rsat',
    ],
    updatedAt: new Date().toISOString(),
  };
}

export default function App() {
  const [operator, setOperator] = useState<AuthenticatedOperator | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [userSettings, setUserSettings] = useState<UserPersonalizationSettings | null>(null);
  const [userNotes, setUserNotes] = useState<WorkspaceNoteItem[]>([]);
  const [firebaseSyncActive, setFirebaseSyncActive] = useState(false);
  const [pendingPrompt, setPendingPrompt] = useState<{ id: number; text: string } | null>(null);

  const [realAgentStatus, setRealAgentStatus] = useState<RealAgentStatus>(() =>
    createInitialRealAgentStatus(),
  );
  const [realAgentFrame, setRealAgentFrame] = useState<RealAgentFrame | null>(null);
  const [executionTarget, setExecutionTarget] = useState<ExecutionTarget>('linux');
  const [mcpModalOpen, setMcpModalOpen] = useState(false);
  const [pcModalOpen, setPcModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [jarvisOpen, setJarvisOpen] = useState(false);
  const [jarvisMounted, setJarvisMounted] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [liveVoice, setLiveVoice] = useState<JarvisLiveVoiceSnapshot>({
    active: false,
    phase: 'idle',
    speechActive: false,
    activeTools: [],
    lastReply: '',
  });

  const menuRef = useRef<HTMLDivElement | null>(null);
  const jarvisVoiceHandleRef = useRef<JarvisVoiceHandle | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const lastWsFrameAtRef = useRef<number>(0);
  const executionTargetRef = useRef<ExecutionTarget>('linux');
  executionTargetRef.current = executionTarget;
  const realAgentConnectedRef = useRef<boolean>(false);
  realAgentConnectedRef.current = Boolean(realAgentStatus.connected);
  const realAudioHandlerRef = useRef<
    ((packet: { data: string; sampleRate: number; channels?: number }) => void) | null
  >(null);
  const desiredRealAudioRef = useRef<{ enabled: boolean; mutePcSpeaker: boolean }>({
    enabled: false,
    mutePcSpeaker: true,
  });

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (event: MouseEvent | TouchEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const resetClientSession = useCallback(() => {
    setSiteAuthToken(null);
    setOperator(null);
    setUserSettings(null);
    setUserNotes([]);
    setFirebaseSyncActive(false);
    setMcpModalOpen(false);
    setPcModalOpen(false);
    setSettingsModalOpen(false);
    setJarvisOpen(false);
    setJarvisMounted(false);
    setLiveVoice({
      active: false,
      phase: 'idle',
      speechActive: false,
      activeTools: [],
      lastReply: '',
    });
    setMenuOpen(false);
    wsRef.current?.close();
    wsRef.current = null;
  }, []);

  const handleLogout = useCallback(() => {
    const token = getSiteAuthToken();
    if (token) {
      void fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    void signOutFirebase();
    resetClientSession();
  }, [resetClientSession]);

  const applyAuthenticatedPayload = useCallback((payload: AuthSuccessPayload) => {
    setSiteAuthToken(payload.token);
    setOperator(payload.user);
    const nextSettings =
      payload.profile?.settings || buildFallbackPersonalization(payload.user);
    setUserSettings(nextSettings);
    setUserNotes(payload.profile?.notes || []);
    setExecutionTarget(nextSettings.preferredTarget || 'linux');
    if (nextSettings.autoOpenJarvis) {
      setJarvisMounted(true);
      setJarvisOpen(true);
    }
    void authFetch('/api/real-win10/target', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: nextSettings.preferredTarget || 'linux' }),
    }).catch(() => {});
  }, []);

  useEffect(() => {
    setOnUnauthorized(() => {
      resetClientSession();
    });
    return () => setOnUnauthorized(null);
  }, [resetClientSession]);

  // Restore Firebase Google session if already signed in and allowlisted
  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, (fbUser) => {
      if (!active) return;
      if (!fbUser) {
        setAuthReady(true);
        return;
      }
      if (!fbUser.email || !fbUser.emailVerified || !isAllowedOperatorEmail(fbUser.email)) {
        void signOutFirebase();
        setAuthReady(true);
        return;
      }
      if (getSiteAuthToken()) {
        setAuthReady(true);
        return;
      }
      void fbUser
        .getIdToken()
        .then((idToken) =>
          fetch('/api/auth/google', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idToken }),
          }),
        )
        .then((res) => (res.ok ? res.json() : null))
        .then((data: AuthSuccessPayload | null) => {
          if (active && data?.token && data?.user) {
            applyAuthenticatedPayload(data);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (active) setAuthReady(true);
        });
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [applyAuthenticatedPayload]);

  // Firestore real-time sync when authenticated via Firebase UID
  useEffect(() => {
    const uid = operator?.firebaseUid;
    if (!operator || !uid || !auth.currentUser || auth.currentUser.uid !== uid) {
      setFirebaseSyncActive(false);
      return;
    }

    let active = true;
    const fallback = userSettings || buildFallbackPersonalization(operator);
    void syncProfileAndPrefsFromFirestore(uid, operator.email, fallback)
      .then((synced) => {
        if (!active) return;
        if (isFirestoreSyncDegraded()) {
          setFirebaseSyncActive(false);
          return;
        }
        setFirebaseSyncActive(true);
        const settingsChanged = JSON.stringify(synced) !== JSON.stringify(fallback);
        setUserSettings(synced);
        if (!realAgentConnectedRef.current) {
          setExecutionTarget(synced.preferredTarget);
        }
        if (synced.autoOpenJarvis) {
          setJarvisMounted(true);
          setJarvisOpen(true);
        }
        if (settingsChanged) {
          void authFetch('/api/user/profile', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(synced),
          }).catch(() => {});
        }
      })
      .catch((err) => {
        if (isFirestoreQuotaError(err)) {
          if (active) setFirebaseSyncActive(false);
          return;
        }
        console.error('Firestore profile sync failed:', err);
      });

    const unsubNotes = subscribeToUserNotes(
      uid,
      (notes) => {
        if (active) setUserNotes(notes);
      },
      (err) => {
        if (isFirestoreQuotaError(err)) {
          if (active) setFirebaseSyncActive(false);
          return;
        }
        console.error('Firestore notes listener error:', err);
      },
    );

    return () => {
      active = false;
      unsubNotes();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [operator?.email, operator?.firebaseUid]);

  const syncRealAgentFrame = useCallback(() => {
    if (!getSiteAuthToken()) return;
    authFetch('/api/real-win10/frame', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: {
        status?: RealAgentStatus;
        frame?: RealAgentFrame | null;
        target?: ExecutionTarget;
      } | null) => {
        if (!data) return;
        if (data.status) setRealAgentStatus(data.status);
        if (data.frame) {
          setRealAgentFrame((prev) => pickNewerFrame(prev, data.frame ?? null));
          lastWsFrameAtRef.current = Date.now();
        }
        if (data.target === 'real-win10' && data.status?.connected) {
          setExecutionTarget('real-win10');
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!operator) return;
    const token = getSiteAuthToken();
    if (!token) return;

    let active = true;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

    authFetch('/api/real-win10/status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { target?: ExecutionTarget; agent?: RealAgentStatus } | null) => {
        if (!active || !data) return;
        if (data.agent) setRealAgentStatus(data.agent);
        if (data.target === 'real-win10' && data.agent?.connected) {
          setExecutionTarget('real-win10');
        }
      })
      .catch(() => {});

    const connect = () => {
      if (!active || typeof WebSocket === 'undefined') return;
      const currentToken = getSiteAuthToken();
      if (!currentToken) return;
      const existing = wsRef.current;
      if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
        return;
      }
      try {
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const socket = new WebSocket(
          `${proto}//${window.location.host}/ws?token=${encodeURIComponent(currentToken)}`,
        );
        wsRef.current = socket;

        socket.onopen = () => {
          if (!active) return;
          lastWsFrameAtRef.current = Date.now();
          if (desiredRealAudioRef.current.enabled) {
            socket.send(
              JSON.stringify({
                type: 'user:real_audio_subscribe',
                enabled: true,
                mutePcSpeaker: desiredRealAudioRef.current.mutePcSpeaker,
              }),
            );
          }
        };

        socket.onmessage = (event) => {
          if (!active) return;
          try {
            const msg = JSON.parse(event.data) as Record<string, unknown>;
            if (msg.type === 'real_agent_frame' || msg.type === 'real:frame') {
              if (msg.frame) {
                setRealAgentFrame((prev) => pickNewerFrame(prev, msg.frame as RealAgentFrame));
                lastWsFrameAtRef.current = Date.now();
              }
            } else if (msg.type === 'real_agent_audio' && typeof msg.data === 'string') {
              realAudioHandlerRef.current?.({
                data: msg.data,
                sampleRate: Number(msg.sampleRate || 24000),
                channels: Number(msg.channels || 1),
              });
            } else if (msg.type === 'real_agent_status' || msg.type === 'real:status') {
              if (msg.status) {
                setRealAgentStatus(msg.status as RealAgentStatus);
              }
            } else if (msg.type === 'execution_target' && typeof msg.target === 'string') {
              setExecutionTarget(msg.target as ExecutionTarget);
            }
          } catch {}
        };

        socket.onclose = () => {
          if (!active) return;
          wsRef.current = null;
          if (getSiteAuthToken()) {
            reconnectTimer = setTimeout(connect, 3000);
          }
        };

        socket.onerror = () => {
          socket.close();
        };
      } catch {
        reconnectTimer = setTimeout(connect, 3000);
      }
    };

    connect();

    const wsWatchdog = setInterval(() => {
      if (!active || document.visibilityState !== 'visible') return;
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        if (executionTargetRef.current === 'real-win10') {
          syncRealAgentFrame();
        }
        connect();
      } else if (
        executionTargetRef.current === 'real-win10' &&
        Date.now() - lastWsFrameAtRef.current > 15000
      ) {
        syncRealAgentFrame();
      }
    }, 8000);

    return () => {
      active = false;
      clearInterval(wsWatchdog);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [operator, syncRealAgentFrame]);

  const sendWs = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return;
    }
    const actionType = String(payload.type || '');
    if (
      actionType.startsWith('user:linux_') ||
      actionType.startsWith('user:real_') ||
      actionType.startsWith('user:phone_') ||
      actionType === 'user:instagram_auto_skip'
    ) {
      void authFetch('/api/desktop/input', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (!pcModalOpen && !mcpModalOpen && !settingsModalOpen && !jarvisOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (pcModalOpen) setPcModalOpen(false);
      else if (mcpModalOpen) setMcpModalOpen(false);
      else if (settingsModalOpen) setSettingsModalOpen(false);
      else if (jarvisOpen) setJarvisOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pcModalOpen, mcpModalOpen, settingsModalOpen, jarvisOpen]);

  const switchTarget = async (next: ExecutionTarget) => {
    setExecutionTarget(next);
    await authFetch('/api/real-win10/target', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: next }),
    }).catch(() => {});
  };

  const unlockRealPc = async (payload: { pin?: string; wake?: boolean; sas?: boolean }) => {
    const res = await authFetch('/api/desktop/input', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'user:real_unlock',
        ...payload,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: unknown;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        error: data.error || 'Windows qulfini ochish buyrug‘i bajarilmadi.',
      };
    }
    syncRealAgentFrame();
    return {
      ok: true,
      message:
        typeof data.result === 'string' && data.result
          ? data.result
          : 'PIN/parol yuborildi.',
    };
  };

  const disconnectRealPc = async (): Promise<boolean> => {
    try {
      const res = await authFetch('/api/real-win10/disconnect', { method: 'POST' });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        status?: RealAgentStatus;
        target?: ExecutionTarget;
      };
      setRealAgentFrame(null);
      setRealAgentStatus(data.status || createInitialRealAgentStatus());
      setExecutionTarget(data.target || 'linux');
      return Boolean(res.ok && data.ok !== false);
    } catch {
      return false;
    }
  };

  const handleSavePersonalization = async (next: UserPersonalizationSettings) => {
    const res = await authFetch('/api/user/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(next),
    });
    const data = (await res.json().catch(() => ({}))) as {
      settings?: UserPersonalizationSettings;
      error?: string;
    };
    if (!res.ok || !data.settings) {
      throw new Error(data.error || 'Moslashuvni saqlab bo‘lmadi.');
    }
    setUserSettings(data.settings);
    setOperator((prev) => (prev ? { ...prev, fullName: data.settings!.fullName } : prev));
    if (next.preferredTarget !== executionTarget) {
      void switchTarget(next.preferredTarget);
    }
    if (operator?.firebaseUid && auth.currentUser?.uid === operator.firebaseUid && !isFirestoreSyncDegraded()) {
      await savePreferencesToFirestore(operator.firebaseUid, operator.email, data.settings).catch((err) => {
        if (!isFirestoreQuotaError(err)) throw err;
      });
    }
  };

  const handleSaveNote = async (note: {
    title: string;
    content: string;
    category: 'task' | 'command' | 'note';
    pinned: boolean;
  }) => {
    let syncedNoteId: string | undefined;
    if (operator?.firebaseUid && auth.currentUser?.uid === operator.firebaseUid && !isFirestoreSyncDegraded()) {
      syncedNoteId = await saveUserNoteToFirestore(operator.firebaseUid, note).catch((err) => {
        if (!isFirestoreQuotaError(err)) throw err;
        return undefined;
      });
    }
    const res = await authFetch('/api/user/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(syncedNoteId ? { ...note, id: syncedNoteId } : note),
    });
    const data = (await res.json().catch(() => ({}))) as {
      notes?: WorkspaceNoteItem[];
      error?: string;
    };
    if (!res.ok) {
      throw new Error(data.error || 'Shablon saqlanmadi.');
    }
    if (data.notes && (!firebaseSyncActive || isFirestoreSyncDegraded())) {
      setUserNotes(data.notes);
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    if (operator?.firebaseUid && auth.currentUser?.uid === operator.firebaseUid && !isFirestoreSyncDegraded()) {
      await deleteUserNoteFromFirestore(operator.firebaseUid, noteId).catch((err) => {
        if (!isFirestoreQuotaError(err)) throw err;
      });
    }
    const res = await authFetch(`/api/user/notes/${encodeURIComponent(noteId)}`, {
      method: 'DELETE',
    });
    const data = (await res.json().catch(() => ({}))) as {
      notes?: WorkspaceNoteItem[];
    };
    if (data.notes && (!firebaseSyncActive || isFirestoreSyncDegraded())) {
      setUserNotes(data.notes);
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen min-h-[100dvh] w-full glass-canvas glass-canvas-cyan text-slate-100 flex items-center justify-center p-4 relative overflow-hidden">
        <div className="glass-grid-overlay fixed inset-0" aria-hidden="true" />
        <div className={`${LIQUID_CARD} relative z-10 px-6 py-4 flex items-center gap-3`}>
          <span className="w-2.5 h-2.5 rounded-full bg-cyan-300/80 animate-pulse" aria-hidden="true" />
          <span className="text-xs font-medium text-white/80 tracking-wide">Tizim tekshirilmoqda...</span>
        </div>
      </div>
    );
  }

  if (!operator) {
    return <SiteAuthGate onAuthenticated={applyAuthenticatedPayload} />;
  }

  const effectiveSettings = userSettings || buildFallbackPersonalization(operator);
  const showingRealPc = executionTarget === 'real-win10';
  const canvasAccentClass =
    effectiveSettings.themeAccent === 'emerald'
      ? 'glass-canvas-emerald'
      : effectiveSettings.themeAccent === 'violet'
        ? 'glass-canvas-violet'
        : 'glass-canvas-cyan';
  const orbPrimaryClass =
    effectiveSettings.themeAccent === 'emerald'
      ? 'bg-emerald-400/[0.11]'
      : effectiveSettings.themeAccent === 'violet'
        ? 'bg-violet-400/[0.13]'
        : 'bg-cyan-400/[0.11]';
  const orbSecondaryClass =
    effectiveSettings.themeAccent === 'emerald'
      ? 'bg-teal-400/[0.09]'
      : effectiveSettings.themeAccent === 'violet'
        ? 'bg-fuchsia-400/[0.08]'
        : 'bg-indigo-500/[0.12]';
  const accentBorderClass =
    effectiveSettings.themeAccent === 'emerald'
      ? 'border-emerald-300/45'
      : effectiveSettings.themeAccent === 'violet'
        ? 'border-violet-300/45'
        : 'border-cyan-300/45';

  return (
    <div className={`h-screen h-[100dvh] w-full flex flex-col glass-canvas ${canvasAccentClass} text-slate-100 overflow-hidden relative`}>
      {/* Non-interactive atmospheric depth layer behind frosted chrome */}
      <div className="glass-grid-overlay fixed inset-0 z-0" aria-hidden="true" />
      <div
        className={`pointer-events-none fixed -top-24 -left-24 w-[420px] h-[420px] rounded-full ${orbPrimaryClass} blur-[110px] z-0`}
        aria-hidden="true"
      />
      <div
        className={`pointer-events-none fixed bottom-[-120px] right-[-80px] w-[460px] h-[460px] rounded-full ${orbSecondaryClass} blur-[120px] z-0`}
        aria-hidden="true"
      />
      <div
        className="pointer-events-none fixed top-[35%] left-[42%] w-[360px] h-[280px] rounded-full bg-sky-400/[0.06] blur-[100px] z-0"
        aria-hidden="true"
      />

      <header
        className={`h-13 w-full ${LIQUID_HEADER} px-3 sm:px-4 flex items-center justify-between shrink-0 relative z-50`}
      >
        <div ref={menuRef} className="flex items-center gap-2.5 relative">
          <button
            type="button"
            onClick={() => setMenuOpen((prev) => !prev)}
            className={`${LIQUID_PILL_BTN} ${menuOpen ? accentBorderClass : ''}`}
            aria-label="Menyu"
            aria-expanded={menuOpen}
            aria-haspopup="menu"
          >
            {menuOpen ? (
              <X className="w-4 h-4 text-white/90 relative z-10" strokeWidth={1.75} />
            ) : (
              <Menu className="w-4 h-4 text-white/90 relative z-10" strokeWidth={1.75} />
            )}
            <span className="relative z-10 text-xs font-medium">Menyu</span>
            {realAgentStatus.connected && (
              <span
                className="w-1.5 h-1.5 rounded-full bg-emerald-400 relative z-10"
                title={realAgentStatus.deviceType === 'phone' ? 'Telefon ulangan' : 'Real PC ulangan'}
                aria-hidden="true"
              />
            )}
          </button>

          {menuOpen && (
            <div
              role="menu"
              aria-label="Asosiy menyu"
              className={`absolute left-0 top-full mt-2.5 w-64 ${LIQUID_MENU_POPOVER} p-2 z-50 space-y-1`}
            >
              <div className="px-3 py-2.5 mb-0.5 border-b border-white/[0.1] flex items-center gap-2.5">
                <div className="w-7 h-7 rounded-full bg-cyan-400/15 border border-cyan-200/30 flex items-center justify-center shrink-0">
                  <User className="w-3.5 h-3.5 text-cyan-200" strokeWidth={1.75} />
                </div>
                <span className="text-xs font-semibold text-white truncate">{effectiveSettings.fullName}</span>
              </div>

              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); setPcModalOpen(true); }}
                className="w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-xl hover:bg-white/[0.1] text-xs text-white/92 transition-colors text-left cursor-pointer"
              >
                <span className="inline-flex items-center gap-2.5 min-w-0">
                  {realAgentStatus.connected ? (
                    <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" aria-hidden="true" />
                  ) : (
                    <Smartphone className="w-4 h-4 text-white/75 shrink-0" strokeWidth={1.75} />
                  )}
                  <span className="truncate">
                    {realAgentStatus.connected
                      ? realAgentStatus.deviceType === 'phone'
                        ? 'Telefon'
                        : 'Real PC'
                      : 'Telefon / PC'}
                  </span>
                </span>
                {realAgentStatus.connected && (
                  <span className="text-[10px] text-emerald-300 font-medium shrink-0">Faol</span>
                )}
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); setMcpModalOpen(true); }}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-white/[0.1] text-xs text-white/92 transition-colors text-left cursor-pointer"
              >
                <Plug className="w-4 h-4 text-white/75 shrink-0" strokeWidth={1.75} />
                <span>MCP Ulash</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); setSettingsModalOpen(true); }}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-white/[0.1] text-xs text-white/92 transition-colors text-left cursor-pointer"
              >
                <Settings className="w-4 h-4 text-white/75 shrink-0" strokeWidth={1.75} />
                <span>Sozlamalar</span>
              </button>

              <div className="pt-1 mt-1 border-t border-white/[0.1]">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); handleLogout(); }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-rose-500/20 text-xs text-rose-200 transition-colors text-left cursor-pointer"
                >
                  <LogOut className="w-4 h-4 text-rose-300 shrink-0" strokeWidth={1.75} />
                  <span>Chiqish</span>
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setJarvisMounted(true);
              setJarvisOpen((prev) => !prev);
            }}
            aria-pressed={jarvisOpen}
            className={`${LIQUID_PILL_BTN} ${
              jarvisOpen || liveVoice.active
                ? '!border-cyan-300/60 shadow-[0_0_18px_rgba(34,211,238,0.28)]'
                : ''
            }`}
          >
            {liveVoice.active && (
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full relative z-10 shrink-0 ${
                  liveVoice.phase === 'speaking'
                    ? 'bg-emerald-300 animate-ping'
                    : liveVoice.speechActive
                      ? 'bg-cyan-200 animate-ping'
                      : 'bg-cyan-300 animate-pulse'
                }`}
              />
            )}
            <Cpu className="w-3.5 h-3.5 text-cyan-300 relative z-10" strokeWidth={1.75} />
            <span className="relative z-10 font-semibold text-cyan-300">J.A.R.V.I.S.</span>
          </button>
        </div>
      </header>

      {/* Floating Background Live Voice Control Pill when Jarvis panel is closed */}
      {liveVoice.active && !jarvisOpen && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed top-[3.75rem] right-3 z-50 ${LIQUID_FLOAT_BAR} border-cyan-300/45 px-2 py-1.5 flex items-center gap-2 max-w-[min(92vw,320px)] shadow-[0_12px_36px_rgba(0,0,0,0.45),0_0_20px_rgba(34,211,238,0.22)]`}
        >
          <button
            type="button"
            onClick={() => {
              setJarvisMounted(true);
              setJarvisOpen(true);
            }}
            title="J.A.R.V.I.S. oynasini ochish"
            className="flex items-center gap-2 min-w-0 flex-1 text-left px-1.5 py-0.5 rounded-full hover:bg-white/[0.08] transition-colors cursor-pointer"
          >
            <span className="w-6 h-6 rounded-full bg-cyan-400/25 border border-cyan-200/50 flex items-center justify-center shrink-0">
              {liveVoice.phase === 'speaking' ? (
                <Volume2 className="w-3.5 h-3.5 text-emerald-200 animate-pulse" strokeWidth={1.75} />
              ) : (
                <Mic
                  className={`w-3.5 h-3.5 text-cyan-100 ${
                    liveVoice.speechActive || liveVoice.phase === 'thinking' ? 'animate-pulse' : ''
                  }`}
                  strokeWidth={1.75}
                />
              )}
            </span>
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-cyan-50 truncate">
                {liveVoice.phase === 'listening'
                  ? liveVoice.speechActive
                    ? 'Eshitmoqdaman...'
                    : 'Fonda tinglayapman'
                  : liveVoice.phase === 'transcribing'
                    ? 'Aniqlanmoqda...'
                    : liveVoice.phase === 'thinking'
                      ? 'Bajarilmoqda...'
                      : liveVoice.phase === 'speaking'
                        ? 'Gapirmoqda...'
                        : 'Jonli muloqot'}
              </div>
              {liveVoice.activeTools.length > 0 ? (
                <div className="text-[10px] text-cyan-200/80 font-mono-tabular truncate">
                  {liveVoice.activeTools[liveVoice.activeTools.length - 1]}
                </div>
              ) : (
                <div className="text-[10px] text-white/55 truncate">
                  Oynani ochish uchun bosing
                </div>
              )}
            </div>
          </button>

          <button
            type="button"
            onClick={() => jarvisVoiceHandleRef.current?.stop()}
            aria-label="Fon ovozli muloqotni to‘xtatish"
            title="Ovozli muloqotni to‘xtatish"
            className="w-7 h-7 rounded-full bg-rose-500/25 hover:bg-rose-500/40 border border-rose-300/45 text-rose-100 flex items-center justify-center shrink-0 transition-colors cursor-pointer"
          >
            <Square className="w-3 h-3 fill-current" strokeWidth={2} />
          </button>
        </div>
      )}

      <main className="flex-1 min-h-0 flex flex-row overflow-hidden relative z-10">
        {jarvisOpen && (
          <div
            aria-hidden="true"
            onClick={() => setJarvisOpen(false)}
            className="md:hidden fixed inset-0 top-13 bg-black/55 backdrop-blur-md z-30"
          />
        )}

        {(jarvisMounted || jarvisOpen) && (
          <aside
            className={
              jarvisOpen
                ? `fixed md:static inset-y-0 top-13 md:top-0 left-0 w-[min(92vw,410px)] md:w-[390px] lg:w-[430px] shrink-0 ${LIQUID_SIDEBAR} flex flex-col overflow-hidden z-40`
                : 'hidden'
            }
          >
            <Suspense
              fallback={
                <div className="flex-1 flex items-center justify-center text-xs text-white/60">
                  J.A.R.V.I.S. yuklanmoqda...
                </div>
              }
            >
              <JarvisModal
                open={jarvisOpen}
                onClose={() => setJarvisOpen(false)}
                userGreeting={effectiveSettings.assistantGreeting}
                quickPrompts={effectiveSettings.quickPrompts}
                pendingPrompt={pendingPrompt}
                onLiveVoiceChange={setLiveVoice}
                voiceHandleRef={jarvisVoiceHandleRef}
              />
            </Suspense>
          </aside>
        )}

        <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-transparent">
          {showingRealPc ? (
            <Suspense
              fallback={
                <div className="flex-1 flex items-center justify-center text-xs text-white/60">
                  Real PC oynasi yuklanmoqda...
                </div>
              }
            >
              <RealWin10View
                status={realAgentStatus}
                frame={realAgentFrame}
                allowRotate={!jarvisOpen}
                onMoveAt={(x, y) =>
                  sendWs({ type: 'user:real_move', x, y })
                }
                onDragAt={(startX, startY, endX, endY, button) =>
                  sendWs({ type: 'user:real_drag', startX, startY, endX, endY, button })
                }
                onClickAt={(x, y, button) =>
                  sendWs({ type: 'user:real_click', x, y, button })
                }
                onScrollAt={(x, y, deltaY, clicks, direction) =>
                  sendWs({
                    type: 'user:real_scroll',
                    x,
                    y,
                    deltaY,
                    ...(typeof clicks === 'number' ? { clicks } : {}),
                    ...(direction ? { direction } : {}),
                  })
                }
                onTypeText={(text, enter) =>
                  sendWs({ type: 'user:real_type', text, enter })
                }
                onPressKey={(key) =>
                  sendWs({ type: 'user:real_key', key })
                }
                onUnlockPc={(payload) => unlockRealPc(payload)}
                onPhoneAction={(action) =>
                  sendWs({ type: 'user:phone_action', action })
                }
                onInstagramAutoSkip={(payload) =>
                  sendWs({ type: 'user:instagram_auto_skip', ...payload })
                }
                onAudioSubscribe={(enabled, mutePcSpeaker) => {
                  desiredRealAudioRef.current = { enabled, mutePcSpeaker };
                  sendWs({ type: 'user:real_audio_subscribe', enabled, mutePcSpeaker });
                }}
                registerAudioHandler={(handler) => {
                  realAudioHandlerRef.current = handler;
                }}
                onOpenPcModal={() => setPcModalOpen(true)}
              />
            </Suspense>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center relative">
              <div className={`${LIQUID_CARD} max-w-md w-full p-7 sm:p-8 space-y-5 relative rounded-3xl border-white/[0.17] shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_24px_64px_rgba(0,0,0,0.42)]`}>
                <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-cyan-300/24 to-sky-500/14 backdrop-blur-xl border border-cyan-200/35 flex items-center justify-center mx-auto text-cyan-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.42),0_10px_28px_rgba(6,182,212,0.22)]">
                  <Smartphone className="w-7 h-7" strokeWidth={1.65} />
                </div>
                <div className="space-y-2">
                  <h2 className="text-lg font-semibold text-white tracking-tight">Real Kompyuter / Telefon Ekrani</h2>
                  <p className="text-xs text-white/65 leading-relaxed">
                    Kompyuteringiz yoki Android telefoningiz ekranini jonli ko‘rish va boshqarish uchun{' '}
                    <span className="text-cyan-200 font-medium">Menyu → Telefon / PC</span> orqali agentni ulang.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setPcModalOpen(true)}
                    className={`${LIQUID_PILL_BTN_PRIMARY} py-2.5`}
                  >
                    <Smartphone className="w-3.5 h-3.5 relative z-10" strokeWidth={1.75} />
                    <span className="relative z-10">Telefon / PC Ulash</span>
                  </button>
                  {!jarvisOpen && (
                    <button
                      type="button"
                      onClick={() => {
                        setJarvisMounted(true);
                        setJarvisOpen(true);
                      }}
                      className={`${LIQUID_PILL_BTN} py-2.5`}
                    >
                      <Cpu className="w-3.5 h-3.5 text-cyan-200 relative z-10" strokeWidth={1.75} />
                      <span className="relative z-10">J.A.R.V.I.S. ni ochish</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </main>

      {pcModalOpen && (
        <Suspense fallback={null}>
          <PcConnectModal
            open={pcModalOpen}
            status={realAgentStatus}
            executionTarget={executionTarget}
            onSwitchTarget={(t) => void switchTarget(t)}
            onDisconnectPc={disconnectRealPc}
            onClose={() => setPcModalOpen(false)}
          />
        </Suspense>
      )}

      {mcpModalOpen && (
        <Suspense fallback={null}>
          <McpConnectModal
            open={mcpModalOpen}
            onClose={() => setMcpModalOpen(false)}
          />
        </Suspense>
      )}

      {settingsModalOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            open={settingsModalOpen}
            executionTarget={executionTarget}
            realAgentStatus={realAgentStatus}
            operator={operator}
            userSettings={effectiveSettings}
            userNotes={userNotes}
            firebaseSyncActive={firebaseSyncActive}
            onSavePersonalization={handleSavePersonalization}
            onSaveNote={handleSaveNote}
            onDeleteNote={handleDeleteNote}
            onRunQuickPrompt={(text) => {
              setPendingPrompt({ id: Date.now(), text });
              setJarvisMounted(true);
              setJarvisOpen(true);
            }}
            onSwitchTarget={(t) => void switchTarget(t)}
            onDisconnectPc={disconnectRealPc}
            onOpenPcModal={() => {
              setSettingsModalOpen(false);
              setPcModalOpen(true);
            }}
            onLogout={handleLogout}
            onClose={() => setSettingsModalOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
