import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { shouldSendToWsClient, type ExecutionTarget } from './src/desktop/bridge.ts';
import type { AppId } from './src/desktop/types.ts';
import { desktopStore } from './src/server/desktopStore.ts';
import { ensureDriveSeeded, makeWinDir } from './src/server/filesystem.ts';
import {
  getMcpToolManifest,
  handleJsonRpcMessage,
  handleLegacySseGet,
  handleLegacySsePost,
  handleStreamableMcpGet,
  handleStreamableMcpPost,
} from './src/server/mcp.ts';
import { realLinuxDesktop } from './src/server/realLinuxDesktop.ts';
import { realWin10Bridge } from './src/server/realWin10Bridge.ts';
import { renderDesktopPngBase64 } from './src/server/screenshot.ts';
import {
  buildCSharpPcAgentSource,
  buildExeBuilderBatchScript,
} from './src/server/pcAgentExeBuilder.ts';
import { buildKaliLinuxSetupScript } from './src/server/kaliAgentScript.ts';
import { buildPhoneAgentPython } from './src/server/phoneAgentPython.ts';
import { buildPhoneSetupScript } from './src/server/phoneAgentScript.ts';
import { buildPythonPcAgent } from './src/server/pcAgentPython.ts';
import { buildWindows10AgentPs1 } from './src/server/win10AgentScript.ts';
import { sharedKeyPool } from './src/server/aiProviders.ts';
import {
  formatGeminiError,
  resetGeminiLocationBlock,
  runJarvisChat,
  synthesizeJarvisSpeech,
  transcribeJarvisAudio,
  type JarvisChatMessage,
} from './src/server/jarvis.ts';
import {
  deleteCloudKnowledge,
  getPsychProfile,
  listCloudKnowledge,
  runAutonomousSelfTraining,
  searchCloudKnowledge,
} from './src/server/jarvisMemory.ts';
import { defaultTaskManager } from './src/server/jarvisTask.ts';
import {
  getVpsSystemStats,
  getTunnelStatus,
  startCloudflareTunnel,
  stopCloudflareTunnel,
} from './src/server/vpsManager.ts';
import { getSettingsKeys, saveSettingsKeys } from './src/server/settingsManager.ts';
import {
  checkUnlockRateLimit,
  clearUnlockFailures,
  extractBearerToken,
  getVerifiedSessionUser,
  issueSiteSessionToken,
  recordUnlockFailure,
  revokeSiteSessionToken,
  verifyFirebaseIdTokenWithLookup,
  verifyOperatorCredentials,
  verifySiteSessionToken,
} from './src/server/siteAuth.ts';
import {
  deleteUserNote,
  getUserPersonalization,
  saveUserPersonalization,
  upsertUserNote,
} from './src/server/userProfileStore.ts';

const PORT = Number(process.env.PORT) || 3000;

function safeSseWrite(res: express.Response, chunk: string): boolean {
  if (res.writableEnded || res.destroyed) return false;
  try {
    res.write(chunk);
    return true;
  } catch {
    return false;
  }
}

process.on('unhandledRejection', (reason) => {
  console.error('[Server] Unhandled promise rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Server] Uncaught exception:', err);
});

function readFirebaseApiKey(): string {
  try {
    const raw = fs.readFileSync(path.resolve(process.cwd(), 'firebase-applet-config.json'), 'utf8');
    const parsed = JSON.parse(raw) as { apiKey?: string };
    return String(parsed.apiKey || '').trim();
  } catch {
    return '';
  }
}

const FIREBASE_WEB_API_KEY = readFirebaseApiKey();

function getClientKey(req: express.Request): string {
  const fwd = String(req.headers['x-forwarded-for'] || '')
    .split(',')[0]
    .trim();
  return fwd || req.ip || 'local';
}

const PUBLIC_API_PATHS = new Set<string>([
  '/api/auth/login',
  '/api/auth/google',
  '/api/auth/me',
  '/api/auth/logout',
  '/api/real-win10-agent.ps1',
  '/api/real-pc-agent.py',
  '/api/real-pc-agent.cs',
  '/api/real-pc-agent-builder.bat',
  '/api/kali-agent.sh',
  '/api/real-phone-agent.py',
  '/api/phone-agent.sh',
]);

async function startServer() {
  ensureDriveSeeded();
  const app = express();
  app.use(express.json({ limit: '16mb' }));

  // CORS & cache headers for MCP + API security
  app.use((req, res, next) => {
    const isMcpEndpoint =
      req.path === '/mcp' || req.path === '/sse' || req.path === '/messages';
    if (isMcpEndpoint) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Mcp-Session-Id');
      res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
    }
    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Require verified session token for protected /api/* routes
  app.use('/api', (req, res, next) => {
    const fullPath = req.originalUrl.split('?')[0];
    if (PUBLIC_API_PATHS.has(fullPath)) {
      next();
      return;
    }
    const token = extractBearerToken(req.headers.authorization);
    const sessionUser = getVerifiedSessionUser(token);
    if (!sessionUser) {
      res.status(401).json({ error: 'Kirish talab qilinadi. Avval tizimga kiring.' });
      return;
    }
    next();
  });

  // --- Operator Authentication & Personalization Routes ---
  app.post('/api/auth/login', (req, res) => {
    const clientKey = getClientKey(req);
    const rate = checkUnlockRateLimit(clientKey);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Juda ko‘p noto‘g‘ri urinish. ${rate.retryAfterSec} soniyadan keyin qayta urining.`,
      });
      return;
    }

    const email = String(req.body?.email || '');
    const password = String(req.body?.password || '');
    const check = verifyOperatorCredentials(email, password);
    if (!check.ok) {
      recordUnlockFailure(clientKey);
      res.status(check.status).json({ error: check.error, reason: check.reason });
      return;
    }

    clearUnlockFailures(clientKey);
    const operator = {
      email: check.operator.email,
      fullName: check.operator.fullName,
      role: check.operator.role,
      authMethod: 'password' as const,
    };
    const { token, expiresAt } = issueSiteSessionToken(undefined, operator);
    const profile = getUserPersonalization(operator.email);
    res.json({
      token,
      expiresAt,
      user: operator,
      profile,
    });
  });

  app.post('/api/auth/google', async (req, res) => {
    const clientKey = getClientKey(req);
    const rate = checkUnlockRateLimit(clientKey);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Juda ko‘p noto‘g‘ri urinish. ${rate.retryAfterSec} soniyadan keyin qayta urining.`,
      });
      return;
    }

    const idToken = String(req.body?.idToken || '');
    try {
      const check = await verifyFirebaseIdTokenWithLookup(idToken, FIREBASE_WEB_API_KEY);
      if (!check.ok) {
        recordUnlockFailure(clientKey);
        res.status(check.status).json({ error: check.error });
        return;
      }

      clearUnlockFailures(clientKey);
      const operator = {
        email: check.operator.email,
        fullName: check.operator.fullName,
        role: check.operator.role,
        authMethod: 'firebase_google' as const,
        firebaseUid: check.operator.firebaseUid,
      };
      const { token, expiresAt } = issueSiteSessionToken(undefined, operator);
      const profile = getUserPersonalization(operator.email);
      res.json({
        token,
        expiresAt,
        user: operator,
        profile,
      });
    } catch {
      res.status(502).json({ error: 'Firebase autentifikatsiyasini tekshirib bo‘lmadi.' });
    }
  });

  app.get('/api/auth/me', (req, res) => {
    const token = extractBearerToken(req.headers.authorization);
    const user = getVerifiedSessionUser(token);
    if (!user) {
      res.status(401).json({ authenticated: false, error: 'Sessiya faol emas.' });
      return;
    }
    const profile = getUserPersonalization(user.email);
    res.json({ authenticated: true, user, profile });
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = extractBearerToken(req.headers.authorization);
    if (token) {
      revokeSiteSessionToken(token);
    }
    res.json({ ok: true });
  });

  app.get('/api/user/profile', (req, res) => {
    const user = getVerifiedSessionUser(extractBearerToken(req.headers.authorization));
    if (!user) {
      res.status(401).json({ error: 'Kirish talab qilinadi.' });
      return;
    }
    res.json({ user, ...getUserPersonalization(user.email) });
  });

  app.put('/api/user/profile', (req, res) => {
    const user = getVerifiedSessionUser(extractBearerToken(req.headers.authorization));
    if (!user) {
      res.status(401).json({ error: 'Kirish talab qilinadi.' });
      return;
    }
    try {
      const updated = saveUserPersonalization(user.email, req.body || {});
      res.json({ ok: true, settings: updated });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/user/notes', (req, res) => {
    const user = getVerifiedSessionUser(extractBearerToken(req.headers.authorization));
    if (!user) {
      res.status(401).json({ error: 'Kirish talab qilinadi.' });
      return;
    }
    try {
      const notes = upsertUserNote(user.email, req.body || {});
      res.json({ ok: true, notes });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/user/notes/:id', (req, res) => {
    const user = getVerifiedSessionUser(extractBearerToken(req.headers.authorization));
    if (!user) {
      res.status(401).json({ error: 'Kirish talab qilinadi.' });
      return;
    }
    try {
      const notes = deleteUserNote(user.email, String(req.params.id || ''));
      res.json({ ok: true, notes });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // --- Model Context Protocol (MCP) Endpoints ---
  app.post('/mcp', (req, res) => {
    void handleStreamableMcpPost(req, res);
  });
  app.get('/mcp', (req, res) => {
    handleStreamableMcpGet(req, res);
  });
  app.delete('/mcp', (_req, res) => {
    res.status(200).json({ closed: true });
  });
  app.get('/sse', (req, res) => {
    handleLegacySseGet(req, res);
  });
  app.post('/messages', (req, res) => {
    void handleLegacySsePost(req, res);
  });

  // --- Desktop & Filesystem REST APIs ---
  app.get('/api/state', (_req, res) => {
    res.json(desktopStore.getState());
  });

  app.get('/api/mcp-info', (_req, res) => {
    const state = desktopStore.getState();
    res.json({
      serverName: 'claude-linux-desktop-mcp',
      protocolVersion: '2025-03-26',
      authEnabled: state.authEnabled,
      token: state.authEnabled ? desktopStore.getAuthToken() : null,
      tools: getMcpToolManifest(),
    });
  });

  app.get('/api/real-win10/status', (_req, res) => {
    res.json({
      target: realWin10Bridge.getExecutionTarget(),
      agent: realWin10Bridge.getStatus(),
      linux: realLinuxDesktop.getStatus(),
    });
  });

  app.post('/api/real-win10/target', (req, res) => {
    const raw = req.body?.target;
    const target: ExecutionTarget =
      raw === 'real-win10' ? 'real-win10' : raw === 'linux' ? 'linux' : 'sandbox';
    const updated = realWin10Bridge.setExecutionTarget(target);
    res.json({ target: updated });
  });

  app.get('/api/real-win10/frame', (_req, res) => {
    res.json({
      target: realWin10Bridge.getExecutionTarget(),
      status: realWin10Bridge.getStatus(),
      frame: realWin10Bridge.getLatestFrame(),
    });
  });

  app.post('/api/real-win10/disconnect', async (_req, res) => {
    try {
      const result = await realWin10Bridge.disconnectAgent();
      desktopStore.logActivity(
        'system',
        'real_win10_agent',
        'Real Windows PC disconnected',
        'Agent stopped; run JarvisPcAgent-Setup.bat again to reconnect',
        'ok',
        2,
      );
      res.json({
        ok: true,
        ...result,
        status: realWin10Bridge.getStatus(),
        target: realWin10Bridge.getExecutionTarget(),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: (err as Error).message });
    }
  });

  app.get('/api/linux/status', (_req, res) => {
    res.json({
      status: realLinuxDesktop.getStatus(),
      frame: realLinuxDesktop.getLatestFrame(),
    });
  });

  app.get('/api/linux/frame', (_req, res) => {
    res.json({
      status: realLinuxDesktop.getStatus(),
      frame: realLinuxDesktop.getLatestFrame(),
    });
  });

  app.post('/api/linux/restart', async (_req, res) => {
    const status = await realLinuxDesktop.restart();
    res.json({ status });
  });

  app.post('/api/desktop/input', async (req, res) => {
    try {
      const msg = (req.body || {}) as { type?: string; [k: string]: unknown };
      switch (msg.type) {
        case 'user:linux_click':
          await realLinuxDesktop.click(
            Number(msg.x ?? 0),
            Number(msg.y ?? 0),
            msg.button === 'right' || msg.button === 'double' ? msg.button : 'left',
          );
          break;
        case 'user:linux_scroll':
          await realLinuxDesktop.scroll(
            Number(msg.x ?? 640),
            Number(msg.y ?? 360),
            Number(msg.deltaY ?? 0),
          );
          break;
        case 'user:linux_type':
          await realLinuxDesktop.typeText(String(msg.text ?? ''), Boolean(msg.enter));
          break;
        case 'user:linux_key':
          await realLinuxDesktop.pressKey(String(msg.key ?? 'Return'));
          break;
        case 'user:real_move':
          if (realWin10Bridge.getStatus().connected) {
            await realWin10Bridge.executeOnAgent('desktop_move', {
              x: Number(msg.x ?? 0),
              y: Number(msg.y ?? 0),
            });
          }
          break;
        case 'user:real_drag':
          if (realWin10Bridge.getStatus().connected) {
            await realWin10Bridge.executeOnAgent('desktop_drag', {
              startX: Number(msg.startX ?? 0),
              startY: Number(msg.startY ?? 0),
              endX: Number(msg.endX ?? 0),
              endY: Number(msg.endY ?? 0),
              button: msg.button === 'right' ? 'right' : 'left',
            });
          }
          break;
        case 'user:real_click':
          if (realWin10Bridge.getStatus().connected) {
            await realWin10Bridge.executeOnAgent('desktop_click', {
              x: Number(msg.x ?? 0),
              y: Number(msg.y ?? 0),
              button: msg.button === 'right' || msg.button === 'double' ? msg.button : 'left',
            });
          }
          break;
        case 'user:real_scroll':
          if (realWin10Bridge.getStatus().connected) {
            const rawDir = String(msg.direction ?? '');
            const direction =
              rawDir === 'up' || rawDir === 'down' || rawDir === 'left' || rawDir === 'right'
                ? rawDir
                : Number(msg.deltaY ?? 0) > 0
                  ? 'down'
                  : 'up';
            const rawClicks = Number(msg.clicks ?? 3);
            const clicks = Number.isFinite(rawClicks)
              ? Math.max(1, Math.min(12, Math.round(rawClicks)))
              : 3;
            await realWin10Bridge.executeOnAgent('desktop_scroll', {
              x: Number(msg.x ?? 640),
              y: Number(msg.y ?? 360),
              direction,
              clicks,
            });
          }
          break;
        case 'user:real_type':
          if (realWin10Bridge.getStatus().connected) {
            await realWin10Bridge.executeOnAgent('desktop_type', {
              text: String(msg.text ?? ''),
              enter: Boolean(msg.enter),
            });
          }
          break;
        case 'user:real_key':
          if (realWin10Bridge.getStatus().connected) {
            await realWin10Bridge.executeOnAgent('desktop_key', {
              key: String(msg.key ?? 'Enter'),
            });
          }
          break;
        case 'user:real_unlock':
          if (realWin10Bridge.getStatus().connected) {
            const out = await realWin10Bridge.executeOnAgent('unlock_pc', {
              pin: typeof msg.pin === 'string' ? msg.pin : '',
              wake: msg.wake !== false,
            });
            res.json({ ok: true, result: out });
            return;
          }
          res.status(400).json({ ok: false, error: 'Real Windows PC ulangan emas.' });
          return;
        case 'user:phone_action':
          if (realWin10Bridge.getStatus().connected) {
            const out = await realWin10Bridge.executeOnAgent('phone_action', {
              action: String(msg.action ?? 'next_reel'),
            });
            res.json({ ok: true, result: out });
            return;
          }
          res.status(400).json({ ok: false, error: 'Telefon ulangan emas.' });
          return;
        case 'user:instagram_auto_skip':
          if (realWin10Bridge.getStatus().connected) {
            const out = await realWin10Bridge.executeOnAgent('instagram_auto_skip', {
              ...(typeof msg.enabled === 'boolean' ? { enabled: msg.enabled } : {}),
              ...(typeof msg.mode === 'string' ? { mode: msg.mode } : {}),
              ...(msg.fallbackIntervalSec !== undefined
                ? { fallbackIntervalSec: Number(msg.fallbackIntervalSec) }
                : {}),
              ...(msg.resetCounter ? { resetCounter: true } : {}),
            });
            res.json({ ok: true, result: out });
            return;
          }
          res.status(400).json({ ok: false, error: 'Telefon ulangan emas.' });
          return;
        default:
          res.status(400).json({ ok: false, error: 'Unsupported input action' });
          return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ ok: false, error: (err as Error).message });
    }
  });

  const getRequestOriginInfo = (req: express.Request) => {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`)
      .split(',')[0]
      .trim();
    const fwdProto = String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const cfVisitor = String(req.headers['cf-visitor'] || '').toLowerCase();
    const isHttps =
      fwdProto === 'https' ||
      req.protocol === 'https' ||
      cfVisitor.includes('https') ||
      /\.(trycloudflare\.com|up\.railway\.app|run\.app)(:\d+)?$/i.test(host);
    return {
      host,
      httpProto: isHttps ? 'https' : 'http',
      wsProto: isHttps ? 'wss' : 'ws',
    };
  };

  app.get('/api/real-win10-agent.ps1', (req, res) => {
    realWin10Bridge.allowReconnect();
    const { host, wsProto } = getRequestOriginInfo(req);
    const state = desktopStore.getState();
    const token = state.authEnabled ? desktopStore.getAuthToken() : null;
    const script = buildWindows10AgentPs1(`${wsProto}://${host}/agent-ws`, token);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'inline; filename="win10-claude-agent.ps1"');
    res.send(script);
  });

  app.get('/api/real-pc-agent.py', (req, res) => {
    realWin10Bridge.allowReconnect();
    const { host, wsProto } = getRequestOriginInfo(req);
    const state = desktopStore.getState();
    const token = state.authEnabled ? desktopStore.getAuthToken() : null;
    const script = buildPythonPcAgent(`${wsProto}://${host}/agent-ws`, token);
    res.setHeader('Content-Type', 'text/x-python; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="real-pc-agent.py"');
    res.send(script);
  });

  app.get('/api/real-pc-agent.cs', (req, res) => {
    realWin10Bridge.allowReconnect();
    const { host, wsProto } = getRequestOriginInfo(req);
    const state = desktopStore.getState();
    const token = state.authEnabled ? desktopStore.getAuthToken() : null;
    const source = buildCSharpPcAgentSource(`${wsProto}://${host}/agent-ws`, token);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="JarvisPcAgent.cs"');
    res.send(source);
  });

  app.get('/api/real-pc-agent-builder.bat', (req, res) => {
    realWin10Bridge.allowReconnect();
    const { host, httpProto } = getRequestOriginInfo(req);
    const bat = buildExeBuilderBatchScript(`${httpProto}://${host}`);
    res.setHeader('Content-Type', 'application/x-msdos-program; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="JarvisPcAgent-Setup.bat"');
    res.send(bat);
  });

  app.get('/api/kali-agent.sh', (req, res) => {
    realWin10Bridge.allowReconnect();
    const { host, httpProto } = getRequestOriginInfo(req);
    const sh = buildKaliLinuxSetupScript(`${httpProto}://${host}`);
    res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="jarvis-kali-agent.sh"');
    res.send(sh);
  });

  app.get('/api/real-phone-agent.py', (req, res) => {
    realWin10Bridge.allowReconnect();
    const { host, wsProto } = getRequestOriginInfo(req);
    const state = desktopStore.getState();
    const token = state.authEnabled ? desktopStore.getAuthToken() : null;
    const script = buildPhoneAgentPython(`${wsProto}://${host}/agent-ws`, token);
    res.setHeader('Content-Type', 'text/x-python; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="real-phone-agent.py"');
    res.send(script);
  });

  app.get('/api/phone-agent.sh', (req, res) => {
    realWin10Bridge.allowReconnect();
    const { host, httpProto } = getRequestOriginInfo(req);
    const sh = buildPhoneSetupScript(`${httpProto}://${host}`);
    res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="jarvis-phone-agent.sh"');
    res.send(sh);
  });

  app.post('/api/mcp-auth', (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    const updated = desktopStore.setAuthEnabled(enabled);
    res.json({
      authEnabled: updated.authEnabled,
      token: updated.authEnabled ? desktopStore.getAuthToken() : null,
    });
  });

  app.post('/api/jarvis/chat', async (req, res) => {
    const wantsStream =
      req.body?.stream === true ||
      String(req.headers.accept || '').includes('text/event-stream');

    const message = String(req.body?.message || '').trim();
    const history = Array.isArray(req.body?.history)
      ? (req.body.history as JarvisChatMessage[])
      : [];

    if (!message) {
      res.status(400).json({ error: 'Xabar bo‘sh bo‘lmasligi kerak.' });
      return;
    }

    const sessionUser = getVerifiedSessionUser(extractBearerToken(req.headers.authorization));
    const userContext = sessionUser
      ? getUserPersonalization(sessionUser.email).settings
      : null;

    if (wantsStream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.flushHeaders?.();
      res.on('error', () => {});
      safeSseWrite(res, ': connected\n\n');
      const sendSse = (event: string, data: unknown) => {
        safeSseWrite(res, `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      try {
        const result = await runJarvisChat(
          message,
          history,
          (ev) => {
            sendSse(ev.type, ev);
          },
          userContext,
        );
        sendSse('done', result);
      } catch (err) {
        const formatted = formatGeminiError(err);
        sendSse('error', { status: formatted.status, error: formatted.message });
      } finally {
        if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
      }
      return;
    }

    try {
      const result = await runJarvisChat(message, history, undefined, userContext);
      res.json(result);
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/jarvis/transcribe', async (req, res) => {
    try {
      const audioBase64 = String(req.body?.audioBase64 || '');
      const mimeType = String(req.body?.mimeType || 'audio/webm');
      if (!audioBase64) {
        res.status(400).json({ error: 'Audio ma‘lumot topilmadi.' });
        return;
      }
      const text = await transcribeJarvisAudio(audioBase64, mimeType);
      res.json({ text });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/jarvis/tts', async (req, res) => {
    try {
      const text = String(req.body?.text || '').trim();
      if (!text) {
        res.status(400).json({ error: 'Ovozga aylantirish uchun matn bo‘sh bo‘lmasligi kerak.' });
        return;
      }
      const result = await synthesizeJarvisSpeech(text);
      res.json(result);
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.get('/api/jarvis/task/:id', (req, res) => {
    const task = defaultTaskManager.getTask(String(req.params.id || ''));
    if (!task) {
      res.status(404).json({ error: 'Vazifa sessiyasi topilmadi.' });
      return;
    }
    res.json({ task });
  });

  app.post('/api/jarvis/task/start', async (req, res) => {
    const goal = String(req.body?.goal || '').trim();
    if (!goal) {
      res.status(400).json({ error: 'Vazifa matni bo‘sh bo‘lmasligi kerak.' });
      return;
    }

    const wantsStream =
      req.body?.stream === true ||
      String(req.headers.accept || '').includes('text/event-stream');

    const sessionUser = getVerifiedSessionUser(extractBearerToken(req.headers.authorization));
    const userContext = sessionUser
      ? getUserPersonalization(sessionUser.email).settings
      : null;

    if (wantsStream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.flushHeaders?.();
      res.on('error', () => {});
      safeSseWrite(res, ': connected\n\n');
      const heartbeat = setInterval(() => {
        if (!safeSseWrite(res, ': ping\n\n')) {
          clearInterval(heartbeat);
        }
      }, 12000);
      req.on('close', () => clearInterval(heartbeat));
      const sendSse = (event: string, data: unknown) => {
        safeSseWrite(res, `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      try {
        const task = await defaultTaskManager.startTask(
          goal,
          (ev) => {
            sendSse(ev.type, ev);
          },
          userContext,
        );
        sendSse('done', { task });
      } catch (err) {
        const formatted = formatGeminiError(err);
        sendSse('error', { status: formatted.status, error: formatted.message });
      } finally {
        clearInterval(heartbeat);
        if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
      }
      return;
    }

    try {
      const task = await defaultTaskManager.startTask(goal, undefined, userContext);
      res.json({ task });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/jarvis/task/respond', async (req, res) => {
    const taskId = String(req.body?.taskId || '').trim();
    const action = req.body?.action as
      | 'answer_clarification'
      | 'approve'
      | 'revise'
      | 'reverify'
      | 'cancel';
    if (!taskId || !action) {
      res.status(400).json({ error: 'taskId va action majburiy.' });
      return;
    }

    const payload = {
      action,
      answers:
        req.body?.answers && typeof req.body.answers === 'object'
          ? (req.body.answers as Record<string, string>)
          : undefined,
      notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
      feedback: typeof req.body?.feedback === 'string' ? req.body.feedback : undefined,
    };

    const wantsStream =
      req.body?.stream === true ||
      String(req.headers.accept || '').includes('text/event-stream');

    if (wantsStream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.flushHeaders?.();
      res.on('error', () => {});
      safeSseWrite(res, ': connected\n\n');
      const heartbeat = setInterval(() => {
        if (!safeSseWrite(res, ': ping\n\n')) {
          clearInterval(heartbeat);
        }
      }, 12000);
      req.on('close', () => clearInterval(heartbeat));
      const sendSse = (event: string, data: unknown) => {
        safeSseWrite(res, `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      try {
        const task = await defaultTaskManager.respondTask(taskId, payload, (ev) => {
          sendSse(ev.type, ev);
        });
        sendSse('done', { task });
      } catch (err) {
        const formatted = formatGeminiError(err);
        sendSse('error', { status: formatted.status, error: formatted.message });
      } finally {
        clearInterval(heartbeat);
        if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
      }
      return;
    }

    try {
      const task = await defaultTaskManager.respondTask(taskId, payload);
      res.json({ task });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.get('/api/jarvis/memory', (req, res) => {
    const sessionUser = getVerifiedSessionUser(extractBearerToken(req.headers.authorization));
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const profile = getPsychProfile(sessionUser?.email);
    if (q) {
      const found = searchCloudKnowledge(q, undefined, 40);
      res.json({ entries: found.entries, totalCount: found.totalCount, profile });
      return;
    }
    const entries = listCloudKnowledge(60);
    res.json({ entries, totalCount: entries.length, profile });
  });

  app.delete('/api/jarvis/memory/:id', (req, res) => {
    const id = String(req.params.id || '').trim();
    if (!id) {
      res.status(400).json({ error: 'Bilim ID si ko‘rsatilmagan.' });
      return;
    }
    const removed = deleteCloudKnowledge(id);
    if (!removed) {
      res.status(404).json({ error: 'Bilim yozuvi topilmadi.' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/jarvis/self-train', async (req, res) => {
    const topic = String(req.body?.topic || '').trim();
    const depth = req.body?.depth === 'deep' ? 'deep' : 'standard';
    if (!topic) {
      res.status(400).json({ error: 'O‘qitish uchun mavzu kiritilishi shart.' });
      return;
    }
    const sessionUser = getVerifiedSessionUser(extractBearerToken(req.headers.authorization));
    const wantsStream =
      req.body?.stream === true ||
      String(req.headers.accept || '').includes('text/event-stream');

    if (wantsStream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.flushHeaders?.();
      res.on('error', () => {});
      safeSseWrite(res, ': connected\n\n');
      const sendSse = (event: string, data: unknown) => {
        safeSseWrite(res, `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      try {
        const result = await runAutonomousSelfTraining({
          topic,
          depth,
          ownerEmail: sessionUser?.email,
          onProgress: (ev) => sendSse('progress', ev),
        });
        sendSse('done', result);
      } catch (err) {
        const formatted = formatGeminiError(err);
        sendSse('error', { status: formatted.status, error: formatted.message });
      } finally {
        if (!res.writableEnded && !res.destroyed) res.end();
      }
      return;
    }

    try {
      const result = await runAutonomousSelfTraining({
        topic,
        depth,
        ownerEmail: sessionUser?.email,
      });
      res.json(result);
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.get('/api/settings/keys', (_req, res) => {
    try {
      const keys = getSettingsKeys();
      res.json(keys);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/settings/keys', (req, res) => {
    try {
      const geminiKeys = Array.isArray(req.body?.geminiKeys) ? req.body.geminiKeys : undefined;
      const groqKeys = Array.isArray(req.body?.groqKeys) ? req.body.groqKeys : undefined;
      const openRouterKeys = Array.isArray(req.body?.openRouterKeys) ? req.body.openRouterKeys : undefined;
      saveSettingsKeys({ geminiKeys, groqKeys, openRouterKeys });
      sharedKeyPool.clear();
      resetGeminiLocationBlock();
      res.json({ ok: true, keys: getSettingsKeys() });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/screenshot.png', (_req, res) => {
    const base64 = renderDesktopPngBase64(desktopStore.getState());
    const buf = Buffer.from(base64, 'base64');
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  });

  app.get('/api/fs/list', (req, res) => {
    try {
      const winPath = typeof req.query.path === 'string' ? req.query.path : 'C:\\Users\\Claude\\Desktop';
      res.json(desktopStore.fsList(winPath));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/fs/read', (req, res) => {
    try {
      const winPath = String(req.query.path || '');
      res.json(desktopStore.fsRead(winPath));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/fs/write', (req, res) => {
    try {
      const winPath = String(req.body?.path || '');
      const content = String(req.body?.content ?? '');
      res.json(desktopStore.fsWrite(winPath, content));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/fs/mkdir', (req, res) => {
    try {
      const winPath = String(req.body?.path || '');
      res.json(makeWinDir(winPath));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/fs/delete', (req, res) => {
    try {
      const winPath = String(req.query.path || req.body?.path || '');
      res.json(desktopStore.fsDelete(winPath));
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/vps/stats', (_req, res) => {
    try {
      res.json(getVpsSystemStats());
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/vps/overview', (_req, res) => {
    try {
      res.json({
        stats: getVpsSystemStats(),
        tunnel: getTunnelStatus(),
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/vps/tunnel', (_req, res) => {
    try {
      res.json(getTunnelStatus());
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/vps/tunnel/start', async (req, res) => {
    try {
      const requestedPort = Number(req.body?.port);
      const port =
        Number.isFinite(requestedPort) && requestedPort > 0
          ? requestedPort === 3000 && PORT !== 3000
            ? PORT
            : requestedPort
          : PORT;
      const status = await startCloudflareTunnel(port);
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/vps/tunnel/stop', (_req, res) => {
    try {
      stopCloudflareTunnel();
      res.json(getTunnelStatus());
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Live MCP end-to-end demonstration (executes genuine JSON-RPC MCP tool calls)
  app.post('/api/demo-mcp', async (_req, res) => {
    res.json({ started: true });
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
    try {
      if (realWin10Bridge.getExecutionTarget() === 'linux' && realLinuxDesktop.getStatus().running) {
        await handleJsonRpcMessage({
          jsonrpc: '2.0',
          id: 'demo-linux-1',
          method: 'tools/call',
          params: { name: 'desktop_move', arguments: { x: 460, y: 260 } },
        });
        await delay(300);

        await handleJsonRpcMessage({
          jsonrpc: '2.0',
          id: 'demo-linux-2',
          method: 'tools/call',
          params: {
            name: 'file_write',
            arguments: {
              path: '/root/Desktop/claude_live.mjs',
              content:
                'import os from "node:os";\nconsole.log("Claude AI MCP Live on Real Linux!");\nconsole.log("Kernel:", os.type(), os.release(), os.arch());\nconsole.log("Sum 19 + 23 =", 19 + 23);\n',
              openInNotepad: true,
            },
          },
        });
        await delay(450);

        await handleJsonRpcMessage({
          jsonrpc: '2.0',
          id: 'demo-linux-3',
          method: 'tools/call',
          params: {
            name: 'run_powershell',
            arguments: { command: 'uname -a && node /root/Desktop/claude_live.mjs' },
          },
        });
        await delay(350);

        await handleJsonRpcMessage({
          jsonrpc: '2.0',
          id: 'demo-linux-4',
          method: 'tools/call',
          params: { name: 'open_app', arguments: { app: 'calculator' } },
        });
        await delay(500);

        await handleJsonRpcMessage({
          jsonrpc: '2.0',
          id: 'demo-linux-5',
          method: 'tools/call',
          params: { name: 'desktop_screenshot', arguments: {} },
        });
        return;
      }

      await handleJsonRpcMessage({
        jsonrpc: '2.0',
        id: 'demo-1',
        method: 'tools/call',
        params: { name: 'desktop_move', arguments: { x: 420, y: 240 } },
      });
      await delay(350);

      await handleJsonRpcMessage({
        jsonrpc: '2.0',
        id: 'demo-2',
        method: 'tools/call',
        params: {
          name: 'file_write',
          arguments: {
            path: 'C:\\Users\\Claude\\Projects\\mcp_live_check.js',
            content:
              'console.log("Claude AI MCP Live Verification");\nconsole.log("OS: Windows 10 Pro (Build 19045)");\nconsole.log("Sum 19 + 23 =", 19 + 23);\n',
            openInNotepad: true,
          },
        },
      });
      await delay(450);

      await handleJsonRpcMessage({
        jsonrpc: '2.0',
        id: 'demo-3',
        method: 'tools/call',
        params: {
          name: 'run_powershell',
          arguments: { command: 'node C:\\Users\\Claude\\Projects\\mcp_live_check.js' },
        },
      });
      await delay(450);

      await handleJsonRpcMessage({
        jsonrpc: '2.0',
        id: 'demo-4',
        method: 'tools/call',
        params: {
          name: 'paint_draw',
          arguments: {
            color: '#0078D4',
            width: 5,
            clearFirst: true,
            points: [
              { x: 140, y: 180 },
              { x: 240, y: 90 },
              { x: 340, y: 180 },
              { x: 440, y: 90 },
              { x: 540, y: 180 },
            ],
          },
        },
      });
    } catch {
      // ignore demo interruption
    }
  });

  // Vite dev middleware or production static serving
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distPath, {
        maxAge: '1d',
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.all('/api/*', (_req, res) => {
      res.status(404).json({ error: 'API endpoint topilmadi.' });
    });
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = http.createServer(app);

  // Real-time WebSocket stream on /ws and real Windows 10 Pro agent stream on /agent-ws
  const wss = new WebSocketServer({ noServer: true });
  const wssAgent = new WebSocketServer({ noServer: true });

  wss.on('error', (err) => {
    console.error('[WSS] Server error:', err.message);
  });
  wssAgent.on('error', (err) => {
    console.error('[WSS Agent] Server error:', err.message);
  });

  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => {
      // Ignore client abort / ECONNRESET during HTTP upgrade handshake
    });

    let parsed: URL;
    try {
      parsed = new URL(request.url || '/', 'http://localhost');
    } catch {
      try {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      } catch {
        // ignore
      }
      socket.destroy();
      return;
    }

    const urlPath = parsed.pathname;
    if (urlPath === '/ws') {
      const token = parsed.searchParams.get('token');
      if (!verifySiteSessionToken(token)) {
        try {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        } catch {
          // ignore
        }
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } else if (urlPath === '/agent-ws') {
      if (realWin10Bridge.isManuallyDisconnected()) {
        try {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        } catch {
          // ignore
        }
        socket.destroy();
        return;
      }
      const state = desktopStore.getState();
      if (state.authEnabled) {
        const token = parsed.searchParams.get('token');
        if (token !== desktopStore.getAuthToken()) {
          try {
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          } catch {
            // ignore
          }
          socket.destroy();
          return;
        }
      }
      wssAgent.handleUpgrade(request, socket, head, (ws) => {
        wssAgent.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  const safeWsSend = (client: WebSocket, payload: string) => {
    if (client.readyState !== WebSocket.OPEN) return;
    try {
      client.send(payload);
    } catch {
      // ignore closed/broken socket during broadcast
    }
  };

  const agentWsAlive = new WeakMap<WebSocket, boolean>();
  wssAgent.on('connection', (ws) => {
    ws.on('error', () => {
      // Prevent unhandled WebSocket errors from crashing the server
    });
    agentWsAlive.set(ws, true);
    ws.on('pong', () => agentWsAlive.set(ws, true));
    desktopStore.logActivity(
      'system',
      'real_win10_agent',
      'Windows 10 Pro Agent connected',
      'Live stream & MCP hardware bridge active',
      'ok',
      4,
    );
    realWin10Bridge.attachAgent(ws);
  });

  const broadcastAll = (payloadObj: Record<string, unknown>) => {
    const payload = JSON.stringify(payloadObj);
    for (const client of wss.clients) {
      safeWsSend(client, payload);
    }
  };

  const broadcastFrame = (payloadObj: Record<string, unknown>) => {
    const payload = JSON.stringify(payloadObj);
    for (const client of wss.clients) {
      if (shouldSendToWsClient(client.readyState, client.bufferedAmount, 4 * 1024 * 1024)) {
        safeWsSend(client, payload);
      }
    }
  };

  const wsAlive = new WeakMap<WebSocket, boolean>();
  const wsHeartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (wsAlive.get(client) === false) {
        client.terminate();
        continue;
      }
      wsAlive.set(client, false);
      if (client.readyState === WebSocket.OPEN) {
        client.ping();
      }
    }
    for (const client of wssAgent.clients) {
      if (agentWsAlive.get(client) === false) {
        client.terminate();
        continue;
      }
      agentWsAlive.set(client, false);
      if (client.readyState === WebSocket.OPEN) {
        client.ping();
      }
    }
  }, 15000);
  wsHeartbeat.unref();

  realWin10Bridge.onStatus((status) => {
    broadcastAll({ type: 'real_agent_status', status });
  });

  realWin10Bridge.onFrame((frame) => {
    broadcastFrame({ type: 'real_agent_frame', frame });
  });

  realWin10Bridge.onTarget((target) => {
    broadcastAll({ type: 'execution_target', target });
  });

  realLinuxDesktop.onStatus((status) => {
    broadcastAll({ type: 'linux_status', status });
  });

  realLinuxDesktop.onFrame((frame) => {
    broadcastFrame({ type: 'linux_frame', frame });
  });

  const speakerClients = new Set<WebSocket>();
  const realSpeakerClients = new Set<WebSocket>();
  let realAudioMutePcSpeaker = true;
  const micClients = new Set<WebSocket>();
  const linuxStreamClients = new Set<WebSocket>();
  const syncAudioCounts = () => {
    realLinuxDesktop.setAudioSubscriptionCounts(speakerClients.size, micClients.size);
  };
  const syncRealAudioCounts = () => {
    void realWin10Bridge.setAudioDesiredState(realSpeakerClients.size > 0, realAudioMutePcSpeaker);
  };
  const syncLinuxStreamCount = () => {
    realLinuxDesktop.setViewerCount(linuxStreamClients.size);
  };

  realWin10Bridge.onAudio((chunk) => {
    if (realSpeakerClients.size === 0) return;
    const payload = JSON.stringify({ type: 'real_agent_audio', ...chunk });
    for (const client of realSpeakerClients) {
      if (shouldSendToWsClient(client.readyState, client.bufferedAmount, 256 * 1024)) {
        safeWsSend(client, payload);
      }
    }
  });

  realLinuxDesktop.onAudio((chunk) => {
    if (speakerClients.size === 0) return;
    const payload = JSON.stringify({ type: 'linux_audio', ...chunk });
    for (const client of speakerClients) {
      if (shouldSendToWsClient(client.readyState, client.bufferedAmount, 128 * 1024)) {
        safeWsSend(client, payload);
      }
    }
  });

  const broadcastState = () => {
    broadcastAll({ type: 'state', state: desktopStore.getState() });
  };

  let broadcastScheduled = false;
  desktopStore.subscribe(() => {
    if (broadcastScheduled) return;
    broadcastScheduled = true;
    queueMicrotask(() => {
      broadcastScheduled = false;
      broadcastState();
    });
  });

  wss.on('connection', (ws) => {
    ws.on('error', () => {
      // Prevent unhandled WebSocket errors from crashing the server
    });
    wsAlive.set(ws, true);
    ws.on('pong', () => wsAlive.set(ws, true));
    desktopStore.setViewerCount(wss.clients.size);
    safeWsSend(ws, JSON.stringify({ type: 'state', state: desktopStore.getState() }));
    safeWsSend(
      ws,
      JSON.stringify({
        type: 'real_agent_status',
        status: realWin10Bridge.getStatus(),
      }),
    );
    safeWsSend(
      ws,
      JSON.stringify({
        type: 'execution_target',
        target: realWin10Bridge.getExecutionTarget(),
      }),
    );
    const lastFrame = realWin10Bridge.getLatestFrame();
    if (lastFrame) {
      safeWsSend(ws, JSON.stringify({ type: 'real_agent_frame', frame: lastFrame }));
    }

    ws.on('message', (raw) => {
      void (async () => {
        try {
          const msg = JSON.parse(String(raw)) as { type: string; [k: string]: unknown };
          switch (msg.type) {
            case 'user:open_app':
              desktopStore.openApp(
                String(msg.appId) as AppId,
                msg.payload as Record<string, unknown> | undefined,
                'user',
              );
              break;
            case 'user:focus_window':
              desktopStore.focusWin(String(msg.windowId));
              break;
            case 'user:close_window':
              desktopStore.closeWin(String(msg.windowId));
              break;
            case 'user:minimize_window':
              desktopStore.minimizeWin(String(msg.windowId));
              break;
            case 'user:maximize_window':
              desktopStore.maximizeWin(String(msg.windowId));
              break;
            case 'user:move_window':
              desktopStore.moveWin(String(msg.windowId), Number(msg.x), Number(msg.y));
              break;
            case 'user:resize_window':
              desktopStore.resizeWin(String(msg.windowId), Number(msg.width), Number(msg.height));
              break;
            case 'user:toggle_start':
              desktopStore.toggleStartMenu(
                typeof msg.open === 'boolean' ? msg.open : undefined,
              );
              break;
            case 'user:set_wallpaper':
              desktopStore.setWallpaper(String(msg.wallpaperId));
              break;
            case 'user:click':
              desktopStore.clickAt(
                Number(msg.x),
                Number(msg.y),
                msg.button === 'double' || msg.button === 'right' ? msg.button : 'left',
                'user',
              );
              break;
            case 'user:explorer_cd':
              desktopStore.setExplorerPath(String(msg.windowId), String(msg.path));
              break;
            case 'user:notepad_edit':
              desktopStore.updateNotepadContent(
                String(msg.windowId),
                String(msg.content ?? ''),
                typeof msg.filePath === 'string' ? msg.filePath : undefined,
                true,
              );
              break;
            case 'user:notepad_save':
              desktopStore.saveNotepad(String(msg.windowId));
              break;
            case 'user:powershell_run':
              await desktopStore.runPowerShell(String(msg.command ?? ''), String(msg.windowId));
              break;
            case 'user:edge_navigate':
              await desktopStore.navigateEdge(String(msg.url ?? ''), String(msg.windowId));
              break;
            case 'user:paint_stroke':
              desktopStore.addPaintStroke(
                msg.stroke as { color: string; width: number; points: Array<{ x: number; y: number }> },
                false,
                String(msg.windowId),
              );
              break;
            case 'user:paint_clear':
              desktopStore.clearPaint(String(msg.windowId));
              break;
            case 'user:calculator':
              desktopStore.updateCalculator(
                String(msg.windowId),
                String(msg.display ?? '0'),
                String(msg.expression ?? ''),
              );
              break;
            case 'user:settings_section':
              desktopStore.updateSettingsSection(
                String(msg.windowId),
                msg.section === 'personalization' || msg.section === 'mcp'
                  ? msg.section
                  : 'system',
              );
              break;
            case 'user:real_move':
              if (realWin10Bridge.getStatus().connected) {
                await realWin10Bridge.executeOnAgent('desktop_move', {
                  x: Number(msg.x ?? 0),
                  y: Number(msg.y ?? 0),
                });
              }
              break;
            case 'user:real_drag':
              if (realWin10Bridge.getStatus().connected) {
                await realWin10Bridge.executeOnAgent('desktop_drag', {
                  startX: Number(msg.startX ?? 0),
                  startY: Number(msg.startY ?? 0),
                  endX: Number(msg.endX ?? 0),
                  endY: Number(msg.endY ?? 0),
                  button: msg.button === 'right' ? 'right' : 'left',
                });
              }
              break;
            case 'user:real_click':
              if (realWin10Bridge.getStatus().connected) {
                await realWin10Bridge.executeOnAgent('desktop_click', {
                  x: Number(msg.x ?? 0),
                  y: Number(msg.y ?? 0),
                  button: msg.button === 'right' || msg.button === 'double' ? msg.button : 'left',
                });
              }
              break;
            case 'user:real_type':
              if (realWin10Bridge.getStatus().connected) {
                await realWin10Bridge.executeOnAgent('desktop_type', {
                  text: String(msg.text ?? ''),
                  enter: Boolean(msg.enter),
                });
              }
              break;
            case 'user:real_scroll':
              if (realWin10Bridge.getStatus().connected) {
                const rawDir = String(msg.direction ?? '');
                const direction =
                  rawDir === 'up' || rawDir === 'down' || rawDir === 'left' || rawDir === 'right'
                    ? rawDir
                    : Number(msg.deltaY ?? 0) > 0
                      ? 'down'
                      : 'up';
                const rawClicks = Number(msg.clicks ?? 3);
                const clicks = Number.isFinite(rawClicks)
                  ? Math.max(1, Math.min(12, Math.round(rawClicks)))
                  : 3;
                await realWin10Bridge.executeOnAgent('desktop_scroll', {
                  x: Number(msg.x ?? 640),
                  y: Number(msg.y ?? 360),
                  direction,
                  clicks,
                });
              }
              break;
            case 'user:real_key':
              if (realWin10Bridge.getStatus().connected) {
                await realWin10Bridge.executeOnAgent('desktop_key', {
                  key: String(msg.key ?? 'Enter'),
                });
              }
              break;
            case 'user:real_unlock':
              if (realWin10Bridge.getStatus().connected) {
                await realWin10Bridge.executeOnAgent('unlock_pc', {
                  pin: typeof msg.pin === 'string' ? msg.pin : '',
                  wake: msg.wake !== false,
                });
              }
              break;
            case 'user:phone_action':
              if (realWin10Bridge.getStatus().connected) {
                await realWin10Bridge.executeOnAgent('phone_action', {
                  action: String(msg.action ?? 'next_reel'),
                });
              }
              break;
            case 'user:instagram_auto_skip':
              if (realWin10Bridge.getStatus().connected) {
                await realWin10Bridge.executeOnAgent('instagram_auto_skip', {
                  ...(typeof msg.enabled === 'boolean' ? { enabled: msg.enabled } : {}),
                  ...(typeof msg.mode === 'string' ? { mode: msg.mode } : {}),
                  ...(msg.fallbackIntervalSec !== undefined
                    ? { fallbackIntervalSec: Number(msg.fallbackIntervalSec) }
                    : {}),
                  ...(msg.resetCounter ? { resetCounter: true } : {}),
                });
              }
              break;
            case 'user:linux_move':
              await realLinuxDesktop.moveMouse(Number(msg.x ?? 0), Number(msg.y ?? 0));
              break;
            case 'user:linux_click':
              await realLinuxDesktop.click(
                Number(msg.x ?? 0),
                Number(msg.y ?? 0),
                msg.button === 'right' || msg.button === 'double' ? msg.button : 'left',
              );
              break;
            case 'user:linux_scroll':
              await realLinuxDesktop.scroll(
                Number(msg.x ?? 640),
                Number(msg.y ?? 360),
                Number(msg.deltaY ?? 0),
              );
              break;
            case 'user:linux_type':
              await realLinuxDesktop.typeText(String(msg.text ?? ''), Boolean(msg.enter));
              break;
            case 'user:linux_key':
              await realLinuxDesktop.pressKey(String(msg.key ?? 'Return'));
              break;
            case 'user:linux_open_app':
              await realLinuxDesktop.openApp(
                String(msg.appId || 'powershell') as AppId,
                msg.payload as { filePath?: string; url?: string } | undefined,
              );
              break;
            case 'user:linux_stream_subscribe':
              if (msg.enabled) {
                linuxStreamClients.add(ws);
                safeWsSend(
                  ws,
                  JSON.stringify({
                    type: 'linux_status',
                    status: realLinuxDesktop.getStatus(),
                  }),
                );
                const latestLinuxFrame = realLinuxDesktop.getLatestFrame();
                if (latestLinuxFrame) {
                  safeWsSend(ws, JSON.stringify({ type: 'linux_frame', frame: latestLinuxFrame }));
                }
              } else {
                linuxStreamClients.delete(ws);
              }
              syncLinuxStreamCount();
              break;
            case 'user:real_audio_subscribe':
              if (msg.enabled) {
                realSpeakerClients.add(ws);
                if (typeof msg.mutePcSpeaker === 'boolean') {
                  realAudioMutePcSpeaker = msg.mutePcSpeaker;
                }
              } else {
                realSpeakerClients.delete(ws);
              }
              syncRealAudioCounts();
              break;
            case 'user:real_audio_config':
              if (typeof msg.mutePcSpeaker === 'boolean') {
                realAudioMutePcSpeaker = msg.mutePcSpeaker;
              }
              syncRealAudioCounts();
              break;
            case 'user:linux_audio_subscribe':
              if (msg.enabled) {
                speakerClients.add(ws);
              } else {
                speakerClients.delete(ws);
              }
              syncAudioCounts();
              break;
            case 'user:linux_mic_state':
              if (msg.enabled) {
                micClients.add(ws);
              } else {
                micClients.delete(ws);
              }
              syncAudioCounts();
              break;
            case 'user:linux_mic_audio':
              if (typeof msg.data === 'string' && msg.data.length > 0) {
                if (!micClients.has(ws)) {
                  micClients.add(ws);
                  syncAudioCounts();
                }
                realLinuxDesktop.pushMicAudioBase64(msg.data);
              }
              break;
          }
        } catch {
          // ignore malformed WS frames
        }
      })();
    });

    ws.on('close', () => {
      speakerClients.delete(ws);
      const hadRealSpeaker = realSpeakerClients.delete(ws);
      micClients.delete(ws);
      linuxStreamClients.delete(ws);
      syncAudioCounts();
      if (hadRealSpeaker) {
        syncRealAudioCounts();
      }
      syncLinuxStreamCount();
      desktopStore.setViewerCount(wss.clients.size);
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`ClaudeWin 10 Pro server + MCP running on http://0.0.0.0:${PORT}`);
    // Linux X11 desktop starts lazily on-demand when an X11/GUI tool is invoked, keeping VPS startup fast and memory usage minimal.
    if (!realWin10Bridge.getStatus().connected) {
      realWin10Bridge.setExecutionTarget('linux');
    }
  });
}

void startServer();
