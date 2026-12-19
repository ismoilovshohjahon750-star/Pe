import { exec, execFile, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  buildNonInteractiveAptInstallCmd,
  createInitialLinuxStatus,
  shouldBroadcastFrame,
  type LinuxDesktopStatus,
  type RealAgentFrame,
  type RemoteScreenRegion,
} from '../desktop/bridge.ts';
import type { AppId } from '../desktop/types.ts';
import { isS16LeChunkSilent } from '../utils/remoteAudio.ts';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

const DISPLAY = ':99';
const SCREEN_W = 1280;
const SCREEN_H = 720;
const DESKTOP_BG_HEX = '#000000';
const JPEG_SOI = Buffer.from([0xff, 0xd8]);
const JPEG_EOI = Buffer.from([0xff, 0xd9]);
const FRAME_KEEPALIVE_MS = 6000;
const FFMPEG_IDLE_GRACE_MS = 15000;
const LIGHTWEIGHT_CHROMIUM_FLAGS = [
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--disable-software-rasterizer',
  '--renderer-process-limit=2',
  '--disable-extensions',
  '--disable-sync',
  '--disable-background-networking',
  '--disable-background-timer-throttling',
  '--disable-default-apps',
  '--no-first-run',
  '--disable-features=TranslateUI,OptimizationHints',
  '--disk-cache-size=33554432',
  '--media-cache-size=16777216',
  '--js-flags=--max-old-space-size=256',
];

type StatusListener = (status: LinuxDesktopStatus) => void;
type FrameListener = (frame: RealAgentFrame) => void;
export interface LinuxAudioChunk {
  sampleRate: number;
  channels: number;
  data: string;
}
type AudioListener = (chunk: LinuxAudioChunk) => void;

class RealLinuxDesktopManager {
  private status: LinuxDesktopStatus = createInitialLinuxStatus();
  private latestFrame: RealAgentFrame | null = null;
  private statusListeners = new Set<StatusListener>();
  private frameListeners = new Set<FrameListener>();
  private audioListeners = new Set<AudioListener>();

  private xvfbProc: ChildProcess | null = null;
  private openboxProc: ChildProcess | null = null;
  private tint2Proc: ChildProcess | null = null;
  private pcmanfmProc: ChildProcess | null = null;
  private ffmpegProc: ChildProcess | null = null;
  private pulseProc: ChildProcess | null = null;
  private parecProc: ChildProcess | null = null;
  private pacatProc: ChildProcess | null = null;
  private audioReady = false;
  private speakerSubscribers = 0;
  private micActiveClients = 0;
  private micBackpressure = false;
  private viewerCount = 0;
  private ffmpegIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private frameTimes: number[] = [];
  private lastBroadcastJpeg: Buffer | null = null;
  private lastBroadcastAt = 0;
  private lastCapturedAt = 0;
  private cachedScreenRegions: RemoteScreenRegion[] = [];
  private lastRegionsAt = 0;
  private regionsRefreshing = false;
  private startingPromise: Promise<LinuxDesktopStatus> | null = null;
  private installCorePromise: Promise<boolean> | null = null;
  private installChromiumPromise: Promise<boolean> | null = null;
  private installZorinPromise: Promise<boolean> | null = null;
  private installPulsePromise: Promise<boolean> | null = null;
  private aptQueue: Promise<unknown> = Promise.resolve();

  getStatus(): LinuxDesktopStatus {
    return this.status;
  }

  getLatestFrame(): RealAgentFrame | null {
    return this.latestFrame;
  }

  onStatus(fn: StatusListener): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  onFrame(fn: FrameListener): () => void {
    this.frameListeners.add(fn);
    return () => this.frameListeners.delete(fn);
  }

  onAudio(fn: AudioListener): () => void {
    this.audioListeners.add(fn);
    return () => this.audioListeners.delete(fn);
  }

  private emitStatus() {
    for (const fn of this.statusListeners) fn(this.status);
  }

  setViewerCount(count: number): void {
    const nextCount = Math.max(0, Math.floor(count));
    this.viewerCount = nextCount;

    if (nextCount > 0) {
      if (this.ffmpegIdleTimer) {
        clearTimeout(this.ffmpegIdleTimer);
        this.ffmpegIdleTimer = null;
      }
      if (this.status.running && !this.ffmpegProc) {
        this.startFfmpegGrabber();
      }
      if (this.status.running) {
        void this.refreshScreenRegions(true);
      }
      return;
    }

    if (this.ffmpegIdleTimer) {
      clearTimeout(this.ffmpegIdleTimer);
    }
    this.ffmpegIdleTimer = setTimeout(() => {
      this.ffmpegIdleTimer = null;
      if (this.viewerCount === 0 && this.ffmpegProc) {
        const proc = this.ffmpegProc;
        this.ffmpegProc = null;
        this.frameTimes = [];
        try {
          proc.kill('SIGTERM');
        } catch {
          // ignore
        }
        if (this.status.fps !== 0) {
          this.status = { ...this.status, fps: 0 };
          this.emitStatus();
        }
      }
    }, FFMPEG_IDLE_GRACE_MS);
    this.ffmpegIdleTimer.unref?.();
  }

  private async refreshScreenRegions(force = false): Promise<void> {
    if (!this.status.running) return;
    if (!force && this.viewerCount === 0) return;
    const now = Date.now();
    if (!force && now - this.lastRegionsAt < 800) return;
    if (this.regionsRefreshing) return;
    this.regionsRefreshing = true;
    this.lastRegionsAt = now;

    const env = this.env();
    try {
      const regions: RemoteScreenRegion[] = [];

      // 1. Check override-redirect Rofi Zorin Start Menu search bar (top 58px is text input, list below is not)
      try {
        const { stdout: rofiOut } = await execFileAsync(
          'xdotool',
          ['search', '--onlyvisible', '--class', 'rofi'],
          { env },
        );
        const rofiIds = rofiOut
          .split(/\s+/)
          .map((s) => s.trim())
          .filter(Boolean);
        for (const wid of rofiIds.slice(-1)) {
          const { stdout: geom } = await execFileAsync('xwininfo', ['-id', wid], { env });
          if (!geom.includes('Map State: IsViewable')) continue;
          const x = Number(geom.match(/Absolute upper-left X:\s+(-?\d+)/)?.[1] ?? NaN);
          const y = Number(geom.match(/Absolute upper-left Y:\s+(-?\d+)/)?.[1] ?? NaN);
          const w = Number(geom.match(/Width:\s+(\d+)/)?.[1] ?? NaN);
          const h = Number(geom.match(/Height:\s+(\d+)/)?.[1] ?? NaN);
          if ([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0) {
            const searchH = Math.min(58, h);
            regions.push({ x, y, width: w, height: searchH, textInput: true });
            if (h > searchH) {
              regions.push({ x, y: y + searchH, width: w, height: h - searchH, textInput: false });
            }
          }
        }
      } catch {
        // rofi not currently open
      }

      // 2. Walk _NET_CLIENT_LIST_STACKING top-to-bottom (Painter's order)
      const { stdout: stackOut } = await execFileAsync(
        'xprop',
        ['-root', '_NET_CLIENT_LIST_STACKING'],
        { env },
      );
      const hexIds = (stackOut.split('#')[1] || '')
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter((s) => /^0x[0-9a-fA-F]+$/.test(s) && s !== '0x0')
        .reverse();

      const perWindow = await Promise.all(
        hexIds.map(async (hexId) => {
          try {
            const [propsRes, geomRes] = await Promise.all([
              execFileAsync(
                'xprop',
                ['-id', hexId, 'WM_CLASS', '_NET_WM_STATE', '_NET_WM_WINDOW_TYPE'],
                { env },
              ),
              execFileAsync('xwininfo', ['-id', hexId], { env }),
            ]);
            return { props: propsRes.stdout, geom: geomRes.stdout };
          } catch {
            return null;
          }
        }),
      );

      for (const item of perWindow) {
        if (!item) continue;
        const { props, geom } = item;
        if (props.includes('_NET_WM_WINDOW_TYPE_DESKTOP')) continue;
        if (props.includes('_NET_WM_STATE_HIDDEN')) continue;
        if (!geom.includes('Map State: IsViewable')) continue;

        const x = Number(geom.match(/Absolute upper-left X:\s+(-?\d+)/)?.[1] ?? NaN);
        const y = Number(geom.match(/Absolute upper-left Y:\s+(-?\d+)/)?.[1] ?? NaN);
        const w = Number(geom.match(/Width:\s+(\d+)/)?.[1] ?? NaN);
        const h = Number(geom.match(/Height:\s+(\d+)/)?.[1] ?? NaN);
        if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) continue;

        const cls = props.toLowerCase();
        const isDock = props.includes('_NET_WM_WINDOW_TYPE_DOCK');
        const isTerminal =
          cls.includes('xfce4-terminal') ||
          cls.includes('lxterminal') ||
          cls.includes('"xterm"') ||
          cls.includes('gnome-terminal') ||
          cls.includes('alacritty');
        const isEditor =
          cls.includes('mousepad') ||
          cls.includes('leafpad') ||
          cls.includes('gedit') ||
          cls.includes('pluma');

        // Include Openbox titlebar guard above non-dock windows so clicking titlebar/close never triggers keyboard
        if (!isDock) {
          const titleY = Math.max(0, y - 28);
          const titleH = y - titleY;
          if (titleH > 0) {
            regions.push({
              x: Math.max(0, x - 2),
              y: titleY,
              width: w + 4,
              height: titleH,
              textInput: false,
            });
          }
        }

        if (isTerminal) {
          regions.push({ x, y, width: w, height: h, textInput: true });
        } else if (isEditor) {
          const menuH = Math.min(44, h);
          regions.push({ x, y, width: w, height: menuH, textInput: false });
          if (h > menuH) {
            regions.push({ x, y: y + menuH, width: w, height: h - menuH, textInput: true });
          }
        } else {
          regions.push({ x, y, width: w, height: h, textInput: false });
        }
      }

      this.cachedScreenRegions = regions;
    } catch {
      // keep previous regions on transient X11 errors
    } finally {
      this.regionsRefreshing = false;
    }
  }

  private emitFrame(jpeg: Buffer, force = false): RealAgentFrame {
    const now = Date.now();
    this.lastCapturedAt = now;
    if (this.viewerCount > 0 && (force || now - this.lastRegionsAt >= 800)) {
      void this.refreshScreenRegions(false);
    }

    const shouldEmit =
      force ||
      !this.latestFrame ||
      shouldBroadcastFrame(this.lastBroadcastJpeg, jpeg, now - this.lastBroadcastAt, FRAME_KEEPALIVE_MS);

    if (!shouldEmit && this.latestFrame) {
      return this.latestFrame;
    }

    const frame: RealAgentFrame = {
      mimeType: 'image/jpeg',
      width: SCREEN_W,
      height: SCREEN_H,
      data: jpeg.toString('base64'),
      cursorX: 0,
      cursorY: 0,
      timestamp: now,
      screenRegions: this.cachedScreenRegions,
    };
    this.latestFrame = frame;
    this.lastBroadcastJpeg = Buffer.from(jpeg);
    this.lastBroadcastAt = now;
    for (const fn of this.frameListeners) fn(frame);
    return frame;
  }

  private async pushLiveFrame(delayMs = 80): Promise<void> {
    try {
      if (delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
      const tmpSnap = '/tmp/claude_x11_snap.jpg';
      await Promise.all([
        execFileAsync('scrot', ['-o', '-q', '75', tmpSnap], { env: this.env() }),
        this.refreshScreenRegions(true),
      ]);
      const buf = fs.readFileSync(tmpSnap);
      this.emitFrame(buf, true);
    } catch {
      // ignore transient scrot errors
    }
  }

  private async waitForWindowChange(prevIds: Set<string>, timeoutMs = 1200): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    await new Promise((r) => setTimeout(r, 250));
    while (Date.now() < deadline) {
      const current = await this.listWindows();
      if (current.some((w) => !prevIds.has(w.windowId))) {
        await new Promise((r) => setTimeout(r, 120));
        return;
      }
      await new Promise((r) => setTimeout(r, 140));
    }
  }

  private env() {
    return {
      ...process.env,
      DISPLAY,
      HOME: '/root',
      XDG_RUNTIME_DIR: '/tmp/xdg-runtime-root',
      XDG_DATA_DIRS: '/root/.local/share:/usr/local/share:/usr/share',
      GTK_THEME: fs.existsSync('/usr/share/themes/Arc-Dark') ? 'Arc-Dark' : 'Adwaita:dark',
      PULSE_SERVER: 'unix:/tmp/xdg-runtime-root/pulse/native',
      PULSE_SINK: 'zorin_speaker',
      PULSE_SOURCE: 'zorin_mic',
    };
  }

  private spawnSafe(cmd: string, args: string[], opts: SpawnOptions): ChildProcess {
    const child = spawn(cmd, args, opts);
    child.on('error', (err) => {
      console.error(`[Linux X11] Spawn error (${cmd}):`, (err as Error).message);
    });
    return child;
  }

  private async hasBinary(name: string): Promise<boolean> {
    try {
      await execFileAsync('which', [name], { env: process.env });
      return true;
    } catch {
      return false;
    }
  }

  private runShellNoStdin(
    command: string,
    timeoutMs = 240000,
    customEnv?: NodeJS.ProcessEnv,
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    return new Promise((resolve, reject) => {
      const child = spawn('bash', ['-lc', command], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: customEnv ?? {
          ...process.env,
          DEBIAN_FRONTEND: 'noninteractive',
          DEBCONF_NONINTERACTIVE_SEEN: 'true',
          NEEDRESTART_MODE: 'a',
          UCF_FORCE_CONFFOLD: '1',
        },
      });

      const maxTail = 16384;
      let stdout = '';
      let stderr = '';
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 2000).unref();
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout = (stdout + chunk.toString('utf8')).slice(-maxTail);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-maxTail);
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (timedOut) {
          reject(new Error(`Command timed out after ${timeoutMs}ms: ${stderr.slice(-400)}`));
          return;
        }
        const exitCode = typeof code === 'number' ? code : 1;
        if (exitCode !== 0) {
          reject(new Error(stderr.trim() || stdout.trim() || `Exit code ${exitCode}`));
          return;
        }
        resolve({ stdout, stderr, exitCode: 0 });
      });
    });
  }

  private enqueueApt<T>(task: () => Promise<T>): Promise<T> {
    const run = this.aptQueue.then(task, task);
    this.aptQueue = run.catch(() => {});
    return run;
  }

  private async hasCoreDesktopBinaries(): Promise<boolean> {
    const required = ['Xvfb', 'openbox', 'xdotool', 'scrot', 'xdpyinfo', 'xsetroot', 'ffmpeg'];
    const checks = await Promise.all(required.map((bin) => this.hasBinary(bin)));
    return checks.every(Boolean);
  }

  async checkInstalled(): Promise<boolean> {
    if (await this.hasCoreDesktopBinaries()) {
      this.status = { ...this.status, available: true, error: null };
      return true;
    }

    if (this.installCorePromise) {
      return this.installCorePromise;
    }

    this.installCorePromise = this.enqueueApt(async () => {
      try {
        if (await this.hasCoreDesktopBinaries()) {
          this.status = { ...this.status, available: true, error: null };
          return true;
        }

        const hasFfmpeg = await this.hasBinary('ffmpeg');
        const corePackages = [
          'xvfb',
          'openbox',
          'tint2',
          'pcmanfm',
          'xfce4-terminal',
          'mousepad',
          'galculator',
          'xdotool',
          'scrot',
          'dbus-x11',
          'x11-utils',
          'x11-xserver-utils',
          'fonts-dejavu-core',
          ...(hasFfmpeg ? [] : ['ffmpeg']),
        ];

        console.log('X11 core binaries not found. Installing fast Debian desktop packages...');
        await this.runShellNoStdin(buildNonInteractiveAptInstallCmd(corePackages), 240000);

        if (!(await this.hasCoreDesktopBinaries())) {
          throw new Error('Required X11 binaries (Xvfb, openbox, xdotool, scrot, ffmpeg) still missing after install.');
        }

        this.status = { ...this.status, available: true, error: null };
        this.emitStatus();
        console.log('Successfully installed X11 core desktop packages!');
        return true;
      } catch (installErr) {
        this.status = {
          ...this.status,
          available: false,
          running: false,
          error: `X11 paketlarini o‘rnatib bo‘lmadi: ${(installErr as Error).message.slice(0, 320)}`,
        };
        this.emitStatus();
        return false;
      } finally {
        this.installCorePromise = null;
      }
    });

    return this.installCorePromise;
  }

  private async findChromiumBinary(): Promise<string | null> {
    for (const candidate of ['chromium', 'chromium-browser', 'google-chrome']) {
      if (await this.hasBinary(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  private async ensureChromiumInstalled(): Promise<boolean> {
    if (await this.findChromiumBinary()) return true;
    if (this.installChromiumPromise) return this.installChromiumPromise;

    this.installChromiumPromise = this.enqueueApt(async () => {
      try {
        if (await this.findChromiumBinary()) return true;
        console.log('Installing Chromium + Adwaita icons in background...');
        await this.runShellNoStdin(
          buildNonInteractiveAptInstallCmd(['chromium', 'adwaita-icon-theme']),
          300000,
        );
        const found = await this.findChromiumBinary();
        if (found) {
          console.log(`Background Chromium install finished (${found}).`);
          return true;
        }
        return false;
      } catch (err) {
        console.warn('Background Chromium install skipped/failed:', (err as Error).message.slice(0, 200));
        return false;
      } finally {
        this.installChromiumPromise = null;
      }
    });

    return this.installChromiumPromise;
  }

  private async ensureZorinThemeInstalled(): Promise<boolean> {
    const hasPapirus = fs.existsSync('/usr/share/icons/Papirus-Dark');
    const hasArc = fs.existsSync('/usr/share/themes/Arc-Dark');
    const hasRofi = await this.hasBinary('rofi');
    if (hasPapirus && hasArc && hasRofi) return true;
    if (this.installZorinPromise) return this.installZorinPromise;

    this.installZorinPromise = this.enqueueApt(async () => {
      try {
        const missing: string[] = [];
        if (!fs.existsSync('/usr/share/icons/Papirus-Dark')) missing.push('papirus-icon-theme');
        if (!fs.existsSync('/usr/share/themes/Arc-Dark')) missing.push('arc-theme');
        if (!(await this.hasBinary('rofi'))) missing.push('rofi');
        if (missing.length === 0) return true;

        console.log('Installing Zorin OS lightweight theme packages in background:', missing.join(', '));
        await this.runShellNoStdin(buildNonInteractiveAptInstallCmd(missing), 240000);
        this.prepareDesktopConfigs();
        await execFileAsync('openbox', ['--reconfigure'], { env: this.env() }).catch(() => {});
        return true;
      } catch (err) {
        console.warn('Background Zorin theme install skipped:', (err as Error).message.slice(0, 180));
        return false;
      } finally {
        this.installZorinPromise = null;
      }
    });

    return this.installZorinPromise;
  }

  private async ensurePulseAudioInstalled(): Promise<boolean> {
    if ((await this.hasBinary('pulseaudio')) && (await this.hasBinary('pactl'))) {
      return true;
    }
    if (this.installPulsePromise) return this.installPulsePromise;

    this.installPulsePromise = this.enqueueApt(async () => {
      try {
        if ((await this.hasBinary('pulseaudio')) && (await this.hasBinary('pactl'))) {
          return true;
        }
        console.log('Installing PulseAudio virtual speaker/mic packages in background...');
        await this.runShellNoStdin(
          buildNonInteractiveAptInstallCmd(['pulseaudio', 'pulseaudio-utils']),
          240000,
        );
        if (this.status.running && !this.audioReady) {
          await this.startPulseAudio();
        }
        return this.audioReady;
      } catch (err) {
        console.warn('Background PulseAudio install skipped:', (err as Error).message.slice(0, 180));
        return false;
      } finally {
        this.installPulsePromise = null;
      }
    });

    return this.installPulsePromise;
  }

  private async startPulseAudio(): Promise<boolean> {
    if (!(await this.hasBinary('pulseaudio')) || !(await this.hasBinary('pactl'))) {
      void this.ensurePulseAudioInstalled();
      return false;
    }

    const env = this.env();
    // Reuse existing PulseAudio socket if already healthy
    try {
      await execFileAsync('pactl', ['info'], { env });
      await execFileAsync('pactl', ['set-default-sink', 'zorin_speaker'], { env }).catch(() => {});
      await execFileAsync('pactl', ['set-default-source', 'zorin_mic'], { env }).catch(() => {});
      this.audioReady = true;
      this.status = { ...this.status, audioReady: true };
      this.emitStatus();
      return true;
    } catch {
      // start fresh pulseaudio instance
    }

    if (this.pulseProc) {
      this.pulseProc.kill('SIGTERM');
      this.pulseProc = null;
    }
    try {
      fs.rmSync('/tmp/xdg-runtime-root/pulse', { recursive: true, force: true });
    } catch {
      // ignore
    }

    let exitedEarly = false;
    this.pulseProc = this.spawnSafe(
      'pulseaudio',
      [
        '--daemonize=no',
        '--exit-idle-time=-1',
        '--disallow-exit',
        '--disable-shm=yes',
        '--no-cpu-limit',
        '--use-pid-file=no',
        '--log-level=error',
        '-n',
        '-L',
        'module-native-protocol-unix auth-anonymous=1 socket=/tmp/xdg-runtime-root/pulse/native',
        '-L',
        'module-null-sink sink_name=zorin_speaker sink_properties=device.description=Zorin_Speaker',
        '-L',
        'module-null-sink sink_name=zorin_mic_sink sink_properties=device.description=Zorin_Mic_Sink',
        '-L',
        'module-virtual-source master=zorin_mic_sink.monitor source_name=zorin_mic source_properties=device.description=Zorin_Microphone',
        '-L',
        'module-always-sink',
      ],
      { env, stdio: 'ignore' },
    );
    this.pulseProc.once('exit', () => {
      exitedEarly = true;
      this.audioReady = false;
      this.status = {
        ...this.status,
        audioReady: false,
        speakerStreaming: false,
        micStreaming: false,
      };
      this.emitStatus();
    });

    for (let i = 0; i < 20; i++) {
      if (exitedEarly) break;
      try {
        await execFileAsync('pactl', ['info'], { env });
        await execFileAsync('pactl', ['set-default-sink', 'zorin_speaker'], { env }).catch(() => {});
        await execFileAsync('pactl', ['set-default-source', 'zorin_mic'], { env }).catch(() => {});
        this.audioReady = true;
        this.status = { ...this.status, audioReady: true };
        this.emitStatus();
        if (this.speakerSubscribers > 0) this.startSpeakerCapture();
        if (this.micActiveClients > 0) this.startMicPlayback();
        return true;
      } catch {
        await new Promise((r) => setTimeout(r, 120));
      }
    }
    return false;
  }

  private startSpeakerCapture(): void {
    if (this.parecProc || !this.audioReady) return;
    const env = this.env();
    const proc = this.spawnSafe(
      'parec',
      [
        '--device=zorin_speaker.monitor',
        '--format=s16le',
        '--rate=24000',
        '--channels=1',
        '--latency-msec=40',
        '--process-time-msec=10',
        '--raw',
      ],
      { env, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    this.parecProc = proc;
    this.status = { ...this.status, speakerStreaming: true };
    this.emitStatus();

    const frameBytes = 1920; // 40ms @ 24kHz mono 16-bit PCM
    let buffer: Buffer = Buffer.alloc(0);
    let wasAudible = false;

    proc.stdout?.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= frameBytes) {
        const frame = buffer.subarray(0, frameBytes);
        buffer = buffer.subarray(frameBytes);
        const silent = isS16LeChunkSilent(frame, 6);
        if (silent && !wasAudible) {
          continue;
        }
        wasAudible = !silent;
        const payload: LinuxAudioChunk = {
          sampleRate: 24000,
          channels: 1,
          data: frame.toString('base64'),
        };
        for (const fn of this.audioListeners) {
          fn(payload);
        }
      }
    });

    proc.on('exit', () => {
      if (this.parecProc === proc) {
        this.parecProc = null;
        this.status = { ...this.status, speakerStreaming: false };
        this.emitStatus();
        if (this.speakerSubscribers > 0 && this.status.running && this.audioReady) {
          setTimeout(() => {
            if (this.speakerSubscribers > 0 && this.audioReady) {
              this.startSpeakerCapture();
            }
          }, 800);
        }
      }
    });
  }

  private stopSpeakerCapture(): void {
    if (this.parecProc) {
      this.parecProc.kill('SIGTERM');
      this.parecProc = null;
    }
    if (this.status.speakerStreaming) {
      this.status = { ...this.status, speakerStreaming: false };
      this.emitStatus();
    }
  }

  private startMicPlayback(): void {
    if (this.pacatProc || !this.audioReady) return;
    const env = this.env();
    const proc = this.spawnSafe(
      'pacat',
      [
        '--playback',
        '--device=zorin_mic_sink',
        '--format=s16le',
        '--rate=16000',
        '--channels=1',
        '--latency-msec=40',
        '--process-time-msec=10',
        '--raw',
      ],
      { env, stdio: ['pipe', 'ignore', 'ignore'] },
    );
    this.pacatProc = proc;
    this.micBackpressure = false;
    proc.stdin?.on('error', () => {
      // Prevent EPIPE from crashing the server when pacat exits mid-stream
      this.micBackpressure = false;
    });
    proc.stdin?.on('drain', () => {
      this.micBackpressure = false;
    });
    proc.on('exit', () => {
      if (this.pacatProc === proc) {
        this.pacatProc = null;
        this.micBackpressure = false;
        if (this.status.micStreaming) {
          this.status = { ...this.status, micStreaming: false };
          this.emitStatus();
        }
      }
    });
    this.status = { ...this.status, micStreaming: true };
    this.emitStatus();
  }

  private stopMicPlayback(): void {
    if (this.pacatProc) {
      try {
        this.pacatProc.stdin?.end();
      } catch {
        // ignore
      }
      this.pacatProc.kill('SIGTERM');
      this.pacatProc = null;
    }
    this.micBackpressure = false;
    if (this.status.micStreaming) {
      this.status = { ...this.status, micStreaming: false };
      this.emitStatus();
    }
  }

  setAudioSubscriptionCounts(speakerCount: number, micCount: number): void {
    this.speakerSubscribers = Math.max(0, speakerCount);
    this.micActiveClients = Math.max(0, micCount);

    if (this.speakerSubscribers > 0) {
      if (this.audioReady) {
        this.startSpeakerCapture();
      } else if (this.status.running) {
        void this.startPulseAudio();
      }
    } else {
      this.stopSpeakerCapture();
    }

    if (this.micActiveClients > 0) {
      if (this.audioReady) {
        this.startMicPlayback();
      } else if (this.status.running) {
        void this.startPulseAudio();
      }
    } else {
      this.stopMicPlayback();
    }
  }

  pushMicAudioBase64(base64Pcm: string): void {
    if (!this.status.running || !this.audioReady || !base64Pcm) return;
    if (!this.pacatProc || !this.pacatProc.stdin || this.pacatProc.stdin.destroyed) {
      this.startMicPlayback();
    }
    const stdin = this.pacatProc?.stdin;
    if (!stdin || stdin.destroyed || this.micBackpressure) return;
    const pcm = Buffer.from(base64Pcm, 'base64');
    if (pcm.length === 0 || pcm.length > 32768) return;
    try {
      const ok = stdin.write(pcm);
      if (!ok) {
        this.micBackpressure = true;
      }
    } catch {
      this.micBackpressure = false;
    }
  }

  private prepareDesktopConfigs(): void {
    fs.mkdirSync('/tmp/xdg-runtime-root', { recursive: true, mode: 0o700 });
    fs.mkdirSync('/root/Desktop', { recursive: true });
    fs.mkdirSync('/root/Projects', { recursive: true });
    fs.mkdirSync('/root/.config/tint2', { recursive: true });
    fs.mkdirSync('/root/.config/openbox', { recursive: true });
    fs.mkdirSync('/root/.config/gtk-3.0', { recursive: true });
    fs.mkdirSync('/root/.config/xfce4/terminal', { recursive: true });
    fs.mkdirSync('/root/.config/rofi', { recursive: true });
    fs.mkdirSync('/root/.config/pulse', { recursive: true });
    fs.mkdirSync('/root/.local/share/applications', { recursive: true });
    fs.mkdirSync('/root/.themes/ZorinDark/openbox-3', { recursive: true });

    fs.writeFileSync(
      '/root/.config/pulse/client.conf',
      [
        'autospawn = no',
        'default-server = unix:/tmp/xdg-runtime-root/pulse/native',
        'enable-shm = no',
      ].join('\n'),
    );
    fs.writeFileSync(
      '/root/.asoundrc',
      ['pcm.!default {', '  type pulse', '}', 'ctl.!default {', '  type pulse', '}'].join('\n'),
    );

    const hasArcDark = fs.existsSync('/usr/share/themes/Arc-Dark');
    const hasPapirusDark = fs.existsSync('/usr/share/icons/Papirus-Dark');
    const gtkTheme = hasArcDark ? 'Arc-Dark' : 'Adwaita';
    const iconTheme = hasPapirusDark ? 'Papirus-Dark' : 'Adwaita';

    const welcomePath = '/root/Desktop/README_Zorin.txt';
    if (!fs.existsSync(welcomePath)) {
      fs.writeFileSync(
        welcomePath,
        [
          'Zorin OS Lite Interface (Debian 12 · Render Optimized)',
          '====================================================',
          '',
          'Display:   :99 (1280x720 X11)',
          'Theme:     ZorinDark Openbox + Arc-Dark GTK + Papirus-Dark Icons',
          'Taskbar:   Tint2 Zorin Bottom Panel + Rofi Start Launcher',
          'Apps:      Chromium, Terminal, Fayllar (PCManFM), Mousepad, Kalkulyator',
        ].join('\n'),
        'utf8',
      );
    }

    const demoJs = '/root/Projects/hello.mjs';
    if (!fs.existsSync(demoJs)) {
      fs.writeFileSync(
        demoJs,
        'import os from "node:os";\nconsole.log("Zorin OS Lite (Render Edition) ready!", os.release(), process.version);\n',
        'utf8',
      );
    }

    const startIconPath = path.resolve(process.cwd(), 'src/assets/images/zorin_start_icon.png');
    const chromiumExec = `chromium ${LIGHTWEIGHT_CHROMIUM_FLAGS.join(' ')}`;

    // Desktop & Start menu app shortcuts
    const shortcuts: Array<{ file: string; name: string; exec: string; icon: string }> = [
      {
        file: 'chromium.desktop',
        name: 'Chromium',
        exec: chromiumExec,
        icon: hasPapirusDark ? 'chromium' : 'web-browser',
      },
      {
        file: 'terminal.desktop',
        name: 'Terminal',
        exec: 'xfce4-terminal',
        icon: 'utilities-terminal',
      },
      {
        file: 'files.desktop',
        name: 'Fayllar',
        exec: 'pcmanfm /root',
        icon: 'system-file-manager',
      },
      {
        file: 'mousepad.desktop',
        name: 'Matn Muharriri',
        exec: 'mousepad',
        icon: 'accessories-text-editor',
      },
      {
        file: 'galculator.desktop',
        name: 'Kalkulyator',
        exec: 'galculator',
        icon: 'accessories-calculator',
      },
    ];

    for (const s of shortcuts) {
      const desktopContent = `[Desktop Entry]\nType=Application\nName=${s.name}\nExec=${s.exec}\nIcon=${s.icon}\nTerminal=false\nCategories=Utility;\n`;
      fs.writeFileSync(path.join('/root/Desktop', s.file), desktopContent, { mode: 0o755 });
      fs.writeFileSync(path.join('/root/.local/share/applications', `zorin-${s.file}`), desktopContent, {
        mode: 0o755,
      });
    }

    fs.writeFileSync(
      '/root/.local/share/applications/zorin-monitor.desktop',
      '[Desktop Entry]\nType=Application\nName=Tizim Monitori\nExec=xfce4-terminal --geometry=88x24+120+80 -e top\nIcon=utilities-system-monitor\nTerminal=false\nCategories=System;\n',
      { mode: 0o755 },
    );

    // Bottom-left Zorin Start button entry (stored outside Desktop)
    fs.writeFileSync(
      '/root/.config/zorin-start.desktop',
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Zorin Menu',
        'Exec=rofi -show drun -theme /root/.config/rofi/zorin-menu.rasi',
        `Icon=${fs.existsSync(startIconPath) ? startIconPath : 'start-here'}`,
        'Terminal=false',
      ].join('\n'),
      { mode: 0o755 },
    );

    // GTK 3 & GTK 2 Dark Theme (Zorin OS style)
    fs.writeFileSync(
      '/root/.config/gtk-3.0/settings.ini',
      [
        '[Settings]',
        `gtk-theme-name=${gtkTheme}`,
        `gtk-icon-theme-name=${iconTheme}`,
        'gtk-font-name=DejaVu Sans 10',
        'gtk-cursor-theme-name=Adwaita',
        'gtk-application-prefer-dark-theme=1',
        'gtk-enable-animations=0',
      ].join('\n'),
    );

    fs.writeFileSync(
      '/root/.gtkrc-2.0',
      [
        `gtk-theme-name="${gtkTheme}"`,
        `gtk-icon-theme-name="${iconTheme}"`,
        'gtk-font-name="DejaVu Sans 10"',
        'gtk-cursor-theme-name="Adwaita"',
      ].join('\n'),
    );

    // XFCE4 Terminal Zorin Dark theme
    fs.writeFileSync(
      '/root/.config/xfce4/terminal/terminalrc',
      [
        '[Configuration]',
        'FontName=DejaVu Sans Mono 10',
        'ColorForeground=#e6edf6',
        'ColorBackground=#070b12',
        'ColorCursor=#15a6f0',
        'ColorSelectionBackground=#1d4ed8',
        'ColorPalette=#0b121e;#f87171;#34d399;#fbbf24;#38bdf8;#a78bfa;#22d3ee;#cbd5e1;#475569;#fca5a5;#6ee7b7;#fde68a;#7dd3fc;#c4b5fd;#67e8f9;#f8fafc',
        'ScrollingBar=TERMINAL_SCROLLBAR_NONE',
        'MiscMenubarDefault=FALSE',
        'MiscAlwaysShowTabs=FALSE',
        'MiscShowUnsafePasteDialog=FALSE',
      ].join('\n'),
    );

    // ZorinDark Openbox Window Decoration Theme
    fs.writeFileSync(
      '/root/.themes/ZorinDark/openbox-3/themerc',
      [
        'border.width: 1',
        'padding.width: 10',
        'padding.height: 7',
        'window.client.padding.width: 0',
        'window.client.padding.height: 0',
        'window.handle.width: 0',
        'window.active.border.color: #1e3a5f',
        'window.inactive.border.color: #162233',
        'window.active.title.bg: flat solid',
        'window.active.title.bg.color: #151e2c',
        'window.active.label.bg: parentrelative',
        'window.active.label.text.color: #f1f5f9',
        'window.active.button.unpressed.bg: parentrelative',
        'window.active.button.unpressed.image.color: #94a3b8',
        'window.active.button.hover.bg: flat solid',
        'window.active.button.hover.bg.color: #1e2d42',
        'window.active.button.hover.image.color: #ffffff',
        'window.active.button.pressed.bg: flat solid',
        'window.active.button.pressed.bg.color: #15a6f0',
        'window.active.button.pressed.image.color: #ffffff',
        'window.active.button.close.hover.bg: flat solid',
        'window.active.button.close.hover.bg.color: #dc2626',
        'window.active.button.close.hover.image.color: #ffffff',
        'window.inactive.title.bg: flat solid',
        'window.inactive.title.bg.color: #0e1520',
        'window.inactive.label.bg: parentrelative',
        'window.inactive.label.text.color: #64748b',
        'window.inactive.button.unpressed.bg: parentrelative',
        'window.inactive.button.unpressed.image.color: #475569',
        'menu.border.width: 1',
        'menu.border.color: #1e3a5f',
        'menu.title.bg: flat solid',
        'menu.title.bg.color: #0f1722',
        'menu.title.text.color: #38bdf8',
        'menu.items.bg: flat solid',
        'menu.items.bg.color: #131d2c',
        'menu.items.text.color: #e2e8f0',
        'menu.items.active.bg: flat solid',
        'menu.items.active.bg.color: #15a6f0',
        'menu.items.active.text.color: #ffffff',
        'window.active.label.text.font: shadow=n:Bold:size=9',
        'window.inactive.label.text.font: shadow=n:size=9',
        'menu.items.font: size=9',
        'osd.bg: flat solid',
        'osd.bg.color: #0f1722',
        'osd.border.width: 1',
        'osd.border.color: #15a6f0',
        'osd.label.text.color: #f8fafc',
      ].join('\n'),
    );

    // Openbox rc.xml with ZorinDark theme, 46px bottom taskbar margin, and Super_L Start Menu keybind
    fs.writeFileSync(
      '/root/.config/openbox/rc.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
<openbox_config xmlns="http://openbox.org/3.4/rc">
  <resistance><strength>10</strength><screen_edge_strength>20</screen_edge_strength></resistance>
  <focus><focusNew>yes</focusNew><followMouse>no</followMouse></focus>
  <placement><policy>Smart</policy><center>yes</center></placement>
  <theme>
    <name>ZorinDark</name>
    <titleLayout>NLIMC</titleLayout>
    <keepBorder>yes</keepBorder>
    <animateIconify>no</animateIconify>
    <font place="ActiveWindow"><name>DejaVu Sans</name><size>9</size><weight>Bold</weight><slant>Normal</slant></font>
    <font place="InactiveWindow"><name>DejaVu Sans</name><size>9</size><weight>Normal</weight><slant>Normal</slant></font>
    <font place="MenuHeader"><name>DejaVu Sans</name><size>9</size><weight>Bold</weight><slant>Normal</slant></font>
    <font place="MenuItem"><name>DejaVu Sans</name><size>9</size><weight>Normal</weight><slant>Normal</slant></font>
  </theme>
  <desktops><number>1</number><firstdesk>1</firstdesk><names><name>Zorin Desktop</name></names></desktops>
  <margins><top>0</top><bottom>46</bottom><left>0</left><right>0</right></margins>
  <keyboard>
    <keybind key="Super_L"><action name="Execute"><command>rofi -show drun -theme /root/.config/rofi/zorin-menu.rasi</command></action></keybind>
    <keybind key="A-space"><action name="Execute"><command>rofi -show drun -theme /root/.config/rofi/zorin-menu.rasi</command></action></keybind>
    <keybind key="A-Tab"><action name="NextWindow"><finalactions><action name="Focus"/><action name="Raise"/><action name="Unshade"/></finalactions></action></keybind>
    <keybind key="A-F4"><action name="Close"/></keybind>
    <keybind key="W-d"><action name="ToggleShowDesktop"/></keybind>
  </keyboard>
  <mouse>
    <context name="Frame">
      <mousebind button="A-Left" action="Press"><action name="Focus"/><action name="Raise"/></mousebind>
      <mousebind button="A-Left" action="Drag"><action name="Move"/></mousebind>
      <mousebind button="A-Right" action="Drag"><action name="Resize"/></mousebind>
    </context>
    <context name="Titlebar">
      <mousebind button="Left" action="Drag"><action name="Move"/></mousebind>
      <mousebind button="Left" action="DoubleClick"><action name="ToggleMaximize"/></mousebind>
    </context>
    <context name="Top"><mousebind button="Left" action="Drag"><action name="Resize"><edge>top</edge></action></mousebind></context>
    <context name="Bottom"><mousebind button="Left" action="Drag"><action name="Resize"><edge>bottom</edge></action></mousebind></context>
    <context name="Left"><mousebind button="Left" action="Drag"><action name="Resize"><edge>left</edge></action></mousebind></context>
    <context name="Right"><mousebind button="Left" action="Drag"><action name="Resize"><edge>right</edge></action></mousebind></context>
    <context name="Iconify"><mousebind button="Left" action="Click"><action name="Iconify"/></mousebind></context>
    <context name="Maximize"><mousebind button="Left" action="Click"><action name="ToggleMaximize"/></mousebind></context>
    <context name="Close"><mousebind button="Left" action="Click"><action name="Close"/></mousebind></context>
    <context name="Root">
      <mousebind button="Right" action="Press"><action name="ShowMenu"><menu>root-menu</menu></action></mousebind>
    </context>
  </mouse>
  <menu><file>menu.xml</file><hideDelay>200</hideDelay></menu>
</openbox_config>`,
    );

    // Rofi Zorin OS Start Launcher Theme (bottom-left floating card)
    fs.writeFileSync(
      '/root/.config/rofi/zorin-menu.rasi',
      [
        'configuration {',
        '  modi: "drun";',
        '  display-drun: "Zorin";',
        '  show-icons: true;',
        `  icon-theme: "${iconTheme}";`,
        '  drun-display-format: "{name}";',
        '  font: "DejaVu Sans 10";',
        '}',
        '* {',
        '  background-color: transparent;',
        '  text-color: #e2e8f0;',
        '}',
        'window {',
        '  location: southwest;',
        '  anchor: southwest;',
        '  x-offset: 8px;',
        '  y-offset: -48px;',
        '  width: 340px;',
        '  background-color: #0e1726;',
        '  border: 1px;',
        '  border-color: #15a6f0;',
        '  border-radius: 12px;',
        '  padding: 12px;',
        '}',
        'mainbox { spacing: 10px; children: [ inputbar, listview ]; }',
        'inputbar {',
        '  background-color: #172336;',
        '  border: 1px;',
        '  border-color: #273b56;',
        '  border-radius: 8px;',
        '  padding: 8px 10px;',
        '  children: [ prompt, entry ];',
        '}',
        'prompt { text-color: #38bdf8; margin: 0 8px 0 0; }',
        'entry { placeholder: "Ilovalarni qidirish..."; placeholder-color: #64748b; }',
        'listview { lines: 8; spacing: 4px; scrollbar: false; }',
        'element { padding: 8px 10px; border-radius: 8px; spacing: 10px; }',
        'element selected { background-color: #15a6f0; text-color: #ffffff; }',
        'element-icon { size: 22px; }',
        'element-text { vertical-align: 0.5; }',
      ].join('\n'),
    );

    // Zorin OS translucent bottom tint2 taskbar (Start Button + Pinned Apps + Window Pills + Clock)
    fs.writeFileSync(
      '/root/.config/tint2/tint2rc',
      [
        '# Background 1: Zorin OLED dark glass bottom panel',
        'rounded = 0',
        'border_width = 1',
        'border_sides = T',
        'background_color = #070b12 96',
        'border_color = #1e3a5f 100',
        '',
        '# Background 2: Active window pill with Zorin blue bottom indicator',
        'rounded = 6',
        'border_width = 2',
        'border_sides = B',
        'background_color = #172b47 90',
        'border_color = #15a6f0 100',
        '',
        '# Background 3: Inactive window hover/subtle pill',
        'rounded = 6',
        'border_width = 0',
        'background_color = #162233 55',
        '',
        'panel_items = LTSC',
        'panel_size = 100% 44',
        'panel_margin = 0 0',
        'panel_padding = 8 4 8',
        'panel_position = bottom center horizontal',
        'panel_layer = top',
        'panel_background_id = 1',
        'strut_policy = follow_size',
        '',
        'launcher_padding = 4 2 8',
        'launcher_background_id = 0',
        'launcher_icon_size = 24',
        `launcher_icon_theme = ${hasPapirusDark ? 'Papirus' : iconTheme}`,
        'launcher_item_app = /root/.config/zorin-start.desktop',
        'launcher_item_app = /root/Desktop/files.desktop',
        'launcher_item_app = /root/Desktop/chromium.desktop',
        'launcher_item_app = /root/Desktop/terminal.desktop',
        'launcher_item_app = /root/Desktop/mousepad.desktop',
        '',
        'taskbar_mode = single_desktop',
        'taskbar_padding = 6 2 6',
        'taskbar_background_id = 0',
        'taskbar_active_background_id = 0',
        'task_text = 1',
        'task_icon = 1',
        'task_centered = 0',
        'task_maximum_size = 175 34',
        'task_padding = 10 4 6',
        'task_font = DejaVu Sans 9',
        'task_font_color = #cbd5e1 100',
        'task_active_font_color = #ffffff 100',
        'task_background_id = 3',
        'task_active_background_id = 2',
        'mouse_left = toggle_iconify',
        'mouse_middle = close',
        '',
        'systray_padding = 6 4 6',
        'systray_background_id = 0',
        'systray_icon_size = 18',
        '',
        'time1_format = %H:%M',
        'time2_format = %d.%m.%Y',
        'time1_font = DejaVu Sans Bold 9',
        'time2_font = DejaVu Sans 8',
        'clock_font_color = #f8fafc 100',
        'clock_padding = 10 2',
        'clock_background_id = 0',
      ].join('\n'),
    );

    fs.mkdirSync('/root/.config/pcmanfm/default', { recursive: true });
    fs.writeFileSync(
      '/root/.config/pcmanfm/default/pcmanfm.conf',
      ['[config]', 'bm_open_method=0', '[desktop]', 'wallpaper_mode=color'].join('\n'),
    );
    fs.writeFileSync(
      '/root/.config/pcmanfm/default/desktop-items-0.conf',
      [
        '[*]',
        'wallpaper_mode=color',
        'wallpaper_common=1',
        `desktop_bg=${DESKTOP_BG_HEX}`,
        'desktop_fg=#f8fafc',
        `desktop_shadow=${DESKTOP_BG_HEX}`,
        'desktop_font=DejaVu Sans 9',
        'show_wm_menu=0',
        'show_documents=0',
        'show_trash=0',
        'show_mounts=0',
      ].join('\n'),
    );

    fs.writeFileSync(
      '/root/.config/openbox/menu.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
<openbox_menu xmlns="http://openbox.org/3.4/menu">
  <menu id="root-menu" label="Zorin OS Lite">
    <item label="Zorin Ilovalar Menyusi"><action name="Execute"><command>rofi -show drun -theme /root/.config/rofi/zorin-menu.rasi</command></action></item>
    <separator />
    <item label="Terminal"><action name="Execute"><command>xfce4-terminal</command></action></item>
    <item label="Chromium Brauzer"><action name="Execute"><command>${chromiumExec}</command></action></item>
    <item label="Fayllar (PCManFM)"><action name="Execute"><command>pcmanfm /root</command></action></item>
    <item label="Matn Muharriri"><action name="Execute"><command>mousepad</command></action></item>
    <item label="Kalkulyator"><action name="Execute"><command>galculator</command></action></item>
  </menu>
</openbox_menu>`,
    );
  }

  async ensureStarted(): Promise<LinuxDesktopStatus> {
    if (this.status.running) return this.status;
    if (this.startingPromise) return this.startingPromise;

    this.startingPromise = (async () => {
      try {
        const ok = await this.checkInstalled();
        if (!ok) {
          this.emitStatus();
          return this.status;
        }

        this.prepareDesktopConfigs();
        // Clean stale X99 lock if previous server crashed
        try {
          fs.rmSync('/tmp/.X99-lock', { force: true });
          fs.rmSync('/tmp/.X11-unix/X99', { force: true });
        } catch {
          // ignore
        }

        // Start Xvfb
        let xvfbExitedEarly: number | null = null;
        this.xvfbProc = this.spawnSafe(
          'Xvfb',
          [DISPLAY, '-screen', '0', `${SCREEN_W}x${SCREEN_H}x24`, '-ac', '+extension', 'GLX', '+render', '-noreset'],
          { stdio: 'ignore', detached: false },
        );
        this.xvfbProc.once('exit', (code) => {
          xvfbExitedEarly = code ?? 1;
        });

        // Wait until Xvfb accepts connections
        let xReady = false;
        for (let i = 0; i < 30; i++) {
          if (xvfbExitedEarly !== null) {
            throw new Error(`Xvfb exited prematurely with code ${xvfbExitedEarly}`);
          }
          try {
            await execFileAsync('xdpyinfo', [], { env: this.env() });
            xReady = true;
            break;
          } catch {
            await new Promise((r) => setTimeout(r, 150));
          }
        }
        if (!xReady) {
          throw new Error('Xvfb timed out waiting to accept X11 connections');
        }

        const env = this.env();
        // Solid pure-black OLED backdrop (#000000) before pcmanfm draws desktop icons
        await execFileAsync('xsetroot', ['-solid', DESKTOP_BG_HEX, '-cursor_name', 'left_ptr'], { env }).catch(
          () => {},
        );

        this.openboxProc = this.spawnSafe('openbox', [], { env, stdio: 'ignore' });
        await new Promise((r) => setTimeout(r, 250));

        if (await this.hasBinary('tint2')) {
          this.tint2Proc = this.spawnSafe('tint2', [], { env, stdio: 'ignore' });
        }
        if (await this.hasBinary('pcmanfm')) {
          this.pcmanfmProc = this.spawnSafe('pcmanfm', ['--desktop'], { env, stdio: 'ignore' });
        }

        // Launch a single lightweight Zorin-styled terminal cleanly on the right
        if (await this.hasBinary('xfce4-terminal')) {
          this.spawnSafe(
            'xfce4-terminal',
            [
              '--geometry=82x15+460+60',
              '-e',
              'bash -lc "echo \'Zorin OS Lite (Render Edition) · Ready\'; uname -sr; free -h | awk \'NR<=2{print}\'; exec bash"',
            ],
            { env, stdio: 'ignore' },
          );
        }

        if (this.viewerCount > 0) {
          this.startFfmpegGrabber();
        }

        this.status = {
          ...this.status,
          available: true,
          running: true,
          error: null,
        };
        this.emitStatus();

        // Boot PulseAudio virtual speaker + virtual microphone cleanly in background
        void this.startPulseAudio();

        // Push immediate + settled boot frames so UI transitions out of loading cleanly
        void this.captureScreenshotFrame(false)
          .then((frame) => {
            for (const fn of this.frameListeners) fn(frame);
          })
          .catch(() => {});
        setTimeout(() => {
          if (this.status.running && !this.ffmpegProc) {
            void this.captureScreenshotFrame(true).catch(() => {});
          }
        }, 700).unref?.();

        // Install Chromium & Zorin theme packages asynchronously in background if missing
        void this.ensureZorinThemeInstalled();
        void this.ensureChromiumInstalled();

        return this.status;
      } catch (err) {
        this.status = {
          ...this.status,
          running: false,
          error: (err as Error).message,
        };
        this.emitStatus();
        return this.status;
      } finally {
        this.startingPromise = null;
      }
    })();

    return this.startingPromise;
  }

  private startFfmpegGrabber(): void {
    if (this.ffmpegProc) {
      const prev = this.ffmpegProc;
      this.ffmpegProc = null;
      prev.kill('SIGTERM');
    }

    const lowMemEnv = Boolean(
      process.env.RENDER || process.env.RENDER_SERVICE_ID || process.env.LOW_MEMORY_DESKTOP,
    );
    const fps = lowMemEnv ? '6' : '8';
    const quality = lowMemEnv ? '12' : '10';

    const ff = this.spawnSafe(
      'ffmpeg',
      [
        '-loglevel',
        'error',
        '-threads',
        '1',
        '-fflags',
        'nobuffer',
        '-f',
        'x11grab',
        '-draw_mouse',
        '1',
        '-framerate',
        fps,
        '-video_size',
        `${SCREEN_W}x${SCREEN_H}`,
        '-i',
        DISPLAY,
        '-q:v',
        quality,
        '-flush_packets',
        '1',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        'pipe:1',
      ],
      { env: this.env(), stdio: ['ignore', 'pipe', 'pipe'] },
    );
    this.ffmpegProc = ff;

    let buffer = Buffer.alloc(0);

    ff.stdout?.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      // Guard against unbounded buffer growth on corrupted streams
      if (buffer.length > 5 * 1024 * 1024) {
        buffer = Buffer.alloc(0);
        return;
      }
      // Extract complete JPEG frames bounded by FFD8 .. FFD9
      while (true) {
        const start = buffer.indexOf(JPEG_SOI);
        if (start === -1) {
          buffer = Buffer.alloc(0);
          break;
        }
        const end = buffer.indexOf(JPEG_EOI, start + 2);
        if (end === -1) {
          if (start > 0) buffer = buffer.subarray(start);
          break;
        }
        const jpeg = buffer.subarray(start, end + 2);
        buffer = buffer.subarray(end + 2);

        const now = Date.now();
        this.frameTimes = [...this.frameTimes.filter((t) => now - t < 2000), now];
        const fps = Math.round((this.frameTimes.length / 2) * 10) / 10;

        this.emitFrame(jpeg, false);
        if (Math.abs(this.status.fps - fps) >= 1) {
          this.status = { ...this.status, fps };
          this.emitStatus();
        }
      }
    });

    ff.on('exit', () => {
      if (this.status.running && this.ffmpegProc === ff) {
        this.ffmpegProc = null;
        if (this.viewerCount > 0) {
          setTimeout(() => {
            if (this.status.running && this.viewerCount > 0 && !this.ffmpegProc) {
              this.startFfmpegGrabber();
            }
          }, 1000);
        }
      }
    });
  }

  async moveMouse(x: number, y: number): Promise<string> {
    await this.ensureStarted();
    const cx = Math.max(0, Math.min(SCREEN_W - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(SCREEN_H - 1, Math.round(y)));
    await execFileAsync('xdotool', ['mousemove', '--sync', String(cx), String(cy)], { env: this.env() });
    await this.pushLiveFrame(40);
    return `Moved X11 cursor to (${cx}, ${cy})`;
  }

  async click(
    x: number,
    y: number,
    button: 'left' | 'right' | 'middle' | 'double' = 'left',
  ): Promise<string> {
    await this.ensureStarted();
    const cx = Math.max(0, Math.min(SCREEN_W - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(SCREEN_H - 1, Math.round(y)));
    await execFileAsync('xdotool', ['mousemove', String(cx), String(cy)], { env: this.env() });
    await new Promise((r) => setTimeout(r, 40));
    const clickArgs =
      button === 'right'
        ? ['click', '3']
        : button === 'middle'
          ? ['click', '2']
          : button === 'double'
            ? ['click', '--repeat', '2', '--delay', '80', '1']
            : ['click', '1'];
    await execFileAsync('xdotool', clickArgs, { env: this.env() });
    void this.pushLiveFrame(80);
    return `${button} click on X11 at (${cx}, ${cy})`;
  }

  async dragMouse(
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    button: 'left' | 'right' | 'middle' = 'left',
  ): Promise<string> {
    await this.ensureStarted();
    const x1 = Math.max(0, Math.min(SCREEN_W - 1, Math.round(startX)));
    const y1 = Math.max(0, Math.min(SCREEN_H - 1, Math.round(startY)));
    const x2 = Math.max(0, Math.min(SCREEN_W - 1, Math.round(endX)));
    const y2 = Math.max(0, Math.min(SCREEN_H - 1, Math.round(endY)));
    const btn = button === 'right' ? '3' : button === 'middle' ? '2' : '1';
    await execFileAsync(
      'xdotool',
      ['mousemove', '--sync', String(x1), String(y1), 'mousedown', btn, 'mousemove', '--sync', String(x2), String(y2), 'mouseup', btn],
      { env: this.env() },
    );
    await this.pushLiveFrame(60);
    return `Dragged ${button} mouse from (${x1}, ${y1}) to (${x2}, ${y2})`;
  }

  async scroll(x: number, y: number, deltaY: number): Promise<void> {
    await this.ensureStarted();
    const cx = Math.max(0, Math.min(SCREEN_W - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(SCREEN_H - 1, Math.round(y)));
    const btn = deltaY > 0 ? '5' : '4';
    await execFileAsync('xdotool', ['mousemove', String(cx), String(cy), 'click', btn], {
      env: this.env(),
    });
    void this.pushLiveFrame(60);
  }

  async scrollDirection(
    x: number,
    y: number,
    direction: 'up' | 'down' | 'left' | 'right' = 'down',
    clicks = 3,
  ): Promise<string> {
    await this.ensureStarted();
    const cx = Math.max(0, Math.min(SCREEN_W - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(SCREEN_H - 1, Math.round(y)));
    const repeat = Math.max(1, Math.min(25, Math.round(clicks)));
    const btnMap: Record<string, string> = { up: '4', down: '5', left: '6', right: '7' };
    const btn = btnMap[direction] || '5';
    await execFileAsync(
      'xdotool',
      ['mousemove', '--sync', String(cx), String(cy), 'click', '--repeat', String(repeat), btn],
      { env: this.env() },
    );
    await this.pushLiveFrame(80);
    return `Scrolled ${direction} (${repeat} clicks) at (${cx}, ${cy})`;
  }

  async typeText(text: string, enter = false): Promise<string> {
    await this.ensureStarted();
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].length > 0) {
        await execFileAsync('xdotool', ['type', '--clearmodifiers', '--delay', '10', '--', lines[i]], {
          env: this.env(),
        });
      }
      if (i < lines.length - 1 || enter) {
        await execFileAsync('xdotool', ['key', 'Return'], { env: this.env() });
      }
    }
    await this.pushLiveFrame(80);
    return `Typed ${text.length} chars into active Linux window`;
  }

  async pressKey(key: string): Promise<string> {
    await this.ensureStarted();
    const keyMap: Record<string, string> = {
      enter: 'Return',
      return: 'Return',
      tab: 'Tab',
      escape: 'Escape',
      esc: 'Escape',
      backspace: 'BackSpace',
      delete: 'Delete',
      del: 'Delete',
      space: 'space',
      win: 'Super_L',
      lwin: 'Super_L',
      super: 'Super_L',
      meta: 'Super_L',
      windows: 'Super_L',
      up: 'Up',
      arrowup: 'Up',
      down: 'Down',
      arrowdown: 'Down',
      left: 'Left',
      arrowleft: 'Left',
      right: 'Right',
      arrowright: 'Right',
      home: 'Home',
      end: 'End',
      pageup: 'Prior',
      pagedown: 'Next',
      'alt+f4': 'alt+F4',
      'alt+tab': 'alt+Tab',
    };
    const raw = key.trim();
    const lower = raw.toLowerCase();
    let mapped = keyMap[lower];
    if (!mapped) {
      // Normalize combos like Ctrl+Shift+T, Ctrl+S, Alt+Left, Win+D -> super+d
      const parts = raw.split('+').map((p) => p.trim()).filter(Boolean);
      if (parts.length > 1) {
        mapped = parts
          .map((p, idx) => {
            const pl = p.toLowerCase();
            if (idx < parts.length - 1) {
              if (pl === 'control' || pl === 'ctrl') return 'ctrl';
              if (pl === 'shift') return 'shift';
              if (pl === 'alt') return 'alt';
              if (pl === 'win' || pl === 'lwin' || pl === 'super' || pl === 'meta' || pl === 'windows') {
                return 'super';
              }
              return pl;
            }
            return keyMap[pl] || (p.length === 1 ? p.toLowerCase() : p);
          })
          .join('+');
      } else {
        mapped = /^f\d{1,2}$/i.test(raw) ? raw.toUpperCase() : raw;
      }
    }
    await execFileAsync('xdotool', ['key', mapped], { env: this.env() });
    await this.pushLiveFrame(80);
    return `Pressed X11 key ${mapped}`;
  }

  async openApp(
    app: AppId | string,
    payload?: { filePath?: string; url?: string; command?: string },
  ): Promise<string> {
    await this.ensureStarted();
    const env = this.env();
    const norm = String(app).trim().toLowerCase();
    const prevIds = new Set((await this.listWindows()).map((w) => w.windowId));

    if (payload?.command) {
      this.spawnSafe('bash', ['-lc', payload.command], { env, stdio: 'ignore', detached: true }).unref();
      await this.waitForWindowChange(prevIds, 1000);
      await this.pushLiveFrame(40);
      return `Launched Linux command: ${payload.command}`;
    }

    let message = '';
    switch (norm) {
      case 'edge':
      case 'chromium':
      case 'chrome':
      case 'browser': {
        const url = payload?.url || 'https://modelcontextprotocol.io';
        let chromeBin = await this.findChromiumBinary();
        if (!chromeBin) {
          await this.ensureChromiumInstalled();
          chromeBin = await this.findChromiumBinary();
        }
        if (!chromeBin) {
          throw new Error('Chromium binary is not available on this Linux container.');
        }
        this.spawnSafe(
          chromeBin,
          [...LIGHTWEIGHT_CHROMIUM_FLAGS, '--window-size=1080,630', url],
          { env, stdio: 'ignore', detached: true },
        ).unref();
        message = `Launched Chromium (${url})`;
        break;
      }
      case 'powershell':
      case 'terminal':
      case 'bash':
      case 'xfce4-terminal':
        this.spawnSafe('xfce4-terminal', ['--geometry=88x24+120+80'], {
          env,
          stdio: 'ignore',
          detached: true,
        }).unref();
        message = 'Launched XFCE4 Terminal';
        break;
      case 'explorer':
      case 'files':
      case 'pcmanfm': {
        const dir = payload?.filePath ? this.resolveLinuxPath(payload.filePath) : '/root';
        this.spawnSafe('pcmanfm', [dir], { env, stdio: 'ignore', detached: true }).unref();
        message = `Launched PCManFM (${dir})`;
        break;
      }
      case 'notepad':
      case 'mousepad':
      case 'editor': {
        const target = payload?.filePath
          ? this.resolveLinuxPath(payload.filePath)
          : '/root/Desktop/README_Zorin.txt';
        this.spawnSafe('mousepad', [target], { env, stdio: 'ignore', detached: true }).unref();
        message = `Launched Mousepad (${target})`;
        break;
      }
      case 'calculator':
      case 'galculator':
        this.spawnSafe('galculator', [], { env, stdio: 'ignore', detached: true }).unref();
        message = 'Launched Galculator';
        break;
      case 'taskmgr':
        this.spawnSafe('xfce4-terminal', ['--geometry=92x26+100+70', '-e', 'top'], {
          env,
          stdio: 'ignore',
          detached: true,
        }).unref();
        message = 'Launched System Monitor (top)';
        break;
      case 'zorin-menu':
      case 'start':
        this.spawnSafe('rofi', ['-show', 'drun', '-theme', '/root/.config/rofi/zorin-menu.rasi'], {
          env,
          stdio: 'ignore',
          detached: true,
        }).unref();
        message = 'Launched Zorin App Menu';
        break;
      case 'settings':
        this.spawnSafe('pcmanfm', ['/root/.config'], { env, stdio: 'ignore', detached: true }).unref();
        message = 'Launched Config Directory (/root/.config)';
        break;
      default:
        this.spawnSafe('bash', ['-lc', norm], { env, stdio: 'ignore', detached: true }).unref();
        message = `Launched ${norm}`;
        break;
    }

    await this.waitForWindowChange(prevIds, 1400);
    await this.pushLiveFrame(40);
    return message;
  }

  resolveLinuxPath(inputPath?: string): string {
    const raw = (inputPath || '/root').trim();
    if (/^[a-zA-Z]:\\/.test(raw)) {
      const rel = raw
        .slice(3)
        .replace(/\\/g, '/')
        .replace(/^Users\/Claude\//i, '');
      return path.resolve('/root', rel);
    }
    return raw.startsWith('/') ? raw : path.resolve('/root', raw);
  }

  async runBash(
    command: string,
    opts?: { cwd?: string; timeoutMs?: number; background?: boolean },
  ): Promise<{ cwd: string; stdout: string; stderr: string; exitCode: number; pid?: number }> {
    await this.ensureStarted();
    const cwd = opts?.cwd ? this.resolveLinuxPath(opts.cwd) : '/root';
    if (opts?.background) {
      const child = this.spawnSafe('bash', ['-lc', command], {
        cwd,
        env: this.env(),
        stdio: 'ignore',
        detached: true,
      });
      child.unref();
      return {
        cwd,
        stdout: `Started background process (pid ${child.pid ?? 'unknown'})`,
        stderr: '',
        exitCode: 0,
        pid: child.pid,
      };
    }

    const timeout = Math.max(1000, Math.min(120000, Number(opts?.timeoutMs || 30000)));
    try {
      const { stdout, stderr } = await execAsync(command, {
        cwd,
        timeout,
        maxBuffer: 2 * 1024 * 1024,
        env: this.env(),
      });
      return { cwd, stdout, stderr, exitCode: 0 };
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message?: string; code?: number };
      return {
        cwd,
        stdout: e.stdout || '',
        stderr: e.stderr || e.message || 'Command failed',
        exitCode: typeof e.code === 'number' ? e.code : 1,
      };
    }
  }

  async listWindows(): Promise<
    Array<{
      windowId: string;
      title: string;
      pid: number;
      x: number;
      y: number;
      width: number;
      height: number;
      active: boolean;
    }>
  > {
    await this.ensureStarted();
    const env = this.env();
    try {
      const { stdout } = await execAsync(
        `DISPLAY=${DISPLAY} xprop -root _NET_CLIENT_LIST _NET_ACTIVE_WINDOW 2>/dev/null || true`,
        { env },
      );
      const activeMatch = stdout.match(/_NET_ACTIVE_WINDOW\(WINDOW\): window id # (0x[0-9a-fA-F]+)/);
      const activeDec = activeMatch ? String(parseInt(activeMatch[1], 16)) : '';
      const listMatch = stdout.match(/_NET_CLIENT_LIST\(WINDOW\): window id # ([^\n]+)/);
      const hexIds = listMatch
        ? listMatch[1]
            .split(',')
            .map((s) => s.trim())
            .filter((s) => /^0x[0-9a-fA-F]+$/.test(s) && s !== '0x0')
        : [];

      const windows: Array<{
        windowId: string;
        title: string;
        pid: number;
        x: number;
        y: number;
        width: number;
        height: number;
        active: boolean;
      }> = [];

      for (const hex of hexIds) {
        const decId = String(parseInt(hex, 16));
        try {
          const { stdout: titleOut } = await execFileAsync('xdotool', ['getwindowname', decId], {
            env,
          });
          const title = titleOut.trim();
          if (title === 'tint2' || title === 'pcmanfm') continue;

          const { stdout: pidOut } = await execFileAsync('xdotool', ['getwindowpid', decId], {
            env,
          }).catch(() => ({ stdout: '0' }));
          const { stdout: geomOut } = await execFileAsync(
            'xdotool',
            ['getwindowgeometry', '--shell', decId],
            { env },
          ).catch(() => ({ stdout: '' }));

          const x = Number(geomOut.match(/X=(-?\d+)/)?.[1] ?? 0);
          const y = Number(geomOut.match(/Y=(-?\d+)/)?.[1] ?? 0);
          const width = Number(geomOut.match(/WIDTH=(\d+)/)?.[1] ?? 0);
          const height = Number(geomOut.match(/HEIGHT=(\d+)/)?.[1] ?? 0);

          windows.push({
            windowId: decId,
            title,
            pid: Number(pidOut.trim()) || 0,
            x,
            y,
            width,
            height,
            active: decId === activeDec,
          });
        } catch {
          // ignore transient closed windows
        }
      }
      return windows;
    } catch {
      return [];
    }
  }

  async controlWindow(
    windowIdOrTitle: string,
    action: 'focus' | 'minimize' | 'maximize' | 'close' | 'move' | 'resize',
    opts?: { x?: number; y?: number; width?: number; height?: number },
  ): Promise<string> {
    await this.ensureStarted();
    const env = this.env();
    const windows = await this.listWindows();
    const query = windowIdOrTitle.trim();
    const target =
      windows.find((w) => w.windowId === query) ||
      windows.find((w) => w.title.toLowerCase().includes(query.toLowerCase())) ||
      (query === 'active' ? windows.find((w) => w.active) : undefined);

    if (!target) {
      throw new Error(`No matching X11 window found for "${windowIdOrTitle}"`);
    }

    const id = target.windowId;
    let message = '';
    switch (action) {
      case 'focus':
        await execFileAsync('xdotool', ['windowactivate', '--sync', id], { env });
        message = `Focused "${target.title}" (${id})`;
        break;
      case 'minimize':
        await execFileAsync('xdotool', ['windowminimize', id], { env });
        message = `Minimized "${target.title}" (${id})`;
        break;
      case 'maximize':
        await execFileAsync(
          'xdotool',
          ['windowactivate', id, 'windowmove', id, '0', '0', 'windowsize', id, '1280', '682'],
          { env },
        );
        message = `Maximized "${target.title}" (${id}) to 1280x682`;
        break;
      case 'move': {
        const x = Math.max(0, Math.min(SCREEN_W - 40, Math.round(opts?.x ?? target.x)));
        const y = Math.max(0, Math.min(SCREEN_H - 40, Math.round(opts?.y ?? target.y)));
        await execFileAsync('xdotool', ['windowmove', id, String(x), String(y)], { env });
        message = `Moved "${target.title}" (${id}) to (${x}, ${y})`;
        break;
      }
      case 'resize': {
        const w = Math.max(120, Math.min(SCREEN_W, Math.round(opts?.width ?? target.width)));
        const h = Math.max(100, Math.min(SCREEN_H, Math.round(opts?.height ?? target.height)));
        await execFileAsync('xdotool', ['windowsize', id, String(w), String(h)], { env });
        message = `Resized "${target.title}" (${id}) to ${w}x${h}`;
        break;
      }
      case 'close':
        await execFileAsync('xdotool', ['windowclose', id], { env }).catch(() =>
          execFileAsync('xdotool', ['windowkill', id], { env }),
        );
        message = `Closed "${target.title}" (${id})`;
        break;
    }

    await this.pushLiveFrame(160);
    return message;
  }

  async getSnapshotMeta() {
    let activeWindow = '';
    let cursor = { x: 0, y: 0 };
    try {
      const { stdout: winTitle } = await execAsync(
        `DISPLAY=${DISPLAY} xdotool getactivewindow getwindowname 2>/dev/null || true`,
      );
      activeWindow = winTitle.trim();
      const { stdout: pos } = await execAsync(`DISPLAY=${DISPLAY} xdotool getmouselocation --shell`);
      const xMatch = pos.match(/X=(\d+)/);
      const yMatch = pos.match(/Y=(\d+)/);
      if (xMatch && yMatch) {
        cursor = { x: Number(xMatch[1]), y: Number(yMatch[1]) };
      }
    } catch {
      // ignore
    }
    const windows = await this.listWindows();
    return {
      os: 'Zorin OS Lite (Debian 12 bookworm)',
      display: DISPLAY,
      screen: { width: SCREEN_W, height: SCREEN_H },
      activeWindow,
      cursor,
      windows,
    };
  }

  async captureScreenshotFrame(fresh = false): Promise<RealAgentFrame> {
    await this.ensureStarted();
    if (!fresh && this.latestFrame?.data && Date.now() - this.lastCapturedAt < 500) {
      return this.latestFrame;
    }
    if (fresh) {
      await new Promise((r) => setTimeout(r, 120));
    }
    try {
      const tmpSnap = '/tmp/claude_x11_snap.jpg';
      await Promise.all([
        execFileAsync('scrot', ['-o', '-q', '75', tmpSnap], { env: this.env() }),
        this.refreshScreenRegions(true),
      ]);
      const buf = fs.readFileSync(tmpSnap);
      return this.emitFrame(buf, true);
    } catch {
      if (this.latestFrame?.data) {
        return this.latestFrame;
      }
      const tmpSnap = '/tmp/claude_x11_snap.png';
      await execFileAsync('scrot', ['-o', tmpSnap], { env: this.env() });
      const pngBase64 = fs.readFileSync(tmpSnap).toString('base64');
      return {
        mimeType: 'image/png',
        width: SCREEN_W,
        height: SCREEN_H,
        data: pngBase64,
        cursorX: 0,
        cursorY: 0,
        timestamp: Date.now(),
      };
    }
  }

  async restart(): Promise<LinuxDesktopStatus> {
    this.shutdown();
    await new Promise((r) => setTimeout(r, 250));
    return this.ensureStarted();
  }

  shutdown(): void {
    if (this.ffmpegIdleTimer) {
      clearTimeout(this.ffmpegIdleTimer);
      this.ffmpegIdleTimer = null;
    }
    this.status = {
      ...this.status,
      running: false,
      fps: 0,
      audioReady: false,
      speakerStreaming: false,
      micStreaming: false,
    };
    this.audioReady = false;
    this.stopSpeakerCapture();
    this.stopMicPlayback();
    const ff = this.ffmpegProc;
    this.ffmpegProc = null;
    for (const proc of [this.pulseProc, ff, this.pcmanfmProc, this.tint2Proc, this.openboxProc, this.xvfbProc]) {
      try {
        proc?.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    this.pulseProc = null;
    this.pcmanfmProc = null;
    this.tint2Proc = null;
    this.openboxProc = null;
    this.xvfbProc = null;
    this.emitStatus();
  }
}

export const realLinuxDesktop = new RealLinuxDesktopManager();
