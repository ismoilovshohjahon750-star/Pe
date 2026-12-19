import type { WebSocket } from 'ws';
import {
  createInitialRealAgentStatus,
  createReconnectingAgentStatus,
  REAL_AGENT_RECONNECT_GRACE_MS,
  type ExecutionTarget,
  type RealAgentAudioChunk,
  type RealAgentFrame,
  type RealAgentStatus,
} from '../desktop/bridge.ts';

type StatusListener = (status: RealAgentStatus) => void;
type FrameListener = (frame: RealAgentFrame) => void;
type TargetListener = (target: ExecutionTarget) => void;
type AudioListener = (chunk: RealAgentAudioChunk) => void;

class RealWin10Bridge {
  private agentSocket: WebSocket | null = null;
  private status: RealAgentStatus = createInitialRealAgentStatus();
  private latestFrame: RealAgentFrame | null = null;
  private target: ExecutionTarget = 'linux';
  private frameTimes: number[] = [];
  private disconnectGraceTimer: ReturnType<typeof setTimeout> | null = null;
  private manualDisconnectBlocked = false;
  private audioWantStreaming = false;
  private audioMutePcSpeaker = true;

  private pending = new Map<
    string,
    { resolve: (data: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();

  private statusListeners = new Set<StatusListener>();
  private frameListeners = new Set<FrameListener>();
  private targetListeners = new Set<TargetListener>();
  private audioListeners = new Set<AudioListener>();

  getStatus(): RealAgentStatus {
    return this.status;
  }

  getLatestFrame(): RealAgentFrame | null {
    return this.latestFrame;
  }

  getExecutionTarget(): ExecutionTarget {
    return this.target;
  }

  setExecutionTarget(next: ExecutionTarget): ExecutionTarget {
    this.target = next;
    for (const fn of this.targetListeners) fn(this.target);
    return this.target;
  }

  allowReconnect(): void {
    this.manualDisconnectBlocked = false;
  }

  isManuallyDisconnected(): boolean {
    return this.manualDisconnectBlocked;
  }

  onStatus(fn: StatusListener): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  onFrame(fn: FrameListener): () => void {
    this.frameListeners.add(fn);
    return () => this.frameListeners.delete(fn);
  }

  onTarget(fn: TargetListener): () => void {
    this.targetListeners.add(fn);
    return () => this.targetListeners.delete(fn);
  }

  onAudio(fn: AudioListener): () => void {
    this.audioListeners.add(fn);
    return () => this.audioListeners.delete(fn);
  }

  async setAudioDesiredState(enabled: boolean, mutePcSpeaker: boolean): Promise<void> {
    this.audioWantStreaming = enabled;
    this.audioMutePcSpeaker = mutePcSpeaker;
    await this.syncAudioStreamingToAgent();
  }

  private async syncAudioStreamingToAgent(): Promise<void> {
    if (!this.agentSocket || !this.status.connected) return;
    if (this.status.deviceType === 'phone') return;
    try {
      const res = await this.executeOnAgent('audio_stream', {
        enabled: this.audioWantStreaming,
        mutePcSpeaker: this.audioMutePcSpeaker,
      });
      if (res && typeof res === 'object') {
        const info = res as Record<string, unknown>;
        this.status = {
          ...this.status,
          audioReady: typeof info.audioReady === 'boolean' ? info.audioReady : this.status.audioReady,
          audioStreaming: typeof info.audioStreaming === 'boolean' ? info.audioStreaming : this.audioWantStreaming,
          speakerMuted: typeof info.speakerMuted === 'boolean' ? info.speakerMuted : false,
          audioDevice: typeof info.audioDevice === 'string' ? info.audioDevice : this.status.audioDevice ?? null,
          audioError: typeof info.audioError === 'string' ? info.audioError : null,
        };
        this.emitStatus();
      }
    } catch (err) {
      if (this.audioWantStreaming) {
        this.status = {
          ...this.status,
          audioStreaming: false,
          audioError: err instanceof Error ? err.message : 'Audio oqimi qo‘llab-quvvatlanmaydi',
        };
        this.emitStatus();
      }
    }
  }

  private emitStatus() {
    for (const fn of this.statusListeners) fn(this.status);
  }

  private clearGraceTimer() {
    if (this.disconnectGraceTimer) {
      clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
    }
  }

  attachAgent(ws: WebSocket): void {
    this.manualDisconnectBlocked = false;
    this.clearGraceTimer();
    const previousSocket = this.agentSocket;
    this.agentSocket = ws;
    if (previousSocket && previousSocket !== ws) {
      try {
        previousSocket.close();
      } catch {
        // ignore
      }
    }
    this.status = {
      ...this.status,
      connected: true,
      reconnecting: false,
      connectedAt: this.status.connectedAt || new Date().toISOString(),
    };
    this.emitStatus();
    this.setExecutionTarget('real-win10');

    ws.on('error', () => {
      // Prevent unhandled socket errors from crashing the server process
    });

    ws.on('message', (raw) => {
      if (this.agentSocket !== ws) return;
      try {
        const msg = JSON.parse(String(raw)) as Record<string, unknown>;
        if (msg.type === 'agent:hello') {
          const devType = msg.deviceType === 'phone' ? 'phone' : 'pc';
          this.status = {
            ...this.status,
            connected: true,
            reconnecting: false,
            deviceType: devType,
            hostname: String(msg.hostname || (devType === 'phone' ? 'Android Phone' : 'WIN10-PRO')),
            osVersion: String(msg.osVersion || (devType === 'phone' ? 'Android' : 'Microsoft Windows 10 Pro')),
            username: String(msg.username || 'User'),
            screenWidth: Number(msg.screenWidth || (devType === 'phone' ? 1080 : 1920)),
            screenHeight: Number(msg.screenHeight || (devType === 'phone' ? 2400 : 1080)),
            instagramAutoSkip:
              msg.instagramAutoSkip && typeof msg.instagramAutoSkip === 'object'
                ? (msg.instagramAutoSkip as RealAgentStatus['instagramAutoSkip'])
                : this.status.instagramAutoSkip,
            audioReady: typeof msg.audioReady === 'boolean' ? msg.audioReady : devType === 'pc',
            audioStreaming: false,
            speakerMuted: typeof msg.speakerMuted === 'boolean' ? msg.speakerMuted : false,
            audioDevice: typeof msg.audioDevice === 'string' ? msg.audioDevice : null,
            audioError: null,
          };
          this.emitStatus();
          if (devType !== 'phone' && this.audioWantStreaming) {
            void this.syncAudioStreamingToAgent();
          }
        } else if (msg.type === 'agent:audio') {
          if (typeof msg.data === 'string' && msg.data.length > 0 && this.audioListeners.size > 0) {
            const chunk: RealAgentAudioChunk = {
              data: msg.data,
              sampleRate: Number(msg.sampleRate || 24000),
              channels: Number(msg.channels || 1),
              timestamp: Number(msg.timestamp || Date.now()),
            };
            for (const fn of this.audioListeners) fn(chunk);
          }
        } else if (msg.type === 'agent:audio_status') {
          this.status = {
            ...this.status,
            audioReady: typeof msg.audioReady === 'boolean' ? msg.audioReady : this.status.audioReady,
            audioStreaming: typeof msg.audioStreaming === 'boolean' ? msg.audioStreaming : this.status.audioStreaming,
            speakerMuted: typeof msg.speakerMuted === 'boolean' ? msg.speakerMuted : this.status.speakerMuted,
            audioDevice: typeof msg.audioDevice === 'string' ? msg.audioDevice : this.status.audioDevice ?? null,
            audioError: typeof msg.audioError === 'string' ? msg.audioError : null,
          };
          this.emitStatus();
        } else if (msg.type === 'agent:instagram_status') {
          const ig = msg.instagramAutoSkip && typeof msg.instagramAutoSkip === 'object'
            ? (msg.instagramAutoSkip as RealAgentStatus['instagramAutoSkip'])
            : (msg.state as RealAgentStatus['instagramAutoSkip']);
          if (ig) {
            this.status = {
              ...this.status,
              deviceType: 'phone',
              instagramAutoSkip: ig,
            };
            this.emitStatus();
          }
        } else if (msg.type === 'agent:frame') {
          const now = Date.now();
          this.frameTimes = [...this.frameTimes.filter((t) => now - t < 2000), now];
          const fps = Math.round((this.frameTimes.length / 2) * 10) / 10;
          const locked = typeof msg.locked === 'boolean' ? msg.locked : Boolean(this.status.locked);
          const desktopName =
            typeof msg.desktopName === 'string'
              ? msg.desktopName
              : typeof msg.desktop === 'string'
                ? msg.desktop
                : this.status.desktopName ?? null;
          const lockChanged = locked !== Boolean(this.status.locked) || desktopName !== (this.status.desktopName ?? null);
          const wasReconnecting = Boolean(this.status.reconnecting);
          const width = Number(msg.width || this.status.screenWidth);
          const height = Number(msg.height || this.status.screenHeight);
          const screenWidth = Number(msg.screenWidth || this.status.screenWidth || width);
          const screenHeight = Number(msg.screenHeight || this.status.screenHeight || height);
          const frame: RealAgentFrame = {
            mimeType: String(msg.mimeType || 'image/jpeg'),
            width,
            height,
            data: String(msg.data || ''),
            cursorX: Number(msg.cursorX || 0),
            cursorY: Number(msg.cursorY || 0),
            timestamp: now,
            locked,
            desktopName,
          };
          this.latestFrame = frame;
          this.status = {
            ...this.status,
            reconnecting: false,
            locked,
            desktopName,
            screenWidth,
            screenHeight,
            lastFrameAt: now,
            fps,
          };
          if (lockChanged || wasReconnecting) {
            this.emitStatus();
          }
          for (const fn of this.frameListeners) fn(frame);
          this.notifyFrameWaiters();
        } else if (msg.type === 'agent:result') {
          const requestId = String(msg.requestId || '');
          const waiter = this.pending.get(requestId);
          if (waiter) {
            clearTimeout(waiter.timer);
            this.pending.delete(requestId);
            if (msg.ok) {
              waiter.resolve(msg.data);
            } else {
              waiter.reject(new Error(String(msg.error || 'Real Windows agent command failed')));
            }
          }
        }
      } catch {
        // ignore malformed frames
      }
    });

    ws.on('close', () => {
      if (this.agentSocket === ws) {
        this.agentSocket = null;
        for (const [reqId, waiter] of this.pending.entries()) {
          clearTimeout(waiter.timer);
          waiter.reject(new Error('Real Windows 10 Pro agent reconnecting'));
          this.pending.delete(reqId);
        }
        this.status = createReconnectingAgentStatus(this.status);
        this.emitStatus();
        this.notifyFrameWaiters();
        this.clearGraceTimer();
        this.disconnectGraceTimer = setTimeout(() => {
          this.disconnectGraceTimer = null;
          if (!this.agentSocket) {
            this.latestFrame = null;
            this.status = createInitialRealAgentStatus();
            this.emitStatus();
            this.setExecutionTarget('linux');
            this.notifyFrameWaiters();
          }
        }, REAL_AGENT_RECONNECT_GRACE_MS);
        this.disconnectGraceTimer.unref?.();
      }
    });
  }

  async disconnectAgent(): Promise<{ disconnected: boolean; hadAgent: boolean; requireBatRestart: boolean }> {
    this.clearGraceTimer();
    const socket = this.agentSocket;
    const hadAgent = Boolean(socket || this.status.connected || this.status.reconnecting);

    if (socket && socket.readyState === 1 /* WebSocket.OPEN */) {
      const requestId = `disconnect-${Date.now().toString(36)}`;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.pending.delete(requestId);
          resolve();
        }, 1200);
        this.pending.set(requestId, {
          resolve: () => {
            clearTimeout(timer);
            resolve();
          },
          reject: () => {
            clearTimeout(timer);
            resolve();
          },
          timer,
        });
        try {
          socket.send(
            JSON.stringify({
              type: 'cmd:exec',
              requestId,
              tool: 'agent_disconnect',
              args: {},
            }),
          );
        } catch {
          clearTimeout(timer);
          this.pending.delete(requestId);
          resolve();
        }
      });
    }

    // Always require re-running .bat / downloading agent before reconnecting after manual disconnect
    this.manualDisconnectBlocked = hadAgent;

    this.agentSocket = null;
    for (const [reqId, waiter] of this.pending.entries()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Real Windows PC disconnected by user'));
      this.pending.delete(reqId);
    }

    if (socket) {
      try {
        socket.close(1000, 'Disconnected by user');
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          if (socket.readyState !== 3 /* WebSocket.CLOSED */) {
            socket.terminate();
          }
        } catch {
          // ignore
        }
      }, 250).unref?.();
    }

    this.frameTimes = [];
    this.latestFrame = null;
    this.status = createInitialRealAgentStatus();
    this.emitStatus();
    this.setExecutionTarget('linux');
    this.notifyFrameWaiters();

    return {
      disconnected: true,
      hadAgent,
      requireBatRestart: true,
    };
  }

  private frameWaiters = new Set<() => void>();

  waitForFreshFrame(afterTimestamp: number, timeoutMs = 700): Promise<RealAgentFrame | null> {
    if (this.latestFrame && this.latestFrame.timestamp > afterTimestamp) {
      return Promise.resolve(this.latestFrame);
    }
    if (!this.status.connected || this.status.reconnecting) {
      return Promise.resolve(this.latestFrame);
    }
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        this.frameWaiters.delete(check);
        clearTimeout(timer);
        resolve(this.latestFrame);
      };
      const check = () => {
        if (
          !this.status.connected ||
          this.status.reconnecting ||
          (this.latestFrame && this.latestFrame.timestamp > afterTimestamp)
        ) {
          finish();
        }
      };
      const timer = setTimeout(finish, timeoutMs);
      this.frameWaiters.add(check);
    });
  }

  private notifyFrameWaiters() {
    for (const check of Array.from(this.frameWaiters)) {
      check();
    }
  }

  async executeOnAgent(tool: string, args: Record<string, unknown>): Promise<unknown> {
    const socket = this.agentSocket;
    if (!socket || !this.status.connected || socket.readyState !== 1 /* WebSocket.OPEN */) {
      if (this.status.reconnecting) {
        throw new Error('Real Windows 10 Pro agent is reconnecting, please retry in a moment');
      }
      throw new Error('Real Windows 10 Pro agent is not connected');
    }
    const isShellTool = tool === 'run_powershell' || tool === 'run_bash';
    const requestedTimeout = Number(args.timeoutMs || 0);
    const timeoutMs = isShellTool
      ? Math.max(30000, Math.min(125000, requestedTimeout > 0 ? requestedTimeout + 5000 : 90000))
      : 25000;
    const requestId = `cmd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Timeout waiting for real Windows 10 agent on ${tool}`));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      try {
        socket.send(
          JSON.stringify({
            type: 'cmd:exec',
            requestId,
            tool,
            args,
          }),
        );
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }
}

export const realWin10Bridge = new RealWin10Bridge();
