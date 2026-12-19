import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  AlertTriangle,
  Bot,
  Brain,
  Camera,
  Check,
  CheckCircle2,
  Circle,
  Database,
  Loader2,
  MessageSquare,
  Mic,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type {
  JarvisAssistantMode,
  JarvisKnowledgeEntry,
  JarvisMemorySnapshot,
  JarvisPsychProfile,
  JarvisSelfTrainStageEvent,
  JarvisTaskSessionState,
  JarvisTaskStreamEvent,
} from '../desktop/taskTypes.ts';
import {
  computeRmsLevel,
  createInitialVadState,
  DEFAULT_VAD_CONFIG,
  prepareTextForSpeech,
  stepVadState,
} from '../utils/voiceSession';
import { authFetch } from '../utils/siteAuthClient.ts';
import {
  LIQUID_CARD,
  LIQUID_CARD_SUBTLE,
  LIQUID_COMPOSER,
  LIQUID_INPUT,
  LIQUID_MODAL_BACKDROP,
  LIQUID_MODAL_SHELL,
  LIQUID_SEGMENTED_TAB_ACTIVE,
  LIQUID_SEGMENTED_TAB_IDLE,
  LIQUID_SEGMENTED_TRACK,
} from './liquidGlass.ts';

interface JarvisMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tools?: string[];
  isError?: boolean;
}

export type VoicePhase = 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking';

export interface JarvisLiveVoiceSnapshot {
  active: boolean;
  phase: VoicePhase;
  speechActive: boolean;
  activeTools: string[];
  lastReply: string;
}

export interface JarvisVoiceHandle {
  stop: () => void;
  toggle: () => void;
}

interface JarvisModalProps {
  open: boolean;
  onClose: () => void;
  userGreeting?: string;
  quickPrompts?: string[];
  pendingPrompt?: { id: number; text: string } | null;
  onToolActivity?: (event: { type: 'tool_start' | 'tool_done' | 'done'; tool?: string }) => void;
  onLiveVoiceChange?: (snapshot: JarvisLiveVoiceSnapshot) => void;
  voiceHandleRef?: MutableRefObject<JarvisVoiceHandle | null>;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const resultStr = String(reader.result || '');
      resolve(resultStr.split(',')[1] || '');
    };
    reader.onerror = () => reject(new Error('Audio faylni o‘qishda xatolik yuz berdi.'));
    reader.readAsDataURL(blob);
  });
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function decodeAudioDataCompat(ctx: AudioContext, buf: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise((resolve, reject) => {
    try {
      const maybePromise = ctx.decodeAudioData(
        buf,
        (decoded) => resolve(decoded),
        (err) => reject(err || new Error('Audio decode failed')),
      );
      if (maybePromise && typeof (maybePromise as Promise<AudioBuffer>).then === 'function') {
        (maybePromise as Promise<AudioBuffer>).then(resolve, reject);
      }
    } catch (err) {
      reject(err);
    }
  });
}

function getPhaseUzbekLabel(phase: JarvisTaskSessionState['phase']): string {
  switch (phase) {
    case 'clarifying':
      return 'Talablarni aniqlashtirish';
    case 'executing':
      return 'Vazifa bajarilmoqda';
    case 'verifying':
      return 'Skrinshot olinib tekshirilmoqda';
    case 'awaiting_approval':
      return 'Tasdiqlash kutilmoqda';
    case 'completed':
      return 'Tasdiqlandi va yakunlandi';
    case 'failed':
      return 'Xatolik / To‘xtatildi';
    default:
      return 'Tayyor';
  }
}

export function JarvisModal({
  open,
  onClose,
  userGreeting,
  quickPrompts,
  pendingPrompt,
  onToolActivity,
  onLiveVoiceChange,
  voiceHandleRef,
}: JarvisModalProps) {
  const [mode, setMode] = useState<JarvisAssistantMode>('chat');

  // Chat state
  const [messages, setMessages] = useState<JarvisMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [liveTools, setLiveTools] = useState<string[]>([]);
  const [liveMode, setLiveMode] = useState(false);
  const [voicePhase, setVoicePhase] = useState<VoicePhase>('idle');
  const [speechActive, setSpeechActive] = useState(false);

  // Autonomous Task state
  const [taskInput, setTaskInput] = useState('');
  const [taskBusy, setTaskBusy] = useState(false);
  const [taskState, setTaskState] = useState<JarvisTaskSessionState | null>(null);
  const [taskActiveTool, setTaskActiveTool] = useState<string | null>(null);
  const [taskError, setTaskError] = useState<string | null>(null);
  const [clarifyAnswers, setClarifyAnswers] = useState<Record<string, string>>({});
  const [clarifyNotes, setClarifyNotes] = useState('');
  const [revisionInput, setRevisionInput] = useState('');
  const [zoomScreenshot, setZoomScreenshot] = useState<{ data: string; mimeType: string; caption: string } | null>(
    null,
  );

  // Cloud Memory & Psychological Adaptation state
  const [memoryEntries, setMemoryEntries] = useState<JarvisKnowledgeEntry[]>([]);
  const [memoryProfile, setMemoryProfile] = useState<JarvisPsychProfile | null>(null);
  const [memorySearch, setMemorySearch] = useState('');
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [expandedEntryId, setExpandedEntryId] = useState<string | null>(null);
  const [trainTopic, setTrainTopic] = useState('');
  const [trainDepth, setTrainDepth] = useState<'standard' | 'deep'>('standard');
  const [trainBusy, setTrainBusy] = useState(false);
  const [trainStages, setTrainStages] = useState<JarvisSelfTrainStageEvent[]>([]);
  const [trainError, setTrainError] = useState<string | null>(null);

  const listRef = useRef<HTMLDivElement | null>(null);
  const taskScrollRef = useRef<HTMLDivElement | null>(null);
  const messagesRef = useRef<JarvisMessage[]>([]);
  const liveModeRef = useRef(false);
  const sessionTokenRef = useRef(0);
  const consecutiveVoiceErrorsRef = useRef(0);
  const lastVoiceReplyRef = useRef('');
  const retryTimerRef = useRef<number | null>(null);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const activeStreamRef = useRef<MediaStream | null>(null);
  const vadIntervalRef = useRef<number | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const activeAudioElRef = useRef<HTMLAudioElement | null>(null);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const taskAbortRef = useRef<AbortController | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const stopReasonRef = useRef<'manual' | 'idle' | 'speech'>('manual');
  const startListeningRef = useRef<(token: number) => Promise<void>>(async () => {});

  messagesRef.current = messages;

  const cleanupCaptureResources = useCallback(() => {
    if (vadIntervalRef.current !== null) {
      window.clearInterval(vadIntervalRef.current);
      vadIntervalRef.current = null;
    }
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // ignore disconnect failure
      }
      sourceNodeRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore stop failure
      }
    }
    mediaRecorderRef.current = null;
    if (activeStreamRef.current) {
      activeStreamRef.current.getTracks().forEach((t) => t.stop());
      activeStreamRef.current = null;
    }
    setSpeechActive(false);
  }, []);

  const cleanupPlaybackResources = useCallback(() => {
    if (activeSourceRef.current) {
      try {
        activeSourceRef.current.onended = null;
        activeSourceRef.current.stop();
        activeSourceRef.current.disconnect();
      } catch {
        // ignore stop failure
      }
      activeSourceRef.current = null;
    }
    if (activeAudioElRef.current) {
      try {
        activeAudioElRef.current.onended = null;
        activeAudioElRef.current.onerror = null;
        activeAudioElRef.current.pause();
        activeAudioElRef.current.src = '';
      } catch {
        // ignore pause failure
      }
      activeAudioElRef.current = null;
    }
  }, []);

  const stopLiveMode = useCallback(() => {
    sessionTokenRef.current += 1;
    liveModeRef.current = false;
    consecutiveVoiceErrorsRef.current = 0;
    lastVoiceReplyRef.current = '';
    stopReasonRef.current = 'manual';
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    setLiveMode(false);
    setVoicePhase('idle');
    setSpeechActive(false);
    if (fetchAbortRef.current) {
      fetchAbortRef.current.abort();
      fetchAbortRef.current = null;
    }
    cleanupCaptureResources();
    cleanupPlaybackResources();
  }, [cleanupCaptureResources, cleanupPlaybackResources]);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages, sending, liveTools, liveMode, voicePhase, open]);

  useEffect(() => {
    if (taskScrollRef.current) {
      taskScrollRef.current.scrollTop = taskScrollRef.current.scrollHeight;
    }
  }, [taskState, taskActiveTool, taskBusy, taskError]);

  useEffect(() => {
    onLiveVoiceChange?.({
      active: liveMode,
      phase: voicePhase,
      speechActive,
      activeTools: liveTools,
      lastReply: lastVoiceReplyRef.current,
    });
  }, [liveMode, voicePhase, speechActive, liveTools, onLiveVoiceChange]);

  useEffect(() => {
    const handleVisibility = () => {
      if (
        document.visibilityState === 'visible' &&
        liveModeRef.current &&
        audioCtxRef.current &&
        audioCtxRef.current.state === 'suspended'
      ) {
        void audioCtxRef.current.resume().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  useEffect(() => {
    return () => {
      stopLiveMode();
      onLiveVoiceChange?.({
        active: false,
        phase: 'idle',
        speechActive: false,
        activeTools: [],
        lastReply: '',
      });
      if (taskAbortRef.current) {
        taskAbortRef.current.abort();
        taskAbortRef.current = null;
      }
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, [stopLiveMode, onLiveVoiceChange]);

  useEffect(() => {
    if (pendingPrompt?.text) {
      setMode('chat');
      setInput(pendingPrompt.text);
    }
  }, [pendingPrompt]);

  const ensureAudioContextUnlocked = useCallback((): AudioContext | null => {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      audioCtxRef.current = new AudioCtx();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    try {
      const buffer = ctx.createBuffer(1, 1, 22050);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start(0);
    } catch {
      // ignore unlock failure
    }
    return ctx;
  }, []);

  const executeChatRequest = useCallback(
    async (trimmed: string, expectedToken?: number): Promise<string | null> => {
      const priorHistory = messagesRef.current
        .filter((m) => !m.isError)
        .map((m) => ({ role: m.role, text: m.text }));

      const userMsg: JarvisMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        text: trimmed,
      };
      setMessages((prev) => [...prev, userMsg]);
      setSending(true);
      setLiveTools([]);

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      if (expectedToken !== undefined) {
        fetchAbortRef.current = controller;
      }

      const supportsSseStream =
        typeof ReadableStream !== 'undefined' && typeof TextDecoder !== 'undefined';

      try {
        const res = await authFetch('/api/jarvis/chat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: supportsSseStream ? 'text/event-stream, application/json' : 'application/json',
          },
          body: JSON.stringify({
            message: trimmed,
            history: priorHistory,
            stream: supportsSseStream,
          }),
          ...(controller ? { signal: controller.signal } : {}),
        });

        let finalReply: string | null = null;
        const contentType = res.headers.get('content-type') || '';

        if (
          supportsSseStream &&
          contentType.includes('text/event-stream') &&
          res.body &&
          typeof res.body.getReader === 'function'
        ) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let finished = false;

          const handleSseBlock = (block: string) => {
            const lines = block.split('\n');
            let eventName = 'message';
            const dataLines: string[] = [];
            for (const line of lines) {
              if (line.startsWith('event:')) {
                eventName = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trim());
              }
            }
            if (dataLines.length === 0) return;
            const payload = JSON.parse(dataLines.join('\n')) as {
              tool?: string;
              reply?: string;
              executedTools?: string[];
              error?: string;
            };

            if (eventName === 'tool_start' && payload.tool) {
              const toolName = payload.tool;
              setLiveTools((prev) => [...prev, toolName]);
              onToolActivity?.({ type: 'tool_start', tool: toolName });
            } else if (eventName === 'tool_done' && payload.tool) {
              onToolActivity?.({ type: 'tool_done', tool: payload.tool });
            } else if (eventName === 'done') {
              finished = true;
              finalReply =
                payload.reply ||
                ((payload.executedTools?.length || 0) > 0
                  ? 'Bajarildi, Janob.'
                  : 'Hech qanday tizim amali bajarilmadi, Janob.');
              onToolActivity?.({ type: 'done' });
              setMessages((prev) => [
                ...prev,
                {
                  id: `a-${Date.now()}`,
                  role: 'assistant',
                  text: finalReply || '',
                  tools: payload.executedTools,
                },
              ]);
            } else if (eventName === 'error') {
              finished = true;
              onToolActivity?.({ type: 'done' });
              setMessages((prev) => [
                ...prev,
                {
                  id: `e-${Date.now()}`,
                  role: 'assistant',
                  text: payload.error || 'J.A.R.V.I.S. bilan bog‘lanishda xatolik yuz berdi.',
                  isError: true,
                },
              ]);
            }
          };

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let boundary = buffer.indexOf('\n\n');
            while (boundary !== -1) {
              const block = buffer.slice(0, boundary).trim();
              buffer = buffer.slice(boundary + 2);
              if (block && !block.startsWith(':')) {
                try {
                  handleSseBlock(block);
                } catch {
                  // ignore partial/malformed SSE block
                }
              }
              boundary = buffer.indexOf('\n\n');
            }
          }

          if (!finished && buffer.trim() && !buffer.trim().startsWith(':')) {
            try {
              handleSseBlock(buffer.trim());
            } catch {
              // ignore
            }
          }
          return finalReply;
        }

        const data = (await res.json()) as {
          reply?: string;
          executedTools?: string[];
          error?: string;
        };
        if (!res.ok || data.error) {
          setMessages((prev) => [
            ...prev,
            {
              id: `e-${Date.now()}`,
              role: 'assistant',
              text: data.error || 'J.A.R.V.I.S. bilan bog‘lanishda xatolik yuz berdi.',
              isError: true,
            },
          ]);
          return null;
        }

        const replyText =
          data.reply ||
          ((data.executedTools?.length || 0) > 0
            ? 'Bajarildi, Janob.'
            : 'Hech qanday tizim amali bajarilmadi, Janob.');
        finalReply = replyText;
        onToolActivity?.({ type: 'done' });
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            text: replyText,
            tools: data.executedTools,
          },
        ]);
        return replyText;
      } catch (err) {
        if ((err as Error).name === 'AbortError') {
          return null;
        }
        onToolActivity?.({ type: 'done' });
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            text: (err as Error).message || 'Tarmoq xatoligi',
            isError: true,
          },
        ]);
        return null;
      } finally {
        if (fetchAbortRef.current === controller) {
          fetchAbortRef.current = null;
        }
        setSending(false);
        setLiveTools([]);
      }
    },
    [onToolActivity],
  );

  // Task SSE helper
  const streamTaskEndpoint = useCallback(
    async (endpoint: string, bodyPayload: Record<string, unknown>) => {
      setTaskBusy(true);
      setTaskError(null);
      setTaskActiveTool(null);

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      taskAbortRef.current = controller;

      try {
        const res = await authFetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream, application/json',
          },
          body: JSON.stringify({ ...bodyPayload, stream: true }),
          ...(controller ? { signal: controller.signal } : {}),
        });

        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('text/event-stream') && res.body && typeof res.body.getReader === 'function') {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          const applyTaskEvent = (eventName: string, rawData: string) => {
            const payload = JSON.parse(rawData) as JarvisTaskStreamEvent & { task?: JarvisTaskSessionState };
            if (eventName === 'snapshot' && payload.task) {
              setTaskState(payload.task);
            } else if (eventName === 'done' && payload.task) {
              setTaskState(payload.task);
              onToolActivity?.({ type: 'done' });
            } else if (eventName === 'plan' && payload.type === 'plan') {
              setTaskState((prev) => (prev ? { ...prev, plan: payload.plan } : prev));
            } else if (eventName === 'phase' && payload.type === 'phase') {
              setTaskState((prev) =>
                prev ? { ...prev, phase: payload.phase, round: payload.round } : prev,
              );
            } else if (eventName === 'clarification' && payload.type === 'clarification') {
              setTaskState((prev) =>
                prev
                  ? {
                      ...prev,
                      phase: 'clarifying',
                      clarificationSummary: payload.summary,
                      questions: payload.questions,
                    }
                  : prev,
              );
            } else if (eventName === 'tool_start' && payload.type === 'tool_start') {
              setTaskActiveTool(payload.tool);
              onToolActivity?.({ type: 'tool_start', tool: payload.tool });
            } else if (eventName === 'tool_done' && payload.type === 'tool_done') {
              setTaskActiveTool(null);
              onToolActivity?.({ type: 'tool_done', tool: payload.tool });
            } else if (eventName === 'screenshot' && payload.type === 'screenshot') {
              setTaskState((prev) => (prev ? { ...prev, latestScreenshot: payload.screenshot } : prev));
            } else if (eventName === 'evaluation' && payload.type === 'evaluation') {
              setTaskState((prev) => (prev ? { ...prev, evaluation: payload.evaluation } : prev));
            } else if (eventName === 'approval_required' && payload.type === 'approval_required') {
              setTaskState((prev) =>
                prev
                  ? {
                      ...prev,
                      phase: 'awaiting_approval',
                      finalSummary: payload.summary,
                      evaluation: payload.evaluation,
                      latestScreenshot: payload.screenshot || prev.latestScreenshot,
                      filesChanged: payload.filesChanged,
                      previewUrl: payload.previewUrl || prev.previewUrl,
                    }
                  : prev,
              );
              onToolActivity?.({ type: 'done' });
            } else if (eventName === 'completed' && payload.type === 'completed') {
              setTaskState(payload.task);
              onToolActivity?.({ type: 'done' });
            } else if (eventName === 'error' && 'error' in payload) {
              setTaskError(payload.error || 'Vazifani bajarishda xatolik yuz berdi.');
              onToolActivity?.({ type: 'done' });
            }
          };

          const processBlock = (block: string) => {
            const lines = block.split('\n');
            let eventName = 'message';
            const dataLines: string[] = [];
            for (const line of lines) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            if (dataLines.length === 0) return;
            try {
              applyTaskEvent(eventName, dataLines.join('\n'));
            } catch {
              // ignore malformed chunk
            }
          };

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let boundary = buffer.indexOf('\n\n');
            while (boundary !== -1) {
              const block = buffer.slice(0, boundary).trim();
              buffer = buffer.slice(boundary + 2);
              if (block && !block.startsWith(':')) {
                processBlock(block);
              }
              boundary = buffer.indexOf('\n\n');
            }
          }
          if (buffer.trim() && !buffer.trim().startsWith(':')) {
            processBlock(buffer.trim());
          }
          return;
        }

        const data = (await res.json()) as { task?: JarvisTaskSessionState; error?: string };
        if (!res.ok || data.error) {
          setTaskError(data.error || 'Vazifani bajarishda xatolik yuz berdi.');
          return;
        }
        if (data.task) {
          setTaskState(data.task);
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setTaskError((err as Error).message || 'Tarmoq xatoligi.');
        }
      } finally {
        if (taskAbortRef.current === controller) {
          taskAbortRef.current = null;
        }
        setTaskBusy(false);
        setTaskActiveTool(null);
      }
    },
    [onToolActivity],
  );

  const startNewTask = async (customGoal?: string) => {
    const goal = (customGoal ?? taskInput).trim();
    if (!goal || taskBusy) return;
    setTaskInput('');
    setClarifyAnswers({});
    setClarifyNotes('');
    setRevisionInput('');
    await streamTaskEndpoint('/api/jarvis/task/start', { goal });
  };

  const submitClarification = async () => {
    if (!taskState || taskBusy) return;
    await streamTaskEndpoint('/api/jarvis/task/respond', {
      taskId: taskState.id,
      action: 'answer_clarification',
      answers: clarifyAnswers,
      notes: clarifyNotes,
    });
  };

  const approveCurrentTask = async () => {
    if (!taskState || taskBusy) return;
    await streamTaskEndpoint('/api/jarvis/task/respond', {
      taskId: taskState.id,
      action: 'approve',
    });
  };

  const reverifyCurrentTask = async () => {
    if (!taskState || taskBusy) return;
    await streamTaskEndpoint('/api/jarvis/task/respond', {
      taskId: taskState.id,
      action: 'reverify',
    });
  };

  const submitRevision = async () => {
    const feedback = revisionInput.trim();
    if (!taskState || !feedback || taskBusy) return;
    setRevisionInput('');
    await streamTaskEndpoint('/api/jarvis/task/respond', {
      taskId: taskState.id,
      action: 'revise',
      feedback,
    });
  };

  const cancelRunningTask = async () => {
    if (taskAbortRef.current) {
      taskAbortRef.current.abort();
      taskAbortRef.current = null;
    }
    if (taskState) {
      void authFetch('/api/jarvis/task/respond', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: taskState.id, action: 'cancel', stream: false }),
      }).catch(() => {});
    }
    setTaskBusy(false);
    setTaskActiveTool(null);
  };

  const loadMemorySnapshot = useCallback(async (queryText = '') => {
    setMemoryLoading(true);
    try {
      const qs = queryText.trim() ? `?q=${encodeURIComponent(queryText.trim())}` : '';
      const res = await authFetch(`/api/jarvis/memory${qs}`);
      if (!res.ok) return;
      const data = (await res.json()) as JarvisMemorySnapshot;
      setMemoryEntries(Array.isArray(data.entries) ? data.entries : []);
      setMemoryProfile(data.profile || null);
    } catch {
      // ignore non-fatal fetch error
    } finally {
      setMemoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open && mode === 'memory') {
      void loadMemorySnapshot(memorySearch);
    }
  }, [open, mode, loadMemorySnapshot, memorySearch]);

  const startSelfTraining = async () => {
    const cleanTopic = trainTopic.trim();
    if (!cleanTopic || trainBusy) return;
    setTrainBusy(true);
    setTrainError(null);
    setTrainStages([]);
    try {
      const res = await authFetch('/api/jarvis/self-train', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({ topic: cleanTopic, depth: trainDepth, stream: true }),
      });

      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('text/event-stream') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        const handleBlock = (block: string) => {
          const lines = block.split('\n');
          let eventName = 'message';
          const dataLines: string[] = [];
          for (const line of lines) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length === 0) return;
          try {
            const parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
            if (eventName === 'progress') {
              const stageEv = parsed as unknown as JarvisSelfTrainStageEvent;
              setTrainStages((prev) => {
                const rest = prev.filter((s) => s.stage !== stageEv.stage);
                return [...rest, stageEv].sort((a, b) => a.stage - b.stage);
              });
            } else if (eventName === 'error') {
              setTrainError(String(parsed.error || 'O‘qitish jarayonida xatolik yuz berdi.'));
            } else if (eventName === 'done') {
              const trained = parsed as { entry?: JarvisKnowledgeEntry };
              if (trained.entry) {
                setExpandedEntryId(trained.entry.id);
                setTrainTopic('');
              }
            }
          } catch {
            // ignore chunk parse error
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary = buffer.indexOf('\n\n');
          while (boundary !== -1) {
            const block = buffer.slice(0, boundary).trim();
            buffer = buffer.slice(boundary + 2);
            if (block && !block.startsWith(':')) handleBlock(block);
            boundary = buffer.indexOf('\n\n');
          }
        }
        if (buffer.trim() && !buffer.trim().startsWith(':')) {
          handleBlock(buffer.trim());
        }
      } else {
        const data = (await res.json()) as { entry?: JarvisKnowledgeEntry; error?: string };
        if (!res.ok || data.error) {
          setTrainError(data.error || 'O‘qitishda xatolik yuz berdi.');
        } else if (data.entry) {
          setExpandedEntryId(data.entry.id);
          setTrainTopic('');
        }
      }
      await loadMemorySnapshot(memorySearch);
    } catch (err) {
      setTrainError((err as Error).message || 'O‘qitishda tarmoq xatoligi.');
    } finally {
      setTrainBusy(false);
    }
  };

  const handleDeleteMemoryEntry = async (id: string) => {
    try {
      const res = await authFetch(`/api/jarvis/memory/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setMemoryEntries((prev) => prev.filter((e) => e.id !== id));
        if (expandedEntryId === id) setExpandedEntryId(null);
      }
    } catch {
      // ignore delete error
    }
  };

  const playWavAudio = useCallback(
    async (audioBase64: string, mimeType: string, token: number): Promise<void> => {
      if (sessionTokenRef.current !== token || !liveModeRef.current) return;
      cleanupPlaybackResources();

      const ctx = audioCtxRef.current;
      if (ctx && ctx.state !== 'closed') {
        try {
          if (ctx.state === 'suspended') {
            await ctx.resume();
          }
          const decoded = await decodeAudioDataCompat(ctx, base64ToArrayBuffer(audioBase64));
          if (sessionTokenRef.current !== token || !liveModeRef.current) return;
          await new Promise<void>((resolve) => {
            const source = ctx.createBufferSource();
            source.buffer = decoded;
            source.connect(ctx.destination);
            activeSourceRef.current = source;
            let settled = false;
            const safetyMs = Math.max(1500, Math.ceil((decoded.duration || 5) * 1000) + 1200);
            const timer = window.setTimeout(() => {
              if (!settled) {
                settled = true;
                if (activeSourceRef.current === source) {
                  activeSourceRef.current = null;
                }
                resolve();
              }
            }, safetyMs);
            source.onended = () => {
              if (!settled) {
                settled = true;
                window.clearTimeout(timer);
                if (activeSourceRef.current === source) {
                  activeSourceRef.current = null;
                }
                resolve();
              }
            };
            source.start(0);
          });
          return;
        } catch {
          // fallback to HTMLAudioElement below
        }
      }

      if (sessionTokenRef.current !== token || !liveModeRef.current) return;
      await new Promise<void>((resolve) => {
        const audio = new Audio(`data:${mimeType || 'audio/wav'};base64,${audioBase64}`);
        activeAudioElRef.current = audio;
        const finish = () => {
          if (activeAudioElRef.current === audio) {
            activeAudioElRef.current = null;
          }
          resolve();
        };
        audio.onended = finish;
        audio.onerror = finish;
        void audio.play().catch(finish);
      });
    },
    [cleanupPlaybackResources],
  );

  const speakJarvisReply = useCallback(
    async (replyText: string, token: number) => {
      const cleanedSpeech = prepareTextForSpeech(replyText);
      if (!cleanedSpeech) return;
      if (sessionTokenRef.current !== token || !liveModeRef.current) return;

      lastVoiceReplyRef.current = replyText.trim();
      setVoicePhase('speaking');
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      fetchAbortRef.current = controller;

      try {
        const res = await authFetch('/api/jarvis/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: cleanedSpeech }),
          ...(controller ? { signal: controller.signal } : {}),
        });
        const data = (await res.json()) as {
          audioBase64?: string;
          mimeType?: string;
          error?: string;
        };
        if (sessionTokenRef.current !== token || !liveModeRef.current) return;
        if (!res.ok || data.error || !data.audioBase64) {
          throw new Error(data.error || 'Ovoz sintezida xatolik yuz berdi.');
        }
        await playWavAudio(data.audioBase64, data.mimeType || 'audio/wav', token);
      } catch (err) {
        if ((err as Error).name === 'AbortError') return;
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            text: (err as Error).message || 'J.A.R.V.I.S. javobini o‘qib bo‘lmadi.',
            isError: true,
          },
        ]);
      } finally {
        if (fetchAbortRef.current === controller) {
          fetchAbortRef.current = null;
        }
      }
    },
    [playWavAudio],
  );

  const startListeningTurn = useCallback(
    async (token: number) => {
      if (!liveModeRef.current || sessionTokenRef.current !== token) return;
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            text: 'Ovozli yozuv (Mikrofon / MediaRecorder) ushbu brauzerda qo‘llab-quvvatlanmaydi — matn orqali yozishingiz mumkin.',
            isError: true,
          },
        ]);
        stopLiveMode();
        return;
      }

      cleanupCaptureResources();
      setVoicePhase('listening');
      setSpeechActive(false);

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
        } catch (constraintErr) {
          const errName = (constraintErr as { name?: string })?.name || '';
          if (errName === 'OverconstrainedError' || errName === 'TypeError') {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          } else {
            throw constraintErr;
          }
        }

        if (!liveModeRef.current || sessionTokenRef.current !== token) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        activeStreamRef.current = stream;
        stopReasonRef.current = 'manual';

        const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
        const mimeType =
          preferredTypes.find((type) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) ||
          '';
        const recorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);

        chunksRef.current = [];
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0) chunksRef.current.push(e.data);
        };

        const ctx = ensureAudioContextUnlocked();
        if (ctx) {
          try {
            if (ctx.state === 'suspended') {
              await ctx.resume().catch(() => {});
            }
            const source = ctx.createMediaStreamSource(stream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 1024;
            source.connect(analyser);
            sourceNodeRef.current = source;

            const floatSamples = new Float32Array(analyser.fftSize);
            let vadState = createInitialVadState(Date.now());

            vadIntervalRef.current = window.setInterval(() => {
              if (sessionTokenRef.current !== token || !liveModeRef.current) return;
              analyser.getFloatTimeDomainData(floatSamples);
              const rms = computeRmsLevel(floatSamples);
              const step = stepVadState(vadState, rms, Date.now(), DEFAULT_VAD_CONFIG);
              vadState = step.next;
              setSpeechActive(vadState.speechStarted);

              if (step.action === 'restart_idle' || step.action === 'finish_speech') {
                const isTooShort = step.action === 'finish_speech' && vadState.voicedMs < 240;
                stopReasonRef.current =
                  step.action === 'restart_idle' || isTooShort ? 'idle' : 'speech';
                if (vadIntervalRef.current !== null) {
                  window.clearInterval(vadIntervalRef.current);
                  vadIntervalRef.current = null;
                }
                if (recorder.state !== 'inactive') {
                  recorder.stop();
                }
              }
            }, 80);
          } catch {
            // If analyser setup fails on an uncommon browser, manual stop still works
          }
        }

        recorder.onstop = () => {
          if (vadIntervalRef.current !== null) {
            window.clearInterval(vadIntervalRef.current);
            vadIntervalRef.current = null;
          }
          if (sourceNodeRef.current) {
            try {
              sourceNodeRef.current.disconnect();
            } catch {
              // ignore
            }
            sourceNodeRef.current = null;
          }
          stream.getTracks().forEach((t) => t.stop());
          if (activeStreamRef.current === stream) {
            activeStreamRef.current = null;
          }
          if (mediaRecorderRef.current === recorder) {
            mediaRecorderRef.current = null;
          }
          setSpeechActive(false);

          if (!liveModeRef.current || sessionTokenRef.current !== token) {
            return;
          }

          if (stopReasonRef.current === 'idle') {
            void startListeningRef.current(token);
            return;
          }

          const finalMimeType = recorder.mimeType || mimeType || 'audio/webm';
          const blob = new Blob(chunksRef.current, { type: finalMimeType });
          if (blob.size < 400) {
            void startListeningRef.current(token);
            return;
          }

          const scheduleRetryListen = (delayMs = 900) => {
            if (sessionTokenRef.current !== token || !liveModeRef.current) return;
            if (retryTimerRef.current !== null) {
              window.clearTimeout(retryTimerRef.current);
            }
            retryTimerRef.current = window.setTimeout(() => {
              retryTimerRef.current = null;
              if (sessionTokenRef.current === token && liveModeRef.current) {
                void startListeningRef.current(token);
              }
            }, delayMs);
          };

          void (async () => {
            setVoicePhase('transcribing');
            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            fetchAbortRef.current = controller;

            try {
              const base64 = await blobToBase64(blob);
              if (!base64 || sessionTokenRef.current !== token || !liveModeRef.current) {
                if (sessionTokenRef.current === token && liveModeRef.current) {
                  void startListeningRef.current(token);
                }
                return;
              }

              const res = await authFetch('/api/jarvis/transcribe', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ audioBase64: base64, mimeType: finalMimeType }),
                ...(controller ? { signal: controller.signal } : {}),
              });
              const data = (await res.json()) as { text?: string; error?: string };
              if (fetchAbortRef.current === controller) {
                fetchAbortRef.current = null;
              }

              if (sessionTokenRef.current !== token || !liveModeRef.current) {
                return;
              }

              if (!res.ok || data.error) {
                consecutiveVoiceErrorsRef.current += 1;
                setMessages((prev) => [
                  ...prev,
                  {
                    id: `e-${Date.now()}`,
                    role: 'assistant',
                    text: data.error || 'Ovozni matnga o‘girib bo‘lmadi.',
                    isError: true,
                  },
                ]);
                if (consecutiveVoiceErrorsRef.current >= 3) {
                  stopLiveMode();
                } else {
                  scheduleRetryListen(1100);
                }
                return;
              }

              const transcript = String(data.text || '').trim();
              if (!transcript) {
                void startListeningRef.current(token);
                return;
              }

              setVoicePhase('thinking');
              const replyText = await executeChatRequest(transcript, token);
              if (sessionTokenRef.current !== token || !liveModeRef.current) {
                return;
              }

              if (replyText) {
                consecutiveVoiceErrorsRef.current = 0;
                await speakJarvisReply(replyText, token);
              } else {
                consecutiveVoiceErrorsRef.current += 1;
                if (consecutiveVoiceErrorsRef.current >= 3) {
                  stopLiveMode();
                  return;
                }
                scheduleRetryListen(1300);
                return;
              }

              if (sessionTokenRef.current === token && liveModeRef.current) {
                void startListeningRef.current(token);
              }
            } catch (err) {
              if (fetchAbortRef.current === controller) {
                fetchAbortRef.current = null;
              }
              if ((err as Error).name === 'AbortError') return;
              if (sessionTokenRef.current === token && liveModeRef.current) {
                consecutiveVoiceErrorsRef.current += 1;
                setMessages((prev) => [
                  ...prev,
                  {
                    id: `e-${Date.now()}`,
                    role: 'assistant',
                    text: (err as Error).message || 'Ovozli muloqotda xatolik yuz berdi.',
                    isError: true,
                  },
                ]);
                if (consecutiveVoiceErrorsRef.current >= 3) {
                  stopLiveMode();
                } else {
                  scheduleRetryListen(1200);
                }
              }
            }
          })();
        };

        mediaRecorderRef.current = recorder;
        recorder.start(200);
      } catch (err) {
        if (sessionTokenRef.current !== token || !liveModeRef.current) return;
        const rawErr = (err as Error)?.message || '';
        const errName = (err as { name?: string })?.name || '';
        const isDenied =
          errName === 'NotAllowedError' ||
          errName === 'PermissionDeniedError' ||
          rawErr.toLowerCase().includes('permission');
        const isNotFound =
          errName === 'NotFoundError' ||
          errName === 'DevicesNotFoundError' ||
          rawErr.toLowerCase().includes('device not found');
        const friendlyError = isDenied
          ? 'Mikrofon ruxsati bloklangan (Permission denied). Sahifani yangilab qayta urinib ko‘ring yoki Chrome manzil satridagi ruxsatlar bo‘limidan Mikrofonni yoqing.'
          : isNotFound
            ? 'Mikrofon qurilmasi topilmadi. Qurilmangizda mikrofon ulanganligini tekshiring.'
            : rawErr || 'Mikrofonga ulanib bo‘lmadi.';
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            text: friendlyError,
            isError: true,
          },
        ]);
        stopLiveMode();
      }
    },
    [
      cleanupCaptureResources,
      ensureAudioContextUnlocked,
      executeChatRequest,
      speakJarvisReply,
      stopLiveMode,
    ],
  );

  startListeningRef.current = startListeningTurn;

  const toggleLiveVoiceMode = useCallback(() => {
    if (liveModeRef.current) {
      stopLiveMode();
      return;
    }

    consecutiveVoiceErrorsRef.current = 0;
    ensureAudioContextUnlocked();
    const nextToken = sessionTokenRef.current + 1;
    sessionTokenRef.current = nextToken;
    liveModeRef.current = true;
    setLiveMode(true);
    void startListeningTurn(nextToken);
  }, [ensureAudioContextUnlocked, startListeningTurn, stopLiveMode]);

  useEffect(() => {
    if (!voiceHandleRef) return;
    voiceHandleRef.current = {
      stop: stopLiveMode,
      toggle: toggleLiveVoiceMode,
    };
    return () => {
      voiceHandleRef.current = null;
    };
  }, [voiceHandleRef, stopLiveMode, toggleLiveVoiceMode]);

  if (!open) return null;

  const sendMessage = async () => {
    const trimmed = input.trim();
    if (!trimmed || sending) return;
    const keepLive = liveModeRef.current;
    if (keepLive) {
      // Interrupt current capture/playback while sending typed message, then resume listening
      sessionTokenRef.current += 1;
      cleanupCaptureResources();
      cleanupPlaybackResources();
      if (fetchAbortRef.current) {
        fetchAbortRef.current.abort();
        fetchAbortRef.current = null;
      }
      setVoicePhase('thinking');
    }
    setInput('');
    const replyText = await executeChatRequest(trimmed);
    if (keepLive && liveModeRef.current) {
      const nextToken = sessionTokenRef.current + 1;
      sessionTokenRef.current = nextToken;
      if (replyText) {
        await speakJarvisReply(replyText, nextToken);
      }
      if (liveModeRef.current && sessionTokenRef.current === nextToken) {
        void startListeningTurn(nextToken);
      }
    }
  };

  const phaseLabel =
    voicePhase === 'listening'
      ? speechActive
        ? 'Eshitmoqdaman...'
        : 'Jonli muloqot · Tinglayapman'
      : voicePhase === 'transcribing'
        ? 'Jonli muloqot · Aniqlanmoqda...'
        : voicePhase === 'thinking'
          ? 'Jonli muloqot · Bajarilmoqda...'
          : voicePhase === 'speaking'
            ? 'Jonli muloqot · Gapirmoqda...'
            : '';

  return (
    <section
      aria-label="J.A.R.V.I.S. yordamchi"
      className="w-full h-full flex flex-col bg-transparent text-white overflow-hidden"
    >
      {/* Clean Docked Glass Sidebar Header */}
      <div className="px-4 py-3 flex items-center justify-between gap-2 border-b border-white/[0.1] bg-white/[0.03] shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-6 h-6 rounded-lg bg-cyan-400/15 border border-cyan-200/30 flex items-center justify-center shrink-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.3)]">
            <Sparkles className="w-3.5 h-3.5 text-cyan-200" strokeWidth={1.75} />
          </div>
          <h2 className="text-xs font-semibold tracking-[0.22em] text-white/95 select-none truncate">
            J.A.R.V.I.S.
          </h2>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {mode === 'task' && taskState && (
            <span className="text-[10px] text-cyan-200/90 font-mono-tabular whitespace-nowrap truncate max-w-[155px]">
              {getPhaseUzbekLabel(taskState.phase)}
              {taskState.round > 0 ? ` · ${taskState.round}/${taskState.maxRounds}` : ''}
            </span>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="J.A.R.V.I.S. panelini yopish"
            title={
              liveMode
                ? 'Oynani yopish (jonli ovozli muloqot fonda davom etadi)'
                : 'J.A.R.V.I.S. panelini yopish'
            }
            className="p-1.5 rounded-xl text-white/70 hover:text-white hover:bg-white/[0.1] border border-transparent hover:border-white/[0.14] transition-all cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/70"
          >
            <X className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Mode Switcher Row: Chat | Task | Xotira */}
      <div className="px-3.5 py-2.5 border-b border-white/[0.08] bg-white/[0.015] shrink-0">
        <div
          role="tablist"
          aria-label="J.A.R.V.I.S. rejimi"
          className={`grid grid-cols-3 gap-1 ${LIQUID_SEGMENTED_TRACK}`}
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'chat'}
            onClick={() => setMode('chat')}
            className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-medium whitespace-nowrap transition-all duration-150 cursor-pointer ${
              mode === 'chat'
                ? LIQUID_SEGMENTED_TAB_ACTIVE
                : LIQUID_SEGMENTED_TAB_IDLE
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>Chat</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'task'}
            onClick={() => setMode('task')}
            className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-medium whitespace-nowrap transition-all duration-150 cursor-pointer ${
              mode === 'task'
                ? 'bg-cyan-400/22 text-cyan-50 border border-cyan-200/35 shadow-[inset_0_1px_0_rgba(255,255,255,0.34),0_4px_12px_rgba(6,182,212,0.18)]'
                : LIQUID_SEGMENTED_TAB_IDLE
            }`}
          >
            <Bot className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>Task</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'memory'}
            onClick={() => setMode('memory')}
            className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-medium whitespace-nowrap transition-all duration-150 cursor-pointer ${
              mode === 'memory'
                ? 'bg-violet-400/24 text-violet-50 border border-violet-200/35 shadow-[inset_0_1px_0_rgba(255,255,255,0.34),0_4px_12px_rgba(139,92,246,0.2)]'
                : LIQUID_SEGMENTED_TAB_IDLE
            }`}
          >
            <Brain className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>Xotira</span>
          </button>
        </div>
      </div>

      {/* Main Docked Content */}
      <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden">
          {mode === 'chat' ? (
            <>
              {/* Chat Messages */}
              <div
                ref={listRef}
                className="flex-1 min-h-0 overflow-y-auto win10-scroll px-3.5 py-3 space-y-2.5"
              >
                {messages.length === 0 && !liveMode && (
                  <div className="h-full flex flex-col items-center justify-center text-center px-3 gap-3">
                    {userGreeting && (
                      <p className="text-xs font-medium text-cyan-100/95 leading-relaxed">
                        {userGreeting}
                      </p>
                    )}
                    <p className="text-[11px] text-white/55 leading-relaxed">
                      Oddiy savollar va tezkor buyruqlar uchun <span className="text-white/85 font-medium">Chat</span>, katta-kichik har qanday vazifani boshidan oxirigacha (saytlar, SaaS/PaaS, Real PC / Telefon amallari) bajarish uchun <span className="text-cyan-200 font-medium">Task</span> rejimidan foydalaning.
                    </p>
                    {quickPrompts && quickPrompts.length > 0 && (
                      <div className="flex flex-col w-full gap-1.5 pt-1">
                        {quickPrompts.slice(0, 4).map((qp) => (
                          <button
                            key={qp}
                            type="button"
                            onClick={() => setInput(qp)}
                            className={`w-full px-3.5 py-2.5 ${LIQUID_CARD_SUBTLE} hover:bg-white/[0.1] hover:border-white/[0.18] text-[11px] text-white/88 text-left cursor-pointer transition-all duration-150`}
                          >
                            {qp}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {messages.length === 0 && liveMode && (
                  <div className="flex justify-start">
                    <div className={`max-w-[88%] rounded-2xl rounded-tl-md px-3.5 py-2.5 text-xs leading-relaxed ${LIQUID_CARD_SUBTLE} border-cyan-300/30 text-white/92`}>
                      Janob, jonli muloqot rejimi yoqildi. Buyrug‘ingizni ayting.
                    </div>
                  </div>
                )}

                {messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed border backdrop-blur-md ${
                        msg.isError
                          ? 'bg-rose-500/18 border-rose-300/35 text-rose-100 rounded-tl-md shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]'
                          : msg.role === 'user'
                            ? 'bg-gradient-to-br from-cyan-400/22 to-sky-500/14 border-cyan-200/30 text-white rounded-tr-md shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_6px_18px_rgba(0,0,0,0.22)]'
                            : 'bg-white/[0.06] border-white/[0.12] text-white/95 rounded-tl-md shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_6px_18px_rgba(0,0,0,0.2)]'
                      }`}
                    >
                      <div className="whitespace-pre-wrap break-words">{msg.text}</div>
                      {msg.tools && msg.tools.length > 0 && (
                        <div className="mt-1.5 pt-1.5 border-t border-white/[0.1] text-[10px] text-cyan-200/80 font-mono-tabular break-words">
                          {msg.tools.join(' · ')}
                        </div>
                      )}
                    </div>
                  </div>
                ))}

                {sending && (
                  <div className="flex justify-start">
                    <div className={`max-w-[88%] rounded-2xl rounded-tl-md px-3.5 py-2.5 text-xs ${LIQUID_CARD_SUBTLE} text-white/80 space-y-1`}>
                      <div className="flex items-center gap-2">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-300" strokeWidth={1.75} />
                        <span>Bajarilmoqda...</span>
                      </div>
                      {liveTools.length > 0 && (
                        <div className="text-[10px] text-cyan-200/75 font-mono-tabular break-words">
                          {liveTools.join(' · ')}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Live Voice Status Banner (when active) */}
              {liveMode && phaseLabel && (
                <div
                  aria-live="polite"
                  className="mx-3.5 mb-2 px-3 py-1.5 rounded-xl bg-cyan-400/14 backdrop-blur-md border border-cyan-200/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.22)] flex items-center justify-between gap-2 text-[11px] text-cyan-50 shrink-0"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-2 h-2 rounded-full bg-cyan-300 shrink-0 ${
                        speechActive || voicePhase === 'speaking' ? 'animate-ping' : 'animate-pulse'
                      }`}
                    />
                    <span className="truncate">{phaseLabel}</span>
                  </div>
                  <button
                    type="button"
                    onClick={stopLiveMode}
                    className="text-[10px] text-cyan-100 hover:text-white underline cursor-pointer shrink-0"
                  >
                    To‘xtatish
                  </button>
                </div>
              )}

              {/* Bottom Chat Composer with Inline Live Mic + Send */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendMessage();
                }}
                className="px-3.5 pt-2.5 pb-3.5 border-t border-white/[0.08] bg-white/[0.015] shrink-0"
              >
                <div className={`flex items-center gap-1.5 ${LIQUID_COMPOSER} px-3 py-1.5`}>
                  <input
                    type="text"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder="Xabar yuborish..."
                    aria-label="Xabar yuborish"
                    className="flex-1 min-w-0 bg-transparent text-xs text-white placeholder:text-white/48 focus:outline-none py-1"
                  />

                  <button
                    type="button"
                    onClick={toggleLiveVoiceMode}
                    aria-pressed={liveMode}
                    aria-label={liveMode ? 'Jonli ovozli muloqotni to‘xtatish' : 'Jonli ovozli muloqotni yoqish'}
                    title={liveMode ? 'Jonli ovozli muloqotni to‘xtatish' : 'Jonli ovozli muloqot'}
                    className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-all cursor-pointer border ${
                      liveMode
                        ? `bg-cyan-400/28 border-cyan-200/65 text-cyan-50 shadow-[0_0_18px_rgba(34,211,238,0.42)] ${
                            speechActive || voicePhase === 'speaking' ? 'animate-pulse' : ''
                          }`
                        : 'bg-white/[0.08] border-white/[0.12] hover:bg-white/[0.16] text-white/82 hover:text-white'
                    }`}
                  >
                    {!liveMode ? (
                      <Mic className="w-4 h-4" strokeWidth={1.75} />
                    ) : voicePhase === 'speaking' ? (
                      <Volume2 className="w-4 h-4 text-cyan-100" strokeWidth={1.75} />
                    ) : (
                      <Square className="w-3.5 h-3.5 text-cyan-100" strokeWidth={1.75} />
                    )}
                  </button>

                  <button
                    type="submit"
                    disabled={sending || !input.trim()}
                    aria-label="Xabarni yuborish"
                    className="w-8 h-8 rounded-full bg-gradient-to-b from-white to-cyan-100 text-[#070B14] hover:from-cyan-50 hover:to-cyan-200 disabled:from-white/[0.12] disabled:to-white/[0.08] disabled:text-white/40 flex items-center justify-center shrink-0 transition-all cursor-pointer disabled:cursor-default shadow-[0_4px_14px_rgba(255,255,255,0.2)] disabled:shadow-none"
                  >
                    <Send className="w-3.5 h-3.5" strokeWidth={2} />
                  </button>
                </div>
              </form>
            </>
          ) : mode === 'task' ? (
            /* Autonomous Task Mode */
            <div className="flex-1 min-h-0 flex flex-col">
              <div
                ref={taskScrollRef}
                className="flex-1 min-h-0 overflow-y-auto win10-scroll px-4 py-3 space-y-3 text-xs"
              >
                {!taskState && !taskBusy && (
                  <div className="space-y-3 py-1">
                    <div className="text-white/85 leading-relaxed">
                      Universal avtonom agent: kod yozishdan tashqari istalgan katta-kichik vazifani (Real PC amallari, aistudio.google.com kabi saytlarda to‘liq SaaS/PaaS yaratish, brauzer va tizim ishlari) boshidan oxirigacha o‘zi bajaradi, skrinshot bilan tekshiradi va tasdiqlash uchun ko‘rsatadi.
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {[
                        'aistudio.google.com saytida ReelsFlow nomli to‘liq SaaS video ilova yarat',
                        'Kafe uchun zamonaviy web sayt yasab ber',
                        'Chrome brauzerda YouTube ochib loyiha musiqasini qo‘y va skrinshot ol',
                      ].map((sample) => (
                        <button
                          key={sample}
                          type="button"
                          onClick={() => void startNewTask(sample)}
                          className={`px-3 py-2 ${LIQUID_CARD_SUBTLE} hover:bg-white/[0.11] hover:border-white/[0.18] text-[11px] text-white/90 text-left transition-all cursor-pointer`}
                        >
                          {sample}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {taskError && (
                  <div className="p-2.5 rounded-2xl bg-rose-500/18 backdrop-blur-md border border-rose-300/35 text-rose-100 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-200" strokeWidth={1.75} />
                    <span>{taskError}</span>
                  </div>
                )}

                {/* Clarification Questions */}
                {taskState && taskState.phase === 'clarifying' && taskState.questions.length > 0 && (
                  <div className={`space-y-3 ${LIQUID_CARD} p-3.5`}>
                    <div className="text-white/95 font-medium">
                      {taskState.clarificationSummary || 'Loyiha detallarini aniqlashtiraylik, Janob:'}
                    </div>
                    {taskState.questions.map((q) => (
                      <div key={q.id} className="space-y-1.5 pt-1 border-t border-white/10 first:border-t-0 first:pt-0">
                        <div className="text-white/90 font-medium">{q.question}</div>
                        {q.options.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {q.options.map((opt) => {
                              const selected = clarifyAnswers[q.id] === opt;
                              return (
                                <button
                                  key={opt}
                                  type="button"
                                  onClick={() =>
                                    setClarifyAnswers((prev) => ({
                                      ...prev,
                                      [q.id]: selected ? '' : opt,
                                    }))
                                  }
                                  className={`px-2.5 py-1 rounded-md text-[11px] border transition-colors cursor-pointer ${
                                    selected
                                      ? 'bg-cyan-500/30 border-cyan-300/70 text-white'
                                      : 'bg-white/[0.06] border-white/15 text-white/80 hover:bg-white/[0.12]'
                                  }`}
                                >
                                  {opt}
                                </button>
                              );
                            })}
                          </div>
                        )}
                        <input
                          type="text"
                          value={clarifyAnswers[q.id] || ''}
                          onChange={(e) =>
                            setClarifyAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                          }
                          placeholder={q.placeholder || 'Javobingizni yozing...'}
                          className="w-full px-3 py-1.5 rounded-lg bg-black/40 border border-white/15 text-[11px] text-white placeholder:text-white/45 focus:outline-none focus:border-cyan-300/60"
                        />
                      </div>
                    ))}
                    <div className="space-y-2 pt-1 border-t border-white/10">
                      <input
                        type="text"
                        value={clarifyNotes}
                        onChange={(e) => setClarifyNotes(e.target.value)}
                        placeholder="Qo‘shimcha talablar (ranglar, maxsus bo‘limlar, port)..."
                        className="w-full px-3 py-1.5 rounded-lg bg-black/40 border border-white/15 text-[11px] text-white placeholder:text-white/45 focus:outline-none focus:border-cyan-300/60"
                      />
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={taskBusy}
                          onClick={() => void submitClarification()}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-cyan-500/30 hover:bg-cyan-500/45 border border-cyan-300/60 text-white text-[11px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-50"
                        >
                          <Check className="w-3.5 h-3.5" strokeWidth={1.75} />
                          <span>Tasdiqlash va boshlash</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Execution Plan + Live Screenshot + Evaluation */}
                {taskState && taskState.phase !== 'clarifying' && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-white/75">
                      <span className="font-medium text-white truncate max-w-[440px]">
                        Vazifa: {taskState.goal}
                      </span>
                      {taskState.previewUrl && (
                        <span className="font-mono-tabular text-cyan-200">{taskState.previewUrl}</span>
                      )}
                    </div>

                    {/* Plan Steps */}
                    {taskState.plan.length > 0 && (
                      <div className={`space-y-1.5 ${LIQUID_CARD} p-3`}>
                        {taskState.plan.map((step, idx) => (
                          <div key={step.id} className="flex items-start gap-2 text-[11px]">
                            {step.status === 'done' ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" strokeWidth={1.75} />
                            ) : step.status === 'in_progress' ? (
                              <Loader2 className="w-3.5 h-3.5 text-cyan-300 animate-spin shrink-0 mt-0.5" strokeWidth={1.75} />
                            ) : step.status === 'failed' ? (
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0 mt-0.5" strokeWidth={1.75} />
                            ) : (
                              <Circle className="w-3.5 h-3.5 text-white/35 shrink-0 mt-0.5" strokeWidth={1.75} />
                            )}
                            <div className="min-w-0 flex-1">
                              <span
                                className={
                                  step.status === 'done'
                                    ? 'text-white/90'
                                    : step.status === 'in_progress'
                                      ? 'text-cyan-100 font-medium'
                                      : 'text-white/55'
                                }
                              >
                                {idx + 1}. {step.title}
                              </span>
                              {step.detail && (
                                <span className="text-white/50 ml-1.5 font-mono-tabular">
                                  · {step.detail}
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                        {taskBusy && (
                          <div className="pt-1 text-[11px] text-cyan-200 font-mono-tabular flex items-center gap-1.5">
                            <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.75} />
                            <span>
                              {taskActiveTool ? `Bajarilayotgan amal: ${taskActiveTool}` : 'Agent ishlamoqda...'}
                            </span>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Live Screenshot Proof + Self Evaluation */}
                    {(taskState.latestScreenshot || taskState.evaluation) && (
                      <div className={`grid grid-cols-1 gap-3 ${LIQUID_CARD} p-3.5`}>
                        {taskState.latestScreenshot && (
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] text-white/75">
                              <span className="inline-flex items-center gap-1 font-medium text-white">
                                <Camera className="w-3.5 h-3.5 text-cyan-300" strokeWidth={1.75} />
                                <span>Ekran skrinshoti</span>
                              </span>
                              <button
                                type="button"
                                onClick={() => setZoomScreenshot(taskState.latestScreenshot || null)}
                                className="text-cyan-200 hover:underline cursor-pointer"
                              >
                                Kattalashtirish
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={() => setZoomScreenshot(taskState.latestScreenshot || null)}
                              className="block w-full rounded-lg overflow-hidden border border-white/20 bg-black cursor-pointer hover:border-cyan-300/60 transition-colors"
                            >
                              <img
                                src={`data:${taskState.latestScreenshot.mimeType};base64,${taskState.latestScreenshot.data}`}
                                alt={taskState.latestScreenshot.caption}
                                className="w-full h-32 object-cover object-top"
                              />
                            </button>
                          </div>
                        )}

                        {taskState.evaluation && (
                          <div className="space-y-1.5 text-[11px]">
                            <div className="flex items-center gap-1.5 font-medium">
                              {taskState.evaluation.passed ? (
                                <>
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" strokeWidth={1.75} />
                                  <span className="text-emerald-200">O‘z-o‘zini baholash: Tasdiqlandi</span>
                                </>
                              ) : (
                                <>
                                  <AlertTriangle className="w-3.5 h-3.5 text-amber-300" strokeWidth={1.75} />
                                  <span className="text-amber-200">O‘z-o‘zini baholash: Kamchilik aniqlandi</span>
                                </>
                              )}
                            </div>
                            <p className="text-white/85 leading-relaxed">{taskState.evaluation.summary}</p>
                            {taskState.evaluation.visualChecks.length > 0 && (
                              <ul className="space-y-0.5 text-white/70">
                                {taskState.evaluation.visualChecks.slice(0, 3).map((chk, i) => (
                                  <li key={i}>· {chk}</li>
                                ))}
                              </ul>
                            )}
                            {taskState.evaluation.issuesFound.length > 0 && (
                              <ul className="space-y-0.5 text-amber-200/90">
                                {taskState.evaluation.issuesFound.slice(0, 3).map((iss, i) => (
                                  <li key={i}>! {iss}</li>
                                ))}
                              </ul>
                            )}
                            {taskState.filesChanged.length > 0 && (
                              <div className="pt-1 text-[10px] text-white/55 font-mono-tabular truncate">
                                Fayllar: {taskState.filesChanged.join(', ')}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Per-change Confirmation / Revision Controls */}
                    {taskState.phase === 'awaiting_approval' && (
                      <div className="rounded-xl bg-cyan-500/10 border border-cyan-300/35 p-3 space-y-2.5">
                        <div className="text-white/95 font-medium">
                          O‘zgarish skrinshot bilan tekshirildi. Tasdiqlaysizmi?
                        </div>
                        {taskState.finalSummary && (
                          <p className="text-white/80 text-[11px] leading-relaxed whitespace-pre-wrap">
                            {taskState.finalSummary}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={taskBusy}
                            onClick={() => void approveCurrentTask()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/30 hover:bg-emerald-500/45 border border-emerald-300/60 text-white text-[11px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-50"
                          >
                            <Check className="w-3.5 h-3.5" strokeWidth={1.75} />
                            <span>Tasdiqlash</span>
                          </button>

                          <button
                            type="button"
                            disabled={taskBusy}
                            onClick={() => void reverifyCurrentTask()}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 border border-white/25 text-white text-[11px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-50"
                          >
                            <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.75} />
                            <span>Qayta skrinshot bilan tekshir</span>
                          </button>
                        </div>

                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void submitRevision();
                          }}
                          className="flex items-center gap-2 pt-1"
                        >
                          <input
                            type="text"
                            value={revisionInput}
                            onChange={(e) => setRevisionInput(e.target.value)}
                            placeholder="O‘zgartirish kerak bo‘lsa yozing..."
                            className="flex-1 min-w-0 px-3 py-1.5 rounded-lg bg-black/40 border border-white/20 text-[11px] text-white placeholder:text-white/45 focus:outline-none focus:border-cyan-300/60"
                          />
                          <button
                            type="submit"
                            disabled={taskBusy || !revisionInput.trim()}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-cyan-500/25 hover:bg-cyan-500/40 border border-cyan-300/50 text-white text-[11px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-45"
                          >
                            <Send className="w-3 h-3" strokeWidth={1.75} />
                            <span>O‘zgartirish</span>
                          </button>
                        </form>
                      </div>
                    )}

                    {taskState.phase === 'completed' && (
                      <div className="rounded-xl bg-emerald-500/15 border border-emerald-300/40 p-3 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-emerald-100 font-medium">
                          <CheckCircle2 className="w-4 h-4 text-emerald-300" strokeWidth={1.75} />
                          <span>Vazifa tasdiqlandi va muvaffaqiyatli yakunlandi.</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setTaskState(null);
                            setTaskError(null);
                          }}
                          className="px-2.5 py-1 rounded-md bg-white/10 hover:bg-white/20 border border-white/20 text-white text-[11px] whitespace-nowrap cursor-pointer"
                        >
                          Yangi vazifa
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Task Bottom Command Bar */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void startNewTask();
                }}
                className="px-3.5 pt-2.5 pb-3.5 border-t border-white/[0.08] bg-white/[0.015] flex items-center gap-2 shrink-0"
              >
                <div className={`flex-1 relative flex items-center ${LIQUID_COMPOSER} px-3.5 py-2`}>
                  <input
                    type="text"
                    value={taskInput}
                    onChange={(e) => setTaskInput(e.target.value)}
                    placeholder="Istalgan vazifani bering (masalan: aistudio.google.com da SaaS yarat yoki PCda bajar)..."
                    aria-label="Avtonom vazifa matni"
                    className="flex-1 bg-transparent text-xs text-white placeholder:text-white/55 focus:outline-none pr-2"
                  />
                  {taskBusy ? (
                    <button
                      type="button"
                      onClick={() => void cancelRunningTask()}
                      aria-label="Vazifani to‘xtatish"
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/30 border border-rose-300/50 text-rose-100 text-[10px] font-medium cursor-pointer whitespace-nowrap"
                    >
                      <Square className="w-2.5 h-2.5" strokeWidth={1.75} />
                      <span>To‘xtatish</span>
                    </button>
                  ) : (
                    <button
                      type="submit"
                      disabled={!taskInput.trim()}
                      aria-label="Vazifani boshlash"
                      className="p-0.5 text-cyan-200 hover:text-white disabled:opacity-40 transition-opacity cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" strokeWidth={1.75} />
                    </button>
                  )}
                </div>
              </form>
            </div>
          ) : (
            /* Memory, Psychological Adaptation & Autonomous Self-Training Mode */
            <div className="flex-1 min-h-0 flex flex-col">
              <div className="flex-1 min-h-0 overflow-y-auto win10-scroll px-4 py-3 space-y-3 text-xs">
                {/* Adaptive Psychological Profile Card */}
                {memoryProfile && (
                  <div className={`${LIQUID_CARD} border-violet-200/20 p-3.5 space-y-2.5`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1.5 text-violet-100 font-medium">
                        <Brain className="w-3.5 h-3.5 text-violet-300" strokeWidth={1.75} />
                        <span>Psixologik va Xulq-atvor Profili</span>
                      </div>
                      <span className="text-[10px] font-mono-tabular text-white/60">
                        {memoryProfile.interactionCount} ta muloqot
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                      <div className={`${LIQUID_CARD_SUBTLE} px-2.5 py-1.5`}>
                        <div className="text-[10px] text-white/50">Muloqot uslubi</div>
                        <div className="text-white/95 font-medium capitalize">{memoryProfile.communicationStyle}</div>
                      </div>
                      <div className={`${LIQUID_CARD_SUBTLE} px-2.5 py-1.5`}>
                        <div className="text-[10px] text-white/50">Texnik daraja</div>
                        <div className="text-white/95 font-medium capitalize">{memoryProfile.technicalDepth}</div>
                      </div>
                      <div className={`${LIQUID_CARD_SUBTLE} px-2.5 py-1.5`}>
                        <div className="text-[10px] text-white/50">Kayfiyat / Charchoq</div>
                        <div className="text-white/95 font-medium capitalize">
                          {memoryProfile.detectedMood} · {memoryProfile.fatigueLevel}
                        </div>
                      </div>
                      <div className={`${LIQUID_CARD_SUBTLE} px-2.5 py-1.5`}>
                        <div className="text-[10px] text-white/50">Ish ritmi</div>
                        <div className="text-white/90 truncate" title={memoryProfile.workRhythm}>
                          {memoryProfile.workRhythm}
                        </div>
                      </div>
                    </div>
                    {memoryProfile.interests.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <span className="text-[10px] text-white/50">Qiziqishlar:</span>
                        {memoryProfile.interests.map((item) => (
                          <span
                            key={item}
                            className="px-2 py-0.5 rounded-md bg-violet-400/18 border border-violet-200/25 text-[10px] text-violet-100"
                          >
                            {item}
                          </span>
                        ))}
                      </div>
                    )}
                    {memoryProfile.proactivePredictions.length > 0 && (
                      <div className="text-[11px] text-cyan-100/92 bg-cyan-400/12 border border-cyan-200/25 rounded-xl px-2.5 py-1.5">
                        Proaktiv taxmin: {memoryProfile.proactivePredictions[0]}
                      </div>
                    )}
                  </div>
                )}

                {/* 4-Stage Self-Training Protocol */}
                <div className={`${LIQUID_CARD} p-3.5 space-y-2.5`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-1.5 font-medium text-white/95">
                      <Sparkles className="w-3.5 h-3.5 text-cyan-300 shrink-0" strokeWidth={1.75} />
                      <span>“O‘zingni O‘qit” — 4 bosqich</span>
                    </div>
                    <div className="inline-flex items-center gap-1 text-[10px]">
                      <button
                        type="button"
                        onClick={() => setTrainDepth('standard')}
                        className={`px-2 py-0.5 rounded border cursor-pointer ${
                          trainDepth === 'standard'
                            ? 'bg-cyan-500/30 border-cyan-300/60 text-white'
                            : 'bg-white/5 border-white/15 text-white/65'
                        }`}
                      >
                        Standart
                      </button>
                      <button
                        type="button"
                        onClick={() => setTrainDepth('deep')}
                        className={`px-2 py-0.5 rounded border cursor-pointer ${
                          trainDepth === 'deep'
                            ? 'bg-violet-500/35 border-violet-300/60 text-white'
                            : 'bg-white/5 border-white/15 text-white/65'
                        }`}
                      >
                        Chuqur
                      </button>
                    </div>
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void startSelfTraining();
                    }}
                    className="flex items-center gap-2"
                  >
                    <input
                      type="text"
                      value={trainTopic}
                      onChange={(e) => setTrainTopic(e.target.value)}
                      placeholder="Mavzuni kiriting..."
                      className="flex-1 min-w-0 px-3 py-1.5 rounded-lg bg-black/45 border border-white/20 text-[11px] text-white placeholder:text-white/45 focus:outline-none focus:border-cyan-300/60"
                    />
                    <button
                      type="submit"
                      disabled={trainBusy || !trainTopic.trim()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/30 hover:bg-cyan-500/45 border border-cyan-300/60 text-white text-[11px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-45"
                    >
                      {trainBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.75} />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" strokeWidth={1.75} />
                      )}
                      <span>{trainBusy ? 'O‘rganmoqda...' : 'O‘zingni o‘qit'}</span>
                    </button>
                  </form>

                  {trainError && (
                    <div className="p-2 rounded-lg bg-rose-500/20 border border-rose-300/40 text-rose-100 text-[11px]">
                      {trainError}
                    </div>
                  )}

                  {trainStages.length > 0 && (
                    <div className="space-y-1 pt-1">
                      {trainStages.map((st) => (
                        <div key={st.stage} className="flex items-start gap-2 text-[11px] text-white/85">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" strokeWidth={1.75} />
                          <div>
                            <span className="font-medium text-white">
                              {st.stage}. {st.title}:
                            </span>{' '}
                            <span className="text-white/70">{st.detail}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Cloud Storage RAG Knowledge Base */}
                <div className="space-y-2">
                  <div className="flex flex-col gap-2">
                    <div className="inline-flex items-center gap-1.5 font-medium text-white/95">
                      <Database className="w-3.5 h-3.5 text-cyan-300 shrink-0" strokeWidth={1.75} />
                      <span>Cloud Storage Bilimlar Bazasi ({memoryEntries.length})</span>
                    </div>
                    <div className="relative flex items-center w-full">
                      <Search className="w-3 h-3 text-white/45 absolute left-2.5 pointer-events-none" strokeWidth={1.75} />
                      <input
                        type="text"
                        value={memorySearch}
                        onChange={(e) => setMemorySearch(e.target.value)}
                        placeholder="Xotiradan qidirish..."
                        className={`${LIQUID_INPUT} pl-7 pr-2.5 py-1.5 rounded-xl text-[11px]`}
                      />
                    </div>
                  </div>

                  {memoryLoading ? (
                    <div className="py-4 text-center text-white/60 flex items-center justify-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.75} />
                      <span>Xotira yuklanmoqda...</span>
                    </div>
                  ) : memoryEntries.length === 0 ? (
                    <div className={`${LIQUID_CARD_SUBTLE} p-4 text-center text-white/60 text-[11px]`}>
                      Cloud Storage xotirasida hozircha saqlangan bilim topilmadi. Yuqoridan mavzu kiriting yoki Chatda “O‘zingni o‘qit” buyrug‘ini bering.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {memoryEntries.map((entry) => {
                        const isOpen = expandedEntryId === entry.id;
                        return (
                          <div
                            key={entry.id}
                            className={`${LIQUID_CARD_SUBTLE} p-3 space-y-1.5`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => setExpandedEntryId(isOpen ? null : entry.id)}
                                className="text-left flex-1 min-w-0 cursor-pointer"
                              >
                                <div className="text-white font-medium truncate">{entry.topic}</div>
                                <div className="text-[10px] text-white/50 font-mono-tabular truncate">
                                  {entry.filename} · {entry.createdAt.slice(0, 10)}
                                </div>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteMemoryEntry(entry.id)}
                                aria-label="Bilimni o‘chirish"
                                className="p-1 text-white/45 hover:text-rose-300 cursor-pointer shrink-0"
                              >
                                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                              </button>
                            </div>
                            <p className="text-[11px] text-white/80 leading-relaxed">{entry.summary}</p>
                            {entry.tags.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {entry.tags.map((tag) => (
                                  <span
                                    key={tag}
                                    className="px-1.5 py-0.5 rounded bg-white/[0.07] border border-white/10 text-[10px] text-cyan-100/85"
                                  >
                                    #{tag}
                                  </span>
                                ))}
                              </div>
                            )}
                            {isOpen && (
                              <div className="pt-2 mt-1 border-t border-white/10 space-y-2 text-[11px]">
                                {entry.dialecticNotes && (
                                  <div className="rounded-lg bg-violet-500/10 border border-violet-300/20 p-2 text-white/85 whitespace-pre-wrap">
                                    {entry.dialecticNotes}
                                  </div>
                                )}
                                <div className="text-white/85 whitespace-pre-wrap leading-relaxed">
                                  {entry.contentMarkdown}
                                </div>
                                {entry.sources.length > 0 && (
                                  <div className="space-y-0.5 pt-1 border-t border-white/10">
                                    <div className="text-[10px] text-white/55">Manbalar:</div>
                                    {entry.sources.map((src) => (
                                      <div key={src.url} className="text-[10px] text-cyan-200 truncate">
                                        {src.title} — {src.url}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

      {/* Screenshot Lightbox */}
      {zoomScreenshot && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Skrinshot ko‘rinishi"
          onClick={() => setZoomScreenshot(null)}
          className={`${LIQUID_MODAL_BACKDROP} z-[90]`}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`${LIQUID_MODAL_SHELL} max-w-4xl`}
          >
            <div className="px-4 py-3 border-b border-white/[0.12] flex items-center justify-between text-xs text-white/92">
              <span>{zoomScreenshot.caption}</span>
              <button
                type="button"
                onClick={() => setZoomScreenshot(null)}
                aria-label="Yopish"
                className="p-1 text-white/75 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>
            <img
              src={`data:${zoomScreenshot.mimeType};base64,${zoomScreenshot.data}`}
              alt={zoomScreenshot.caption}
              className="w-full max-h-[80vh] object-contain bg-black"
            />
          </div>
        </div>
      )}
    </section>
  );
}
