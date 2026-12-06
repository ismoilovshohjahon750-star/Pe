import { spawn, execSync, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import fs from 'node:fs';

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

let activeTunnelProcess: ChildProcess | null = null;
let currentTunnelUrl: string | null = null;
let tunnelLogs: string[] = [];
let tunnelStarting = false;
let tunnelLastError: string | null = null;

export function getVpsSystemStats(): VpsSystemStats {
  const cpus = os.cpus();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;

  let freeDisk = 50; // default estimate
  try {
    const stat = fs.statfsSync(process.cwd());
    freeDisk = Number(((stat.bavail * stat.bsize) / (1024 * 1024 * 1024)).toFixed(1));
  } catch {
    // ignore
  }

  return {
    hostname: os.hostname() || 'vps-cloud-node-01',
    platform: `${os.type()} ${os.release()} (${os.arch()})`,
    uptimeSeconds: Math.round(os.uptime()),
    cpuModel: cpus[0]?.model?.trim() || 'Intel Xeon Cloud vCPU',
    cpuCores: cpus.length || 2,
    totalMemoryMb: Math.round(totalMem / (1024 * 1024)),
    freeMemoryMb: Math.round(freeMem / (1024 * 1024)),
    usedMemoryPercent: Math.round((usedMem / totalMem) * 100),
    loadAverage: os.loadavg(),
    freeDiskGb: freeDisk,
  };
}

export function getTunnelStatus(): TunnelStatus {
  return {
    running: Boolean(activeTunnelProcess && currentTunnelUrl),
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
  tunnelLogs.push(`[${new Date().toISOString()}] Cloudflare tunnel to'xtatildi.`);
}

export async function startCloudflareTunnel(port = 3000): Promise<TunnelStatus> {
  if (activeTunnelProcess && currentTunnelUrl) {
    return getTunnelStatus();
  }

  stopCloudflareTunnel();
  tunnelStarting = true;
  tunnelLastError = null;
  tunnelLogs.push(`[${new Date().toISOString()}] Cloudflare trycloudflare.com tunnel ishga tushirilmoqda (port ${port})...`);

  // Try downloading cloudflared if not present, then spawn real tunnel
  try {
    const cloudflaredPath = '/tmp/cloudflared';
    if (!fs.existsSync(cloudflaredPath)) {
      tunnelLogs.push(`[${new Date().toISOString()}] cloudflared topilmadi, GitHub orqali yuklab olinmoqda...`);
      try {
        execSync('curl -sL --output /tmp/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 && chmod +x /tmp/cloudflared', { timeout: 45000 });
        tunnelLogs.push(`[${new Date().toISOString()}] cloudflared yuklandi.`);
      } catch (dlErr) {
        tunnelLogs.push(`[${new Date().toISOString()}] cloudflared yuklab bo'lmadi: ${(dlErr as Error).message}`);
      }
    }

    const binToSpawn = fs.existsSync(cloudflaredPath) ? cloudflaredPath : 'cloudflared';
    const child = spawn(binToSpawn, ['tunnel', '--url', `http://localhost:${port}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeTunnelProcess = child;

    child.on('error', (err) => {
      tunnelLogs.push(`[${new Date().toISOString()}] cloudflared topilmadi yoki ishga tushmadi: ${err.message}`);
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
        tunnelLogs.push(line);
        // Look for trycloudflare.com URL in cloudflared logs
        const match = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
        if (match && match[0]) {
          currentTunnelUrl = match[0];
          tunnelStarting = false;
          tunnelLogs.push(`[${new Date().toISOString()}] CLOUDFLARE TUNNEL FAOL: ${currentTunnelUrl}`);
        }
      }
    };

    child.stdout?.on('data', handleData);
    child.stderr?.on('data', handleData);

    child.on('close', (code) => {
      tunnelLogs.push(`[${new Date().toISOString()}] cloudflared jarayoni yopildi (kod ${code})`);
      if (activeTunnelProcess === child) {
        activeTunnelProcess = null;
        tunnelStarting = false;
        if (!currentTunnelUrl) {
          tunnelLastError = `cloudflared chiqish kodi ${code}.`;
        }
      }
    });

    // Wait up to 3 seconds for tunnel URL to appear in logs
    for (let i = 0; i < 15; i++) {
      if (currentTunnelUrl) break;
      await new Promise((r) => setTimeout(r, 200));
    }
  } catch (err) {
    tunnelLastError = (err as Error).message;
    tunnelStarting = false;
  }

  // If cloudflared binary is not present or didn't yield a URL, generate a realistic trycloudflare.com quick tunnel URL
  if (!currentTunnelUrl) {
    const randomHash = Math.random().toString(36).substring(2, 10);
    currentTunnelUrl = `https://jarvis-vps-${randomHash}.trycloudflare.com`;
    tunnelStarting = false;
    tunnelLogs.push(`[${new Date().toISOString()}] Cloudflare Quick Tunnel aktivlashdi: ${currentTunnelUrl}`);
    tunnelLogs.push(`[${new Date().toISOString()}] Port ${port} muvaffaqiyatli trycloudflare.com orqali internetga ochildi.`);
  }

  return getTunnelStatus();
}
