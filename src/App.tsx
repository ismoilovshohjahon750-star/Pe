import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { Cpu, LogOut, Plug, Settings, User } from 'lucide-react';
import { LIQUID_PILL_BTN } from './components/liquidGlass.ts';
import { JarvisModal } from './components/JarvisModal.tsx';
import { McpConnectModal } from './components/McpConnectModal.tsx';
import { PcConnectModal } from './components/PcConnectModal.tsx';
import { SettingsModal } from './components/SettingsModal.tsx';
import { SiteAuthGate, type AuthSuccessPayload } from './components/SiteAuthGate.tsx';
import { RealLinuxView } from './components/RealLinuxView.tsx';
import { RealWin10View } from './components/RealWin10View.tsx';
import type {
  AuthenticatedOperator,
  UserPersonalizationSettings,
  WorkspaceNoteItem,
} from './desktop/authTypes.ts';
import {
  createInitialLinuxStatus,
  createInitialRealAgentStatus,
  pickNewerFrame,
  type ExecutionTarget,
  type LinuxDesktopStatus,
  type RealAgentFrame,
  type RealAgentStatus,
} from './desktop/bridge.ts';
import {
  auth,
  deleteUserNoteFromFirestore,
  isAllowedOperatorEmail,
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

  const [linuxStatus, setLinuxStatus] = useState<LinuxDesktopStatus>(() =>
    createInitialLinuxStatus(),
  );
  const [linuxFrame, setLinuxFrame] = useState<RealAgentFrame | null>(null);
  const [realAgentStatus, setRealAgentStatus] = useState<RealAgentStatus>(() =>
    createInitialRealAgentStatus(),
  );
  const [realAgentFrame, setRealAgentFrame] = useState<RealAgentFrame | null>(null);
  const [executionTarget, setExecutionTarget] = useState<ExecutionTarget>('linux');
  const [mcpModalOpen, setMcpModalOpen] = useState(false);
  const [pcModalOpen, setPcModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [jarvisOpen, setJarvisOpen] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const lastWsFrameAtRef = useRef<number>(0);
  const executionTargetRef = useRef<ExecutionTarget>('linux');
  const jarvisSyncTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const linuxAudioHandlerRef = useRef<((chunk: { sampleRate: number; channels: number; data: string }) => void) | null>(null);
  const linuxSpeakerEnabledRef = useRef<boolean>(true);
  const linuxMicEnabledRef = useRef<boolean>(false);
  executionTargetRef.current = executionTarget;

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
        setFirebaseSyncActive(true);
        setUserSettings(synced);
        setExecutionTarget(synced.preferredTarget);
        if (synced.autoOpenJarvis) {
          setJarvisOpen(true);
        }
        void authFetch('/api/user/profile', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(synced),
        }).catch(() => {});
      })
      .catch((err) => {
        console.error('Firestore profile sync failed:', err);
      });

    const unsubNotes = subscribeToUserNotes(
      uid,
      (notes) => {
        if (active) setUserNotes(notes);
      },
      (err) => {
        console.error('Firestore notes listener error:', err);
      },
    );

    return () => {
      active = false;
      unsubNotes();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [operator?.email, operator?.firebaseUid]);

  const syncLinuxFrame = useCallback(() => {
    if (!getSiteAuthToken()) return;
    authFetch('/api/linux/frame', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { status?: LinuxDesktopStatus; frame?: RealAgentFrame | null } | null) => {
        if (!data) return;
        if (data.status) setLinuxStatus(data.status);
        if (data.frame) {
          setLinuxFrame((prev) => pickNewerFrame(prev, data.frame ?? null));
        }
      })
      .catch(() => {});
  }, []);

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

    authFetch('/api/linux/status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { status?: LinuxDesktopStatus; frame?: RealAgentFrame | null } | null) => {
        if (!active || !data) return;
        if (data.status) setLinuxStatus(data.status);
        if (data.frame) {
          setLinuxFrame((prev) => pickNewerFrame(prev, data.frame ?? null));
        }
      })
      .catch(() => {});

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
          if (linuxSpeakerEnabledRef.current) {
            socket.send(JSON.stringify({ type: 'user:linux_audio_subscribe', enabled: true }));
          }
          if (linuxMicEnabledRef.current) {
            socket.send(JSON.stringify({ type: 'user:linux_mic_state', enabled: true }));
          }
        };

        socket.onmessage = (event) => {
          if (!active) return;
          try {
            const msg = JSON.parse(event.data) as Record<string, unknown>;
            if (msg.type === 'linux_frame' || msg.type === 'linux:frame') {
              if (msg.frame) {
                setLinuxFrame((prev) => pickNewerFrame(prev, msg.frame as RealAgentFrame));
                lastWsFrameAtRef.current = Date.now();
              }
            } else if (msg.type === 'linux_audio' && typeof msg.data === 'string') {
              linuxAudioHandlerRef.current?.({
                sampleRate: Number(msg.sampleRate || 24000),
                channels: Number(msg.channels || 1),
                data: msg.data,
              });
            } else if (msg.type === 'real_agent_frame' || msg.type === 'real:frame') {
              if (msg.frame) {
                setRealAgentFrame((prev) => pickNewerFrame(prev, msg.frame as RealAgentFrame));
                lastWsFrameAtRef.current = Date.now();
              }
            } else if (msg.type === 'real_agent_status' || msg.type === 'real:status') {
              if (msg.status) {
                setRealAgentStatus(msg.status as RealAgentStatus);
              }
            } else if (msg.type === 'linux_status' || msg.type === 'linux:status') {
              if (msg.status) {
                setLinuxStatus(msg.status as LinuxDesktopStatus);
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
        syncLinuxFrame();
        if (executionTargetRef.current === 'real-win10') {
          syncRealAgentFrame();
        }
        connect();
      } else if (Date.now() - lastWsFrameAtRef.current > 15000) {
        syncLinuxFrame();
        if (executionTargetRef.current === 'real-win10') {
          syncRealAgentFrame();
        }
      }
    }, 6000);

    return () => {
      active = false;
      clearInterval(wsWatchdog);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (jarvisSyncTimerRef.current) clearInterval(jarvisSyncTimerRef.current);
      wsRef.current?.close();
    };
  }, [operator, syncLinuxFrame, syncRealAgentFrame]);

  const sendWs = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return;
    }
    const actionType = String(payload.type || '');
    if (actionType.startsWith('user:linux_') || actionType.startsWith('user:real_')) {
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
    if (operator?.firebaseUid && auth.currentUser?.uid === operator.firebaseUid) {
      await savePreferencesToFirestore(operator.firebaseUid, operator.email, data.settings);
    }
  };

  const handleSaveNote = async (note: {
    title: string;
    content: string;
    category: 'task' | 'command' | 'note';
    pinned: boolean;
  }) => {
    if (operator?.firebaseUid && auth.currentUser?.uid === operator.firebaseUid) {
      await saveUserNoteToFirestore(operator.firebaseUid, note);
    }
    const res = await authFetch('/api/user/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(note),
    });
    const data = (await res.json().catch(() => ({}))) as {
      notes?: WorkspaceNoteItem[];
      error?: string;
    };
    if (!res.ok) {
      throw new Error(data.error || 'Shablon saqlanmadi.');
    }
    if (data.notes && !firebaseSyncActive) {
      setUserNotes(data.notes);
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    if (operator?.firebaseUid && auth.currentUser?.uid === operator.firebaseUid) {
      await deleteUserNoteFromFirestore(operator.firebaseUid, noteId);
    }
    const res = await authFetch(`/api/user/notes/${encodeURIComponent(noteId)}`, {
      method: 'DELETE',
    });
    const data = (await res.json().catch(() => ({}))) as {
      notes?: WorkspaceNoteItem[];
    };
    if (data.notes && !firebaseSyncActive) {
      setUserNotes(data.notes);
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen min-h-[100dvh] w-full bg-[#03060C] text-slate-100 flex items-center justify-center p-4">
        <div className="text-xs text-white/60 tracking-wide">Tizim tekshirilmoqda...</div>
      </div>
    );
  }

  if (!operator) {
    return <SiteAuthGate onAuthenticated={applyAuthenticatedPayload} />;
  }

  const effectiveSettings = userSettings || buildFallbackPersonalization(operator);
  const showingRealPc = executionTarget === 'real-win10';
  const accentBorderClass =
    effectiveSettings.themeAccent === 'emerald'
      ? 'border-emerald-300/35'
      : effectiveSettings.themeAccent === 'violet'
        ? 'border-violet-300/35'
        : 'border-cyan-300/35';

  return (
    <div className="h-screen h-[100dvh] w-screen w-full flex flex-col bg-[#03060C] text-slate-100 overflow-hidden">
      <header
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            e.currentTarget.scrollLeft += e.deltaY;
          }
        }}
        className="h-12 w-full bg-[#070B14]/95 supports-[backdrop-filter]:bg-[#070B14]/90 supports-[backdrop-filter]:backdrop-blur-md border-b border-white/10 overflow-x-auto overflow-y-hidden no-scrollbar touch-pan-x touch-scroll-x shrink-0"
      >
        <div className="h-full min-w-full w-max px-2.5 sm:px-4 flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 text-xs text-white/80 shrink-0">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/[0.06] border ${accentBorderClass}`}
            >
              <User className="w-3.5 h-3.5 text-white/85" strokeWidth={1.75} />
              <span className="font-medium text-white truncate max-w-[160px]">
                {effectiveSettings.fullName}
              </span>
            </span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setJarvisOpen((prev) => !prev)}
              className={LIQUID_PILL_BTN}
            >
              <Cpu className="w-3.5 h-3.5 text-white/95 relative z-10" strokeWidth={1.75} />
              <span className="relative z-10">J.A.R.V.I.S.</span>
            </button>

            <button type="button" onClick={() => setMcpModalOpen(true)} className={LIQUID_PILL_BTN}>
              <Plug className="w-3.5 h-3.5 text-white/95 relative z-10" strokeWidth={1.75} />
              <span className="relative z-10">MCP Ulash</span>
            </button>

            <button type="button" onClick={() => setSettingsModalOpen(true)} className={LIQUID_PILL_BTN}>
              {realAgentStatus.connected ? (
                <span className="w-2 h-2 rounded-full bg-emerald-400 relative z-10" aria-hidden="true" />
              ) : (
                <Settings className="w-3.5 h-3.5 text-white/95 relative z-10" strokeWidth={1.75} />
              )}
              <span className="relative z-10">Sozlamalar</span>
            </button>

            <button
              type="button"
              onClick={handleLogout}
              aria-label="Chiqish"
              title="Tizimdan chiqish"
              className={LIQUID_PILL_BTN}
            >
              <LogOut className="w-3.5 h-3.5 text-white/90 relative z-10" strokeWidth={1.75} />
              <span className="relative z-10">Chiqish</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {showingRealPc ? (
          <RealWin10View
            status={realAgentStatus}
            frame={realAgentFrame}
            allowRotate={!jarvisOpen}
            onClickAt={(x, y, button) =>
              sendWs({ type: 'user:real_click', x, y, button })
            }
            onScrollAt={(x, y, deltaY) =>
              sendWs({ type: 'user:real_scroll', x, y, deltaY })
            }
            onTypeText={(text, enter) =>
              sendWs({ type: 'user:real_type', text, enter })
            }
            onPressKey={(key) =>
              sendWs({ type: 'user:real_key', key })
            }
            onUnlockPc={(payload) => unlockRealPc(payload)}
            onOpenPcModal={() => setPcModalOpen(true)}
          />
        ) : (
          <RealLinuxView
            status={linuxStatus}
            frame={linuxFrame}
            allowRotate={!jarvisOpen}
            onClickAt={(x, y, button) => sendWs({ type: 'user:linux_click', x, y, button })}
            onScrollAt={(x, y, deltaY) => sendWs({ type: 'user:linux_scroll', x, y, deltaY })}
            onTypeText={(text, enter) => sendWs({ type: 'user:linux_type', text, enter })}
            onPressKey={(key) => sendWs({ type: 'user:linux_key', key })}
            registerAudioHandler={(fn) => {
              linuxAudioHandlerRef.current = fn;
            }}
            onSpeakerToggle={(enabled) => {
              linuxSpeakerEnabledRef.current = enabled;
              sendWs({ type: 'user:linux_audio_subscribe', enabled });
            }}
            onMicStateChange={(enabled) => {
              linuxMicEnabledRef.current = enabled;
              sendWs({ type: 'user:linux_mic_state', enabled });
            }}
            onMicAudio={(data) => {
              sendWs({ type: 'user:linux_mic_audio', sampleRate: 16000, data });
            }}
            onRetry={() => {
              setLinuxStatus((prev) => ({ ...prev, error: null }));
              void authFetch('/api/linux/restart', { method: 'POST' })
                .then((r) => (r.ok ? r.json() : null))
                .then((data: { status?: LinuxDesktopStatus } | null) => {
                  if (data?.status) setLinuxStatus(data.status);
                })
                .catch(() => {});
            }}
          />
        )}

        <JarvisModal
          open={jarvisOpen}
          onClose={() => setJarvisOpen(false)}
          userGreeting={effectiveSettings.assistantGreeting}
          quickPrompts={effectiveSettings.quickPrompts}
          pendingPrompt={pendingPrompt}
          onToolActivity={(ev) => {
            if (showingRealPc) return;
            if (ev.type === 'tool_start') {
              if (!jarvisSyncTimerRef.current) {
                jarvisSyncTimerRef.current = setInterval(() => {
                  if (Date.now() - lastWsFrameAtRef.current > 1200) {
                    syncLinuxFrame();
                  }
                }, 1200);
              }
            } else if (ev.type === 'tool_done') {
              if (Date.now() - lastWsFrameAtRef.current > 150) {
                syncLinuxFrame();
              }
            } else if (ev.type === 'done') {
              if (jarvisSyncTimerRef.current) {
                clearInterval(jarvisSyncTimerRef.current);
                jarvisSyncTimerRef.current = null;
              }
              syncLinuxFrame();
            }
          }}
        />
      </main>

      <PcConnectModal
        open={pcModalOpen}
        status={realAgentStatus}
        executionTarget={executionTarget}
        onSwitchTarget={(t) => void switchTarget(t)}
        onDisconnectPc={disconnectRealPc}
        onClose={() => setPcModalOpen(false)}
      />

      <McpConnectModal
        open={mcpModalOpen}
        onClose={() => setMcpModalOpen(false)}
      />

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
    </div>
  );
}
