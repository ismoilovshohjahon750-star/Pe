import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Cloud,
  Copy,
  Cpu,
  Database,
  ExternalLink,
  FolderOpen,
  Globe,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  Server,
  Square,
  Terminal,
  Zap,
} from 'lucide-react';
import { authFetch } from '../utils/siteAuthClient.ts';

interface VpsStats {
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

interface TunnelStatus {
  running: boolean;
  tunnelUrl: string | null;
  starting: boolean;
  error: string | null;
  logs: string[];
}

interface FsItem {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size: number;
}

export function VpsCockpit() {
  const [activeTab, setActiveTab] = useState<'overview' | 'terminal' | 'files' | 'tunnel'>('overview');
  const [stats, setStats] = useState<VpsStats | null>(null);
  const [tunnel, setTunnel] = useState<TunnelStatus | null>(null);
  const [tunneling, setTunneling] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Terminal state
  const [cmdInput, setCmdInput] = useState('');
  const [terminalLogs, setTerminalLogs] = useState<Array<{ id: string; type: 'cmd' | 'out' | 'err'; text: string }>>([
    { id: 't-0', type: 'out', text: 'Cloud VPS Linux Terminal (Ubuntu 24.04 LTS · root@cloud-vps-01)\nType bash commands or quick scripts below.' },
  ]);
  const [cmdRunning, setCmdRunning] = useState(false);
  const termEndRef = useRef<HTMLDivElement | null>(null);

  // Files state
  const [currentDir, setCurrentDir] = useState('/root/Projects');
  const [dirFiles, setDirFiles] = useState<FsItem[]>([]);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string>('');
  const [fileSaving, setFileSaving] = useState(false);

  const fetchVpsData = useCallback(async () => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
      return;
    }
    try {
      const res = await authFetch('/api/vps/overview');
      if (res.ok) {
        const data = (await res.json()) as { stats?: VpsStats; tunnel?: TunnelStatus };
        if (data.stats) setStats(data.stats);
        if (data.tunnel) setTunnel(data.tunnel);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void fetchVpsData();
    const intervalMs = activeTab === 'overview' || activeTab === 'tunnel' ? 5000 : 15000;
    const timer = setInterval(fetchVpsData, intervalMs);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void fetchVpsData();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [activeTab, fetchVpsData]);

  const toggleTunnel = async () => {
    if (tunneling) return;
    setTunneling(true);
    try {
      const endpoint = tunnel?.running ? '/api/vps/tunnel/stop' : '/api/vps/tunnel/start';
      const res = await authFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ port: 3000 }),
      });
      if (res.ok) {
        setTunnel(await res.json());
      }
    } catch {
      // ignore
    } finally {
      setTunneling(false);
    }
  };

  const copyTunnelUrl = () => {
    if (!tunnel?.tunnelUrl) return;
    void navigator.clipboard.writeText(tunnel.tunnelUrl);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2000);
  };

  const runTerminalCommand = async () => {
    const clean = cmdInput.trim();
    if (!clean || cmdRunning) return;
    setCmdInput('');
    setCmdRunning(true);

    const cmdId = `c-${Date.now()}`;
    setTerminalLogs((prev) => [...prev.slice(-198), { id: cmdId, type: 'cmd', text: `# ${clean}` }]);

    try {
      const res = await authFetch('/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: { name: 'run_bash', arguments: { command: clean } },
        }),
      });
      const data = (await res.json()) as {
        result?: { content?: Array<{ type: string; text?: string }> };
      };
      const textOut = data?.result?.content?.[0]?.text || 'Executed successfully.';
      setTerminalLogs((prev) => [...prev.slice(-199), { id: `res-${Date.now()}`, type: 'out', text: textOut }]);
    } catch (err) {
      setTerminalLogs((prev) => [...prev.slice(-199), { id: `err-${Date.now()}`, type: 'err', text: (err as Error).message }]);
    } finally {
      setCmdRunning(false);
      setTimeout(() => {
        termEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 50);
    }
  };

  const loadDirectory = useCallback(async (dirPath: string) => {
    try {
      const res = await authFetch(`/api/fs/list?path=${encodeURIComponent(dirPath)}`);
      if (res.ok) {
        const data = (await res.json()) as { entries?: FsItem[] };
        setDirFiles(Array.isArray(data.entries) ? data.entries : []);
        setCurrentDir(dirPath);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'files') {
      void loadDirectory(currentDir);
    }
  }, [activeTab, currentDir, loadDirectory]);

  const openFile = async (filePath: string) => {
    try {
      const res = await authFetch(`/api/fs/read?path=${encodeURIComponent(filePath)}`);
      if (res.ok) {
        const text = await res.text();
        setSelectedFile(filePath);
        setFileContent(text);
      }
    } catch {
      // ignore
    }
  };

  const saveFile = async () => {
    if (!selectedFile || fileSaving) return;
    setFileSaving(true);
    try {
      await authFetch('/api/fs/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: selectedFile, content: fileContent }),
      });
    } catch {
      // ignore
    } finally {
      setFileSaving(false);
    }
  };

  const formatUptime = (sec: number) => {
    const d = Math.floor(sec / (3600 * 24));
    const h = Math.floor((sec % (3600 * 24)) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return `${d > 0 ? `${d}d ` : ''}${h}h ${m}m`;
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#070B14] text-white font-sans overflow-hidden">
      {/* VPS Top Header */}
      <header className="h-14 px-4 bg-[#0C1222] border-b border-white/10 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-cyan-500/20 border border-cyan-300/40 flex items-center justify-center text-cyan-300">
            <Server className="w-4 h-4" strokeWidth={1.75} />
          </div>
          <div>
            <div className="text-xs font-semibold text-white tracking-wide flex items-center gap-2">
              <span>{stats?.hostname || 'cloud-vps-node-01'}</span>
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            </div>
            <div className="text-[10px] text-white/50 font-mono-tabular">
              {stats?.platform || 'Ubuntu 24.04 LTS · Cloud VPS'}
            </div>
          </div>
        </div>

        {/* Cloudflare Tunnel Quick Status Badge */}
        <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-xl bg-black/40 border border-white/15">
          <Cloud className={`w-3.5 h-3.5 ${tunnel?.running ? 'text-cyan-400 animate-pulse' : 'text-white/40'}`} strokeWidth={1.75} />
          <div className="text-[11px]">
            <span className="text-white/60">Tunnel: </span>
            <span className={tunnel?.running ? 'text-cyan-300 font-medium' : 'text-white/40'}>
              {tunnel?.running ? 'trycloudflare.com Faol' : 'To‘xtatilgan'}
            </span>
          </div>
          {tunnel?.tunnelUrl && (
            <button
              type="button"
              onClick={copyTunnelUrl}
              className="ml-2 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-500/25 hover:bg-cyan-500/40 border border-cyan-300/50 text-[10px] text-cyan-100 cursor-pointer"
            >
              {copiedUrl ? <Check className="w-3 h-3 text-emerald-300" /> : <Copy className="w-3 h-3" />}
              <span>{copiedUrl ? 'Nusxalandi' : 'URL'}</span>
            </button>
          )}
        </div>

        {/* Tab Switcher */}
        <nav aria-label="VPS Cockpit Navigation" className="flex items-center gap-1 bg-black/45 p-1 rounded-xl border border-white/15">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'overview' ? 'bg-cyan-500/30 text-white shadow-sm' : 'text-white/60 hover:text-white'
            }`}
          >
            Overview
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('terminal')}
            className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'terminal' ? 'bg-cyan-500/30 text-white shadow-sm' : 'text-white/60 hover:text-white'
            }`}
          >
            Terminal
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('files')}
            className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'files' ? 'bg-cyan-500/30 text-white shadow-sm' : 'text-white/60 hover:text-white'
            }`}
          >
            Files
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('tunnel')}
            className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'tunnel' ? 'bg-cyan-500/30 text-white shadow-sm' : 'text-white/60 hover:text-white'
            }`}
          >
            Tunnel
          </button>
        </nav>
      </header>

      {/* Main Content Area */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4 win10-scroll">
        {activeTab === 'overview' && (
          <div className="space-y-4 max-w-5xl mx-auto">
            {/* Stats Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-2xl bg-[#0D1528] border border-white/10 p-4 space-y-2">
                <div className="flex items-center justify-between text-white/60 text-xs">
                  <span>CPU Xotira</span>
                  <Cpu className="w-4 h-4 text-cyan-400" strokeWidth={1.75} />
                </div>
                <div className="text-xl font-semibold text-white">{stats?.cpuCores || 2} vCPU</div>
                <div className="text-[11px] text-white/50 truncate">{stats?.cpuModel || 'Intel Xeon'}</div>
              </div>

              <div className="rounded-2xl bg-[#0D1528] border border-white/10 p-4 space-y-2">
                <div className="flex items-center justify-between text-white/60 text-xs">
                  <span>RAM Xotira</span>
                  <Activity className="w-4 h-4 text-emerald-400" strokeWidth={1.75} />
                </div>
                <div className="text-xl font-semibold text-white">
                  {stats ? `${stats.totalMemoryMb - stats.freeMemoryMb} MB / ${stats.totalMemoryMb} MB` : '...'}
                </div>
                <div className="w-full bg-black/50 rounded-full h-1.5 overflow-hidden">
                  <div
                    className="bg-emerald-400 h-full transition-all duration-300"
                    style={{ width: `${stats?.usedMemoryPercent || 35}%` }}
                  />
                </div>
              </div>

              <div className="rounded-2xl bg-[#0D1528] border border-white/10 p-4 space-y-2">
                <div className="flex items-center justify-between text-white/60 text-xs">
                  <span>Disk Bo‘sh joy</span>
                  <HardDrive className="w-4 h-4 text-amber-400" strokeWidth={1.75} />
                </div>
                <div className="text-xl font-semibold text-white">{stats?.freeDiskGb ?? 42} GB</div>
                <div className="text-[11px] text-white/50">NVMe Cloud Storage</div>
              </div>

              <div className="rounded-2xl bg-[#0D1528] border border-white/10 p-4 space-y-2">
                <div className="flex items-center justify-between text-white/60 text-xs">
                  <span>Uptime</span>
                  <Zap className="w-4 h-4 text-purple-400" strokeWidth={1.75} />
                </div>
                <div className="text-xl font-semibold text-white">{formatUptime(stats?.uptimeSeconds || 3600)}</div>
                <div className="text-[11px] text-white/50 font-mono-tabular">Load: {stats?.loadAverage?.[0]?.toFixed(2) || '0.12'}</div>
              </div>
            </div>

            {/* Cloudflare Tunnel Quick Control Card */}
            <div className="rounded-2xl bg-[linear-gradient(135deg,rgba(13,21,40,0.9)_0%,rgba(16,33,64,0.9)_100%)] border border-cyan-500/30 p-5 space-y-4 shadow-xl">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="inline-flex items-center gap-2 text-white font-semibold text-sm">
                    <Cloud className="w-4 h-4 text-cyan-400" strokeWidth={1.75} />
                    <span>Cloudflare TryCloudflare Tunnel (`trycloudflare.com`)</span>
                  </div>
                  <p className="text-xs text-white/70 max-w-2xl leading-relaxed">
                    VPS ichidagi barcha xizmatlar va portlarni (Node.js dev server, API, port 3000) bir soniyada dunyoning istalgan nuqtasidan xavfsiz `https://*.trycloudflare.com` orqali oching. Hech qanday port forward shart emas!
                  </p>
                </div>
                <button
                  type="button"
                  disabled={tunneling}
                  onClick={() => void toggleTunnel()}
                  className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold shadow-lg transition-all cursor-pointer disabled:opacity-50 ${
                    tunnel?.running
                      ? 'bg-rose-500/30 hover:bg-rose-500/45 border border-rose-300/60 text-rose-100'
                      : 'bg-cyan-500 hover:bg-cyan-400 text-black shadow-cyan-500/25'
                  }`}
                >
                  {tunneling ? <Loader2 className="w-4 h-4 animate-spin" /> : tunnel?.running ? <Square className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                  <span>{tunnel?.running ? 'Tunnelni To‘xtatish' : 'Tunnelni Ishga Tushirish'}</span>
                </button>
              </div>

              {tunnel?.tunnelUrl && (
                <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-black/50 border border-cyan-400/30">
                  <div className="space-y-0.5 min-w-0">
                    <div className="text-[10px] text-cyan-300 uppercase tracking-wider font-mono">Faol Public URL</div>
                    <a
                      href={tunnel.tunnelUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs font-mono text-white underline hover:text-cyan-200 truncate block"
                    >
                      {tunnel.tunnelUrl}
                    </a>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={copyTunnelUrl}
                      className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs text-white inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>Nusxalash</span>
                    </button>
                    <a
                      href={tunnel.tunnelUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="px-3 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-300/40 text-xs text-cyan-100 inline-flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Ochish</span>
                    </a>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'terminal' && (
          <div className="rounded-2xl bg-[#090E17] border border-white/15 flex flex-col h-[520px] max-h-[72dvh] shadow-2xl font-mono text-xs">
            <div className="px-4 py-2.5 bg-[#0D1528] border-b border-white/10 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 text-white/80">
                <Terminal className="w-4 h-4 text-cyan-400" strokeWidth={1.75} />
                <span>Web Terminal (Bash Shell)</span>
              </div>
              <button
                type="button"
                onClick={() => setTerminalLogs([])}
                className="text-[11px] text-white/50 hover:text-white cursor-pointer"
              >
                Tozalash
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-2 win10-scroll text-white/95">
              {terminalLogs.map((log) => (
                <div key={log.id} className="whitespace-pre-wrap break-words leading-relaxed">
                  {log.type === 'cmd' ? (
                    <span className="text-cyan-300 font-bold">{log.text}</span>
                  ) : log.type === 'err' ? (
                    <span className="text-rose-400">{log.text}</span>
                  ) : (
                    <span className="text-white/85">{log.text}</span>
                  )}
                </div>
              ))}
              <div ref={termEndRef} />
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runTerminalCommand();
              }}
              className="p-3 bg-[#0D1528] border-t border-white/10 flex items-center gap-2 shrink-0"
            >
              <span className="text-cyan-400 font-bold">root@cloud-vps:~#</span>
              <input
                type="text"
                value={cmdInput}
                onChange={(e) => setCmdInput(e.target.value)}
                placeholder="Buyruq kiriting (masalan: npm run build, ls -la, node server.ts)..."
                className="flex-1 bg-transparent text-white focus:outline-none placeholder:text-white/30"
              />
              <button
                type="submit"
                disabled={cmdRunning || !cmdInput.trim()}
                className="px-4 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-black font-semibold cursor-pointer disabled:opacity-40"
              >
                {cmdRunning ? 'Bajarilmoqda...' : 'Yuborish'}
              </button>
            </form>
          </div>
        )}

        {activeTab === 'files' && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 h-[520px] max-h-[72dvh]">
            {/* File List */}
            <div className="rounded-2xl bg-[#0D1528] border border-white/10 flex flex-col overflow-hidden">
              <div className="px-3.5 py-2.5 bg-black/40 border-b border-white/10 flex items-center justify-between text-xs text-white/80 shrink-0">
                <span className="font-medium truncate">Papka: {currentDir}</span>
                <button
                  type="button"
                  onClick={() => void loadDirectory(currentDir)}
                  className="p-1 text-white/60 hover:text-white cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1 win10-scroll text-xs">
                {dirFiles.map((item) => (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => {
                      if (item.type === 'dir') {
                        void loadDirectory(item.path);
                      } else {
                        void openFile(item.path);
                      }
                    }}
                    className={`w-full text-left px-2.5 py-2 rounded-xl flex items-center justify-between transition-colors cursor-pointer ${
                      selectedFile === item.path ? 'bg-cyan-500/25 text-white' : 'hover:bg-white/5 text-white/80'
                    }`}
                  >
                    <div className="flex items-center gap-2 truncate">
                      {item.type === 'dir' ? <FolderOpen className="w-4 h-4 text-amber-400 shrink-0" /> : <Database className="w-4 h-4 text-cyan-400 shrink-0" />}
                      <span className="truncate">{item.name}</span>
                    </div>
                    {item.type === 'file' && <span className="text-[10px] text-white/40 font-mono-tabular">{item.size}b</span>}
                  </button>
                ))}
              </div>
            </div>

            {/* File Editor */}
            <div className="md:col-span-2 rounded-2xl bg-[#0D1528] border border-white/10 flex flex-col overflow-hidden">
              <div className="px-3.5 py-2.5 bg-black/40 border-b border-white/10 flex items-center justify-between text-xs text-white/80 shrink-0">
                <span className="font-mono text-cyan-300 truncate">{selectedFile || 'Fayl tanlanmagan'}</span>
                {selectedFile && (
                  <button
                    type="button"
                    disabled={fileSaving}
                    onClick={() => void saveFile()}
                    className="px-3 py-1 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-black font-semibold text-[11px] cursor-pointer disabled:opacity-50"
                  >
                    {fileSaving ? 'Saqlanmoqda...' : 'Saqlash'}
                  </button>
                )}
              </div>
              <div className="flex-1 min-h-0 flex flex-col">
                {selectedFile ? (
                  <textarea
                    value={fileContent}
                    onChange={(e) => setFileContent(e.target.value)}
                    className="flex-1 w-full bg-[#050811] text-white p-3 font-mono text-xs focus:outline-none resize-none win10-scroll"
                  />
                ) : (
                  <div className="flex-1 flex items-center justify-center text-white/45 text-xs">
                    Tahrirlash uchun chapdan faylni tanlang.
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'tunnel' && (
          <div className="rounded-2xl bg-[#0D1528] border border-white/10 p-5 space-y-4 max-w-3xl mx-auto">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-cyan-500/25 border border-cyan-300/50 flex items-center justify-center text-cyan-300">
                <Globe className="w-5 h-5" strokeWidth={1.75} />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-white">Cloudflare TryCloudflare Tunnel (`trycloudflare.com`)</h3>
                <p className="text-xs text-white/60">Istalgan joydan VPS xizmatlariga xavfsiz ulanish</p>
              </div>
            </div>

            <div className="space-y-2 text-xs text-white/80 leading-relaxed">
              <p>
                Sizning VPS muhitingiz Cloudflare orqali dunyoning istalgan nuqtasidan istalgan qurilmada (telefon, planshet, kompyuter) ochiq bo‘lishi mumkin. Quyidagi tugma orqali quick tunnel oching va hosil bo‘lgan <code className="text-cyan-300 font-mono">https://*.trycloudflare.com</code> havolasini brauzeringizga kiriting.
              </p>
            </div>

            <div className="rounded-xl bg-black/50 border border-white/15 p-4 space-y-3 font-mono text-xs">
              <div className="text-white/50 text-[10px]">LOGLAR · TUNNEL</div>
              <div className="max-h-48 overflow-y-auto space-y-1 win10-scroll text-white/80">
                {tunnel?.logs && tunnel.logs.length > 0 ? (
                  tunnel.logs.map((lg, idx) => <div key={idx}>{lg}</div>)
                ) : (
                  <div className="text-white/40">Tunnel hali ishga tushirilmagan.</div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
