import { exec, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const execAsync = promisify(exec);

export interface VpsSystemStats {
  hostname: string;
  platform: string;
  uptimeSeconds: number;
  cpuModel: string;
  cpuCores: number;
  totalMemoryMb: number;
  freeMemoryMb: number;
  usedMemoryPercent: number;
  loadAverage: number[];
  freeDiskGb?: number;
}

export interface TunnelStatus {
  running: boolean;
  tunnelUrl: string | null;
  starting: boolean;
  error: string | null;
  logs: string[];
}

const MAX_TUNNEL_LOGS = 100;
const DISK_CACHE_TTL_MS = 30_000;

// Cache static hardware metadata once at startup
const STATIC_CPUS = os.cpus();
const STATIC_CPU_MODEL = STATIC_CPUS[0]?.model?.trim() || 'Intel Xeon Cloud vCPU';
const STATIC_CPU_CORES = STATIC_CPUS.length || 2;
const STATIC_HOSTNAME = os.hostname() || 'vps-cloud-node-01';
const STATIC_PLATFORM = `${os.type()} ${os.release()} (${os.arch()})`;
const STATIC_TOTAL_MEM_BYTES = os.totalmem();
const STATIC_TOTAL_MEM_MB = Math.round(STATIC_TOTAL_MEM_BYTES / (1024 * 1024));

let cachedFreeDiskGb = 50;
let lastDiskCheckAt = 0;

let activeTunnelProcess: ChildProcess | null = null;
let currentTunnelUrl: string | null = null;
let tunnelRegistered = false;
let tunnelLogs: string[] = [];
let tunnelStarting = false;
let tunnelLastError: string | null = null;
let pendingTunnelStart: Promise<TunnelStatus> | null = null;

function pushTunnelLog(line: string): void {
  tunnelLogs.push(line);
  if (tunnelLogs.length > MAX_TUNNEL_LOGS) {
    tunnelLogs = tunnelLogs.slice(-MAX_TUNNEL_LOGS);
  }
}

export function getVpsSystemStats(): VpsSystemStats {
  const freeMem = os.freemem();
  const usedMem = STATIC_TOTAL_MEM_BYTES - freeMem;
  const now = Date.now();

  if (now - lastDiskCheckAt > DISK_CACHE_TTL_MS) {
    lastDiskCheckAt = now;
    try {
      const stat = fs.statfsSync(process.cwd());
      cachedFreeDiskGb = Number(((stat.bavail * stat.bsize) / (1024 * 1024 * 1024)).toFixed(1));
    } catch {
      // keep previous estimate
    }
  }

  return {
    hostname: STATIC_HOSTNAME,
    platform: STATIC_PLATFORM,
    uptimeSeconds: Math.round(os.uptime()),
    cpuModel: STATIC_CPU_MODEL,
    cpuCores: STATIC_CPU_CORES,
    totalMemoryMb: STATIC_TOTAL_MEM_MB,
    freeMemoryMb: Math.round(freeMem / (1024 * 1024)),
    usedMemoryPercent: Math.round((usedMem / STATIC_TOTAL_MEM_BYTES) * 100),
    loadAverage: os.loadavg(),
    freeDiskGb: cachedFreeDiskGb,
  };
}

export function getTunnelStatus(): TunnelStatus {
  return {
    running: Boolean(currentTunnelUrl && tunnelRegistered && !tunnelStarting),
    tunnelUrl: currentTunnelUrl,
    starting: tunnelStarting,
    error: tunnelLastError,
    logs: tunnelLogs.slice(-40),
  };
}

export function stopCloudflareTunnel(): void {
  if (activeTunnelProcess) {
    try {
      activeTunnelProcess.kill('SIGTERM');
    } catch {
      // ignore
    }
    activeTunnelProcess = null;
  }
  currentTunnelUrl = null;
  tunnelRegistered = false;
  tunnelStarting = false;
  pushTunnelLog(`[${new Date().toISOString()}] Cloudflare tunnel to'xtatildi.`);
}

async function resolveOrDownloadCloudflared(): Promise<string> {
  const candidates = ['/tmp/cloudflared', '/usr/local/bin/cloudflared', '/usr/bin/cloudflared'];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).size > 1_000_000) {
        fs.chmodSync(p, 0o755);
        return p;
      }
    } catch {
      // ignore
    }
  }

  try {
    const { stdout } = await execAsync('command -v cloudflared', { timeout: 3000 });
    const found = stdout.trim().split(/\r?\n/)[0];
    if (found && fs.existsSync(found)) {
      return found;
    }
  } catch {
    // not in PATH
  }

  const arch = os.arch() === 'arm64' ? 'arm64' : 'amd64';
  const dlUrl = `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch}`;
  const cloudflaredPath = '/tmp/cloudflared';
  const tmpPath = '/tmp/cloudflared.tmp';

  pushTunnelLog(`[${new Date().toISOString()}] cloudflared topilmadi, GitHub orqali yuklab olinmoqda (${arch})...`);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  try {
    const res = await fetch(dlUrl, { signal: controller.signal });
    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status}`);
    }
    await pipeline(
      Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream),
      fs.createWriteStream(tmpPath),
    );
    const stat = fs.statSync(tmpPath);
    if (stat.size < 5_000_000) {
      throw new Error(`Yuklangan fayl hajmi juda kichik (${stat.size} bayt)`);
    }
    fs.chmodSync(tmpPath, 0o755);
    fs.renameSync(tmpPath, cloudflaredPath);
    pushTunnelLog(`[${new Date().toISOString()}] cloudflared yuklandi (${Math.round(stat.size / (1024 * 1024))} MB).`);
    return cloudflaredPath;
  } finally {
    clearTimeout(timer);
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
  }
}

export async function startCloudflareTunnel(port = 3000): Promise<TunnelStatus> {
  if (currentTunnelUrl && tunnelRegistered && !tunnelStarting) {
    return getTunnelStatus();
  }
  if (pendingTunnelStart) {
    return pendingTunnelStart;
  }

  pendingTunnelStart = (async () => {
    stopCloudflareTunnel();
    tunnelStarting = true;
    tunnelRegistered = false;
    tunnelLastError = null;
    pushTunnelLog(`[${new Date().toISOString()}] Cloudflare trycloudflare.com tunnel (HTTP/2) ishga tushirilmoqda (port ${port})...`);

    try {
      const binPath = await resolveOrDownloadCloudflared();
      const child = spawn(
        binPath,
        ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', `http://127.0.0.1:${port}`],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      activeTunnelProcess = child;

      child.on('error', (err) => {
        pushTunnelLog(`[${new Date().toISOString()}] cloudflared ishga tushmadi: ${err.message}`);
        tunnelLastError = err.message;
        if (activeTunnelProcess === child) {
          activeTunnelProcess = null;
          tunnelRegistered = false;
          tunnelStarting = false;
        }
      });

      const handleData = (buf: Buffer) => {
        const text = buf.toString();
        const lines = text.split(/\r?\n/);
        for (const line of lines) {
          if (!line.trim()) continue;
          pushTunnelLog(line);
          const match = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
          if (match && match[0]) {
            currentTunnelUrl = match[0];
          }
          if (/Registered tunnel connection/i.test(line)) {
            tunnelRegistered = true;
            tunnelStarting = false;
            tunnelLastError = null;
            if (currentTunnelUrl) {
              pushTunnelLog(`[${new Date().toISOString()}] CLOUDFLARE TUNNEL FAOL: ${currentTunnelUrl}`);
            }
          }
        }
      };

      child.stdout?.on('data', handleData);
      child.stderr?.on('data', handleData);

      child.on('close', (code) => {
        pushTunnelLog(`[${new Date().toISOString()}] cloudflared jarayoni yopildi (kod ${code})`);
        if (activeTunnelProcess === child) {
          activeTunnelProcess = null;
          tunnelRegistered = false;
          tunnelStarting = false;
          if (!currentTunnelUrl) {
            tunnelLastError = `cloudflared chiqish kodi ${code}.`;
          }
        }
      });

      // Wait up to 16 seconds for cloudflared to obtain URL AND register an active edge connection
      for (let i = 0; i < 80; i++) {
        if ((currentTunnelUrl && tunnelRegistered) || !activeTunnelProcess) break;
        await new Promise((r) => setTimeout(r, 200));
      }

      if (!currentTunnelUrl || !tunnelRegistered) {
        tunnelStarting = false;
        if (!tunnelLastError) {
          tunnelLastError = currentTunnelUrl
            ? 'trycloudflare.com manzili olindi, lekin Cloudflare Edge ga ulanish yakunlanmadi (502 oldini olish uchun qayta urining).'
            : 'trycloudflare.com manzili 16 soniyada olinmadi.';
        }
        if (!tunnelRegistered) {
          currentTunnelUrl = null;
        }
      }
    } catch (err) {
      const msg = (err as Error).message;
      pushTunnelLog(`[${new Date().toISOString()}] cloudflared tayyorlashda xato: ${msg}`);
      tunnelLastError = msg;
      tunnelStarting = false;
      tunnelRegistered = false;
    }

    return getTunnelStatus();
  })();

  try {
    return await pendingTunnelStart;
  } finally {
    pendingTunnelStart = null;
  }
}
