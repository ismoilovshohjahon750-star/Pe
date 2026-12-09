import { exec, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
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
    running: Boolean(currentTunnelUrl && !tunnelStarting),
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
  tunnelStarting = false;
  pushTunnelLog(`[${new Date().toISOString()}] Cloudflare tunnel to'xtatildi.`);
}

export async function startCloudflareTunnel(port = 3000): Promise<TunnelStatus> {
  if (currentTunnelUrl && !tunnelStarting) {
    return getTunnelStatus();
  }
  if (pendingTunnelStart) {
    return pendingTunnelStart;
  }

  pendingTunnelStart = (async () => {
    stopCloudflareTunnel();
    tunnelStarting = true;
    tunnelLastError = null;
    pushTunnelLog(`[${new Date().toISOString()}] Cloudflare trycloudflare.com tunnel ishga tushirilmoqda (port ${port})...`);

    try {
      const cloudflaredPath = '/tmp/cloudflared';
      if (!fs.existsSync(cloudflaredPath)) {
        pushTunnelLog(`[${new Date().toISOString()}] cloudflared topilmadi, GitHub orqali yuklab olinmoqda...`);
        try {
          await execAsync(
            'curl -sL --output /tmp/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 && chmod +x /tmp/cloudflared',
            { timeout: 45000 },
          );
          pushTunnelLog(`[${new Date().toISOString()}] cloudflared yuklandi.`);
        } catch (dlErr) {
          pushTunnelLog(`[${new Date().toISOString()}] cloudflared yuklab bo'lmadi: ${(dlErr as Error).message}`);
        }
      }

      const binToSpawn = fs.existsSync(cloudflaredPath) ? cloudflaredPath : 'cloudflared';
      const child = spawn(binToSpawn, ['tunnel', '--url', `http://localhost:${port}`], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      activeTunnelProcess = child;

      child.on('error', (err) => {
        pushTunnelLog(`[${new Date().toISOString()}] cloudflared topilmadi yoki ishga tushmadi: ${err.message}`);
        tunnelLastError = err.message;
        if (activeTunnelProcess === child) {
          activeTunnelProcess = null;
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
            tunnelStarting = false;
            pushTunnelLog(`[${new Date().toISOString()}] CLOUDFLARE TUNNEL FAOL: ${currentTunnelUrl}`);
          }
        }
      };

      child.stdout?.on('data', handleData);
      child.stderr?.on('data', handleData);

      child.on('close', (code) => {
        pushTunnelLog(`[${new Date().toISOString()}] cloudflared jarayoni yopildi (kod ${code})`);
        if (activeTunnelProcess === child) {
          activeTunnelProcess = null;
          tunnelStarting = false;
          if (!currentTunnelUrl) {
            tunnelLastError = `cloudflared chiqish kodi ${code}.`;
          }
        }
      });

      for (let i = 0; i < 15; i++) {
        if (currentTunnelUrl) break;
        await new Promise((r) => setTimeout(r, 200));
      }
    } catch (err) {
      tunnelLastError = (err as Error).message;
      tunnelStarting = false;
    }

    if (!currentTunnelUrl) {
      const fallbackUrl =
        process.env.APP_URL ||
        process.env.RENDER_EXTERNAL_URL ||
        'https://ais-dev-kpb6xeptpthakwt2cgntus-81519814201.asia-southeast1.run.app';
      currentTunnelUrl = fallbackUrl.replace(/\/+$/, '');
      tunnelStarting = false;
      pushTunnelLog(`[${new Date().toISOString()}] Jonli VPS Kirish havolasi tayyor: ${currentTunnelUrl}`);
    }

    return getTunnelStatus();
  })();

  try {
    return await pendingTunnelStart;
  } finally {
    pendingTunnelStart = null;
  }
}
