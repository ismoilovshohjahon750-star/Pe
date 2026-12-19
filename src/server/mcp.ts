import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { resolveMcpExecutionMode } from '../desktop/bridge.ts';
import { getWindowsLayoutSummary } from '../desktop/engine.ts';
import type { AppId } from '../desktop/types.ts';
import { desktopStore } from './desktopStore.ts';
import {
  applyAiPsychUpdate,
  getActiveOperatorEmail,
  listCloudKnowledge,
  performWebSearch,
  runAutonomousSelfTraining,
  saveCloudKnowledge,
  searchCloudKnowledge,
} from './jarvisMemory.ts';
import { realLinuxDesktop } from './realLinuxDesktop.ts';
import { realWin10Bridge } from './realWin10Bridge.ts';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface McpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const DEVICE_SELECTOR_PROP = {
  type: 'string',
  description: 'Optional target: "real-win10", "phone", or "linux"',
};

const MCP_TOOLS: McpToolDef[] = [
  {
    name: 'desktop_screenshot',
    description:
      'Capture a live screenshot of the active desktop or connected PC (Linux X11 or Windows PC).',
    inputSchema: {
      type: 'object',
      properties: {
        device: DEVICE_SELECTOR_PROP,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'desktop_move',
    description: 'Move the mouse cursor to (x, y).',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'X coordinate (0..1279)' },
        y: { type: 'number', description: 'Y coordinate (0..719)' },
        device: DEVICE_SELECTOR_PROP,
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'desktop_click',
    description:
      'Move mouse/tap to (x, y) and click UI elements (desktop icons, menus, windows, browser links, taskbar).',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'X coordinate (0..1279)' },
        y: { type: 'number', description: 'Y coordinate (0..719)' },
        button: {
          type: 'string',
          enum: ['left', 'right', 'middle', 'double'],
          description: 'Mouse button or double-click (default: left)',
        },
        device: DEVICE_SELECTOR_PROP,
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'desktop_drag',
    description:
      'Press mouse button at (startX, startY), drag to (endX, endY), and release (move windows, select text, drag sliders).',
    inputSchema: {
      type: 'object',
      properties: {
        startX: { type: 'number', description: 'Start X (0..1279)' },
        startY: { type: 'number', description: 'Start Y (0..719)' },
        endX: { type: 'number', description: 'End X (0..1279)' },
        endY: { type: 'number', description: 'End Y (0..719)' },
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
      },
      required: ['startX', 'startY', 'endX', 'endY'],
    },
  },
  {
    name: 'desktop_scroll',
    description: 'Scroll mouse wheel or swipe up/down/left/right at (x, y).',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: 'X coordinate (default 640)' },
        y: { type: 'number', description: 'Y coordinate (default 360)' },
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'Scroll direction' },
        clicks: { type: 'number', description: 'Number of wheel steps (1..25, default 3)' },
        device: DEVICE_SELECTOR_PROP,
      },
      required: ['direction'],
    },
  },
  {
    name: 'desktop_type',
    description:
      'Type text into the focused window or device. Multi-line text safely uses Shift+Enter in chat/browser inputs (use paste: true for instant clipboard paste on long text).',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Text to type' },
        enter: { type: 'boolean', description: 'Press Return after typing' },
        paste: { type: 'boolean', description: 'Use clipboard Ctrl+V paste for fast exact multiline input' },
        device: DEVICE_SELECTOR_PROP,
      },
      required: ['text'],
    },
  },
  {
    name: 'desktop_key',
    description:
      'Press a keyboard key or shortcut (e.g. Return, Escape, Tab, Ctrl+C, Ctrl+V, Ctrl+A, Ctrl+S, Ctrl+L, Ctrl+T, Ctrl+W, Ctrl+F, Ctrl+Shift+T, Alt+F4, Alt+Tab, Win+R, Win+D, Win+L, F5, F11, Up, Down).',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Key or shortcut e.g. Return, Ctrl+C, Alt+F4, Ctrl+L' },
        device: DEVICE_SELECTOR_PROP,
      },
      required: ['key'],
    },
  },
  {
    name: 'open_app',
    description:
      'Launch or focus an application on Windows PC or Linux desktop (chrome, edge, notepad, explorer, calculator, terminal, powershell, cmd, settings, taskmgr, paint, code, telegram, or any installed app/command). Automatically avoids duplicate launches if already open unless allowDuplicate is true.',
    inputSchema: {
      type: 'object',
      properties: {
        app: {
          type: 'string',
          description:
            'App name: chrome, edge, chromium, terminal, powershell, files, explorer, notepad, mousepad, calculator, taskmgr, settings, paint, code, telegram, or custom app/command',
        },
        command: { type: 'string', description: 'Optional arbitrary bash/PowerShell/GUI command to launch' },
        filePath: { type: 'string', description: 'Optional file path for editor or folder path for files' },
        url: { type: 'string', description: 'Optional URL when opening browser' },
        allowDuplicate: { type: 'boolean', description: 'Launch a new window even if an instance is already open (default false)' },
        device: DEVICE_SELECTOR_PROP,
      },
      required: ['app'],
    },
  },
  {
    name: 'window_list',
    description: 'List all currently visible windows with windowId, title, pid, geometry (x, y, width, height), and active status (works on both Windows PC and Linux).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'window_control',
    description: 'Focus, minimize, maximize, move, resize, or close any open window by windowId, title substring, or "active" (works on both Windows PC and Linux).',
    inputSchema: {
      type: 'object',
      properties: {
        windowId: { type: 'string', description: 'Window ID, partial window title, or "active"' },
        action: { type: 'string', enum: ['focus', 'minimize', 'maximize', 'close', 'move', 'resize'] },
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
      },
      required: ['windowId', 'action'],
    },
  },
  {
    name: 'run_bash',
    description:
      'Execute any bash/shell command on the active desktop or connected Windows PC.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Bash/shell command to execute' },
        cwd: { type: 'string', description: 'Working directory (default: /root)' },
        timeoutMs: { type: 'number', description: 'Timeout in ms (1000..120000, default 30000)' },
        background: { type: 'boolean', description: 'Run detached in background and return immediately' },
        device: DEVICE_SELECTOR_PROP,
      },
      required: ['command'],
    },
  },
  {
    name: 'run_powershell',
    description:
      'Execute PowerShell on connected Windows PC (or bash on Debian 12 Linux desktop).',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell/PowerShell command to execute' },
        device: DEVICE_SELECTOR_PROP,
      },
      required: ['command'],
    },
  },
  {
    name: 'file_list',
    description: 'List files and folders inside a directory on the active desktop or connected device.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path e.g. /root/Desktop or C:\\Users\\User\\Desktop' },
        device: DEVICE_SELECTOR_PROP,
      },
    },
  },
  {
    name: 'file_read',
    description: 'Read a text or code file from the filesystem.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path' },
        device: DEVICE_SELECTOR_PROP,
      },
      required: ['path'],
    },
  },
  {
    name: 'file_write',
    description:
      'Create or overwrite a file on the filesystem (persisted on disk) and optionally open it in editor.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path e.g. /root/Projects/app.py' },
        content: { type: 'string', description: 'File contents' },
        openInEditor: { type: 'boolean', description: 'Open the file in editor on screen (default false)' },
        openInNotepad: { type: 'boolean', description: 'Alias for openInEditor' },
        device: DEVICE_SELECTOR_PROP,
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'file_delete',
    description: 'Delete a file or directory on the filesystem.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to delete' },
        device: DEVICE_SELECTOR_PROP,
      },
      required: ['path'],
    },
  },
  {
    name: 'browser_navigate',
    description: 'Open browser on the active desktop or connected device and navigate to any URL or local file.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'https://... URL or file:///... path' },
        device: DEVICE_SELECTOR_PROP,
      },
      required: ['url'],
    },
  },
  {
    name: 'unlock_pc',
    description:
      'Unlock a connected Windows PC lock screen (Win+L) by waking the lock screen and typing the Windows PIN/password + Enter.',
    inputSchema: {
      type: 'object',
      properties: {
        pin: { type: 'string', description: 'Windows lock screen PIN or password to type' },
        wake: { type: 'boolean', description: 'Wake the Windows lock curtain before typing PIN (default true)' },
        device: DEVICE_SELECTOR_PROP,
      },
    },
  },
  {
    name: 'instagram_auto_skip',
    description:
      'Enable, disable, or configure automatic Instagram Reel skipping on a connected Android phone so each video automatically swipes to the next Reel as soon as it finishes.',
    inputSchema: {
      type: 'object',
      properties: {
        enabled: {
          type: 'boolean',
          description: 'Turn automatic Instagram Reel skipping on (true) or off (false)',
        },
        mode: {
          type: 'string',
          enum: ['auto', 'media_session', 'visual', 'timer'],
          description: 'Detection strategy: auto (MediaSession + seekbar + fallback), media_session, visual, or timer',
        },
        fallbackIntervalSec: {
          type: 'number',
          description: 'Optional fallback timer in seconds (0 disables fallback in auto mode; default 12 in timer mode)',
        },
        resetCounter: {
          type: 'boolean',
          description: 'Reset skipped Reels counter to 0',
        },
        device: DEVICE_SELECTOR_PROP,
      },
    },
  },
  {
    name: 'phone_action',
    description:
      'Execute an Android phone quick action on the connected phone agent: next_reel (swipe up), prev_reel (swipe down), open_instagram, like_double_tap, home, or back.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['next_reel', 'prev_reel', 'open_instagram', 'like_double_tap', 'home', 'back'],
          description: 'Android phone action to execute',
        },
        device: DEVICE_SELECTOR_PROP,
      },
      required: ['action'],
    },
  },
  {
    name: 'clipboard_get',
    description: 'Read current text contents from the OS clipboard on Windows PC or Linux desktop.',
    inputSchema: {
      type: 'object',
      properties: {
        device: DEVICE_SELECTOR_PROP,
      },
    },
  },
  {
    name: 'clipboard_set',
    description: 'Write text into the OS clipboard on Windows PC or Linux desktop (ready for instant Ctrl+V paste).',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Text to copy to clipboard' },
        device: DEVICE_SELECTOR_PROP,
      },
      required: ['text'],
    },
  },
  {
    name: 'wait',
    description: 'Pause execution for ms milliseconds (100..15000) while waiting for apps, pages, or commands to update on screen.',
    inputSchema: {
      type: 'object',
      properties: {
        ms: { type: 'number', description: 'Milliseconds to wait (default 1500, max 15000)' },
        device: { type: 'string', description: 'Optional device selector when executing concurrently' },
      },
    },
  },
  {
    name: 'web_search',
    description:
      'Search the live web for up-to-date documentation, engineering articles, architecture benchmarks, and verified sources.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query in English or Uzbek' },
        focus: { type: 'string', description: 'Optional focus area e.g. security, architecture, benchmarks' },
      },
      required: ['query'],
    },
  },
  {
    name: 'self_train',
    description:
      'Execute the 4-stage Autonomous Self-Training Protocol ("O‘zingni o‘qit" / "Bilimingni oshir"): (1) live Web Search, (2) AI-to-AI Socratic dialectic exposing weak points & fixes, (3) synthesis & structuring, (4) Cloud Storage JSON+Markdown persistence.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'Topic or technology to deeply study and master' },
        depth: {
          type: 'string',
          enum: ['standard', 'deep'],
          description: 'standard (1 dialectic round) or deep (2 adversarial dialectic rounds)',
        },
      },
      required: ['topic'],
    },
  },
  {
    name: 'knowledge_search',
    description:
      'Search J.A.R.V.I.S. Cloud Storage Knowledge Base (RAG memory) BEFORE answering complex questions. Returns matching learned entries and metadata.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords or question to look up in Cloud Storage memory' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional tag filters',
        },
        limit: { type: 'number', description: 'Max entries to return (default 4)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'knowledge_save',
    description:
      'Persist synthesized structured knowledge (Markdown + JSON metadata with tags and date) directly into Cloud Storage memory.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'Knowledge topic title' },
        summary: { type: 'string', description: 'Concise 2-3 sentence strategic summary' },
        contentMarkdown: { type: 'string', description: 'Structured markdown insights and actionable takeaways' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Relevant lowercase tags',
        },
        dialecticNotes: { type: 'string', description: 'Optional critical edge-case or dialectic insights' },
      },
      required: ['topic', 'summary', 'contentMarkdown'],
    },
  },
  {
    name: 'psych_profile_update',
    description:
      'Update the user’s dynamic behavioral & psychological profile when observing communication style, mood, fatigue, hidden intent hypotheses, or proactive next steps.',
    inputSchema: {
      type: 'object',
      properties: {
        communicationStyle: {
          type: 'string',
          enum: ['concise', 'balanced', 'detailed'],
          description: 'Preferred answer length and density',
        },
        technicalDepth: {
          type: 'string',
          enum: ['beginner', 'intermediate', 'advanced'],
          description: 'User technical expertise level',
        },
        humorReceptivity: {
          type: 'string',
          enum: ['low', 'moderate', 'high'],
        },
        detectedMood: {
          type: 'string',
          enum: ['calm', 'focused', 'curious', 'hesitant', 'frustrated', 'tired', 'excited'],
        },
        fatigueLevel: {
          type: 'string',
          enum: ['low', 'moderate', 'high'],
        },
        interests: {
          type: 'array',
          items: { type: 'string' },
          description: 'Detected user interests or focus domains',
        },
        hiddenIntentNote: {
          type: 'string',
          description: 'Underlying strategic goal or unspoken concern detected from user phrasing',
        },
        proactiveNextStep: {
          type: 'string',
          description: 'Predicted next step the user will likely need',
        },
        adaptationNote: {
          type: 'string',
          description: 'Durable note on how J.A.R.V.I.S. should adapt responses for this user',
        },
      },
    },
  },
];

let sandboxClipboardText = '';

function sleepMs(ms: number): Promise<void> {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

function getPostActionSettleMs(name: string, args: Record<string, unknown>, target: 'real-win10' | 'linux'): number {
  const isWin = target === 'real-win10';
  switch (name) {
    case 'browser_navigate':
      return isWin ? 2800 : 1800;
    case 'open_app':
      return isWin ? 2200 : 1000;
    case 'unlock_pc':
      return 1800;
    case 'window_control':
      return isWin ? 850 : 380;
    case 'desktop_key': {
      const k = String(args.key || '').toLowerCase();
      if (/(enter|return|win|alt\+tab|f5|ctrl\+t|ctrl\+w|ctrl\+r)/.test(k)) {
        return isWin ? 1050 : 550;
      }
      return isWin ? 600 : 280;
    }
    case 'desktop_type':
      if (args.enter) return isWin ? 950 : 650;
      return args.paste ? (isWin ? 600 : 300) : (isWin ? 450 : 250);
    case 'desktop_click':
      return args.button === 'double' ? (isWin ? 1200 : 650) : (isWin ? 750 : 350);
    case 'desktop_drag':
    case 'desktop_scroll':
    case 'phone_action':
      return isWin ? 550 : 280;
    default:
      return 0;
  }
}

// Active Legacy SSE sessions for /sse + /messages
const sseClients = new Map<string, Response>();

function verifyMcpAuth(req: Request): boolean {
  const state = desktopStore.getState();
  if (!state.authEnabled) return true;
  const auth = req.headers.authorization || '';
  const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
  const expected = desktopStore.getAuthToken();
  return auth === `Bearer ${expected}` || queryToken === expected;
}

async function callMcpTool(name: string, args: Record<string, unknown>) {
  const started = Date.now();
  try {
    // Cloud Intelligence, RAG Memory, Web Search, Self-Training & Psychological Adaptation tools run server-side
    if (name === 'web_search') {
      const query = String(args.query ?? '').trim();
      const focus = typeof args.focus === 'string' ? args.focus : undefined;
      const result = await performWebSearch(query, focus);
      desktopStore.logActivity('mcp', name, query.slice(0, 90), `${result.sources.length} sources (${result.provider})`, 'ok', Date.now() - started);
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    }

    if (name === 'self_train') {
      const topic = String(args.topic ?? '').trim();
      const depth = args.depth === 'deep' ? 'deep' : 'standard';
      const trained = await runAutonomousSelfTraining({
        topic,
        depth,
        ownerEmail: getActiveOperatorEmail(),
      });
      desktopStore.logActivity(
        'mcp',
        name,
        `${topic.slice(0, 80)} (${depth})`,
        `Saved ${trained.entry.filename}`,
        'ok',
        Date.now() - started,
      );
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                ok: true,
                filename: trained.entry.filename,
                topic: trained.entry.topic,
                tags: trained.entry.tags,
                summary: trained.entry.summary,
                dialecticRounds: trained.dialecticRounds,
                webSourcesCount: trained.webSourcesCount,
                sources: trained.entry.sources.slice(0, 8),
                stagesCompleted: trained.stages.map((s) => `${s.stage}. ${s.title}`),
                contentExcerpt: trained.entry.contentMarkdown.slice(0, 1800),
              },
              null,
              2,
            ),
          },
        ],
      };
    }

    if (name === 'knowledge_search') {
      const query = String(args.query ?? '').trim();
      const tags = Array.isArray(args.tags) ? args.tags.map(String) : undefined;
      const limit = args.limit !== undefined ? Number(args.limit) : 4;
      const res = query
        ? searchCloudKnowledge(query, tags, limit)
        : { entries: listCloudKnowledge(limit).map((e) => ({ ...e, score: 1 })), totalCount: listCloudKnowledge(200).length };
      desktopStore.logActivity('mcp', name, query.slice(0, 80) || '*', `${res.entries.length}/${res.totalCount} matched`, 'ok', Date.now() - started);
      return {
        content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
      };
    }

    if (name === 'knowledge_save') {
      const entry = saveCloudKnowledge({
        topic: String(args.topic ?? 'Yangi bilim'),
        summary: String(args.summary ?? ''),
        contentMarkdown: String(args.contentMarkdown ?? ''),
        tags: Array.isArray(args.tags) ? args.tags.map(String) : [],
        dialecticNotes: typeof args.dialecticNotes === 'string' ? args.dialecticNotes : '',
        trainedBy: getActiveOperatorEmail(),
      });
      desktopStore.logActivity('mcp', name, entry.topic.slice(0, 80), entry.filename, 'ok', Date.now() - started);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, id: entry.id, filename: entry.filename, tags: entry.tags }, null, 2) }],
      };
    }

    if (name === 'psych_profile_update') {
      const updated = applyAiPsychUpdate(getActiveOperatorEmail(), {
        communicationStyle: args.communicationStyle as 'concise' | 'balanced' | 'detailed' | undefined,
        technicalDepth: args.technicalDepth as 'beginner' | 'intermediate' | 'advanced' | undefined,
        humorReceptivity: args.humorReceptivity as 'low' | 'moderate' | 'high' | undefined,
        detectedMood: args.detectedMood as
          | 'calm'
          | 'focused'
          | 'curious'
          | 'hesitant'
          | 'frustrated'
          | 'tired'
          | 'excited'
          | undefined,
        fatigueLevel: args.fatigueLevel as 'low' | 'moderate' | 'high' | undefined,
        interests: Array.isArray(args.interests) ? args.interests.map(String) : undefined,
        hiddenIntentNote: typeof args.hiddenIntentNote === 'string' ? args.hiddenIntentNote : undefined,
        proactiveNextStep: typeof args.proactiveNextStep === 'string' ? args.proactiveNextStep : undefined,
        adaptationNote: typeof args.adaptationNote === 'string' ? args.adaptationNote : undefined,
      });
      desktopStore.logActivity('mcp', name, updated.ownerEmail, `mood=${updated.detectedMood}, style=${updated.communicationStyle}`, 'ok', Date.now() - started);
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, profile: updated }, null, 2) }],
      };
    }

    const target = realWin10Bridge.getExecutionTarget();
    const deviceSelector = typeof args.device === 'string' && args.device.trim() ? args.device.trim() : undefined;
    const requestedRealDevice =
      Boolean(
        deviceSelector &&
          ['real-win10', 'pc', 'phone', 'android'].includes(deviceSelector.toLowerCase()),
      ) ||
      name === 'unlock_pc' ||
      name === 'instagram_auto_skip' ||
      name === 'phone_action';

    if (target === 'linux' && !requestedRealDevice && !realLinuxDesktop.getStatus().running) {
      await realLinuxDesktop.ensureStarted();
    }

    const effectiveTarget =
      requestedRealDevice && realWin10Bridge.getStatus().connected ? 'real-win10' : target;

    const mode = resolveMcpExecutionMode(
      effectiveTarget,
      realWin10Bridge.getStatus().connected,
      realLinuxDesktop.getStatus().running,
      name,
    );

    if (mode === 'linux') {
      let linuxResult: { content: Array<Record<string, unknown>>; isError?: boolean };
      let linuxSummary = '';

      switch (name) {
        case 'desktop_screenshot': {
          const frame = await realLinuxDesktop.captureScreenshotFrame(true);
          const meta = await realLinuxDesktop.getSnapshotMeta();
          linuxSummary = `Captured Linux X11 frame (${frame.width}x${frame.height})`;
          linuxResult = {
            content: [
              { type: 'image', data: frame.data, mimeType: frame.mimeType },
              {
                type: 'text',
                text: JSON.stringify({ target: 'linux', ...meta }, null, 2),
              },
            ],
          };
          break;
        }
        case 'desktop_move': {
          const x = Number(args.x ?? 640);
          const y = Number(args.y ?? 360);
          linuxSummary = await realLinuxDesktop.moveMouse(x, y);
          linuxResult = { content: [{ type: 'text', text: linuxSummary }] };
          break;
        }
        case 'desktop_click': {
          const x = Number(args.x ?? 640);
          const y = Number(args.y ?? 360);
          const button =
            args.button === 'right' || args.button === 'middle' || args.button === 'double'
              ? args.button
              : 'left';
          linuxSummary = await realLinuxDesktop.click(x, y, button);
          const [frame, meta] = await Promise.all([
            realLinuxDesktop.captureScreenshotFrame(true),
            realLinuxDesktop.getSnapshotMeta(),
          ]);
          linuxResult = {
            content: [
              { type: 'image', data: frame.data, mimeType: frame.mimeType },
              {
                type: 'text',
                text: JSON.stringify({ clicked: { x, y, button }, ...meta }, null, 2),
              },
            ],
          };
          break;
        }
        case 'desktop_drag': {
          const startX = Number(args.startX ?? 0);
          const startY = Number(args.startY ?? 0);
          const endX = Number(args.endX ?? 0);
          const endY = Number(args.endY ?? 0);
          const button =
            args.button === 'right' || args.button === 'middle' ? args.button : 'left';
          linuxSummary = await realLinuxDesktop.dragMouse(startX, startY, endX, endY, button);
          await sleepMs(getPostActionSettleMs('desktop_drag', args, 'linux'));
          const frame = await realLinuxDesktop.captureScreenshotFrame(true);
          linuxResult = {
            content: [
              { type: 'image', data: frame.data, mimeType: frame.mimeType },
              { type: 'text', text: linuxSummary },
            ],
          };
          break;
        }
        case 'desktop_scroll': {
          const x = Number(args.x ?? 640);
          const y = Number(args.y ?? 360);
          const dir =
            args.direction === 'up' ||
            args.direction === 'down' ||
            args.direction === 'left' ||
            args.direction === 'right'
              ? args.direction
              : 'down';
          const clicks = Number(args.clicks ?? 3);
          linuxSummary = await realLinuxDesktop.scrollDirection(x, y, dir, clicks);
          await sleepMs(getPostActionSettleMs('desktop_scroll', args, 'linux'));
          const frame = await realLinuxDesktop.captureScreenshotFrame(true);
          linuxResult = {
            content: [
              { type: 'image', data: frame.data, mimeType: frame.mimeType },
              { type: 'text', text: linuxSummary },
            ],
          };
          break;
        }
        case 'desktop_type': {
          const text = String(args.text ?? '');
          const enter = Boolean(args.enter);
          linuxSummary = await realLinuxDesktop.typeText(text, enter);
          await sleepMs(getPostActionSettleMs('desktop_type', args, 'linux'));
          const [frame, meta] = await Promise.all([
            realLinuxDesktop.captureScreenshotFrame(true),
            realLinuxDesktop.getSnapshotMeta(),
          ]);
          linuxResult = {
            content: [
              { type: 'image', data: frame.data, mimeType: frame.mimeType },
              { type: 'text', text: `${linuxSummary} | activeWindow=${meta.activeWindow}` },
            ],
          };
          break;
        }
        case 'desktop_key': {
          const key = String(args.key ?? 'Return');
          linuxSummary = await realLinuxDesktop.pressKey(key);
          await sleepMs(getPostActionSettleMs('desktop_key', args, 'linux'));
          const [frame, meta] = await Promise.all([
            realLinuxDesktop.captureScreenshotFrame(true),
            realLinuxDesktop.getSnapshotMeta(),
          ]);
          linuxResult = {
            content: [
              { type: 'image', data: frame.data, mimeType: frame.mimeType },
              { type: 'text', text: `${linuxSummary} | activeWindow=${meta.activeWindow}` },
            ],
          };
          break;
        }
        case 'open_app': {
          const app = String(args.app ?? 'terminal');
          const filePath = typeof args.filePath === 'string' ? args.filePath : undefined;
          const url = typeof args.url === 'string' ? args.url : undefined;
          const command = typeof args.command === 'string' ? args.command : undefined;
          linuxSummary = await realLinuxDesktop.openApp(app, { filePath, url, command });
          await sleepMs(getPostActionSettleMs('open_app', args, 'linux'));
          const [frame, meta] = await Promise.all([
            realLinuxDesktop.captureScreenshotFrame(true),
            realLinuxDesktop.getSnapshotMeta(),
          ]);
          linuxResult = {
            content: [
              { type: 'image', data: frame.data, mimeType: frame.mimeType },
              {
                type: 'text',
                text: JSON.stringify({ message: linuxSummary, activeWindow: meta.activeWindow, windows: meta.windows.map((w) => w.title) }),
              },
            ],
          };
          break;
        }
        case 'window_list': {
          const windows = await realLinuxDesktop.listWindows();
          linuxSummary = `Listed ${windows.length} X11 windows`;
          linuxResult = {
            content: [{ type: 'text', text: JSON.stringify({ windows }, null, 2) }],
          };
          break;
        }
        case 'window_control': {
          const windowId = String(args.windowId ?? 'active');
          const rawAction = String(args.action ?? 'focus');
          const action =
            rawAction === 'minimize' ||
            rawAction === 'maximize' ||
            rawAction === 'close' ||
            rawAction === 'move' ||
            rawAction === 'resize'
              ? rawAction
              : 'focus';
          linuxSummary = await realLinuxDesktop.controlWindow(windowId, action, {
            x: args.x !== undefined ? Number(args.x) : undefined,
            y: args.y !== undefined ? Number(args.y) : undefined,
            width: args.width !== undefined ? Number(args.width) : undefined,
            height: args.height !== undefined ? Number(args.height) : undefined,
          });
          await sleepMs(getPostActionSettleMs('window_control', args, 'linux'));
          const frame = await realLinuxDesktop.captureScreenshotFrame(true);
          linuxResult = {
            content: [
              { type: 'image', data: frame.data, mimeType: frame.mimeType },
              { type: 'text', text: linuxSummary },
            ],
          };
          break;
        }
        case 'run_bash':
        case 'run_powershell': {
          const command = String(args.command ?? '');
          const res = await realLinuxDesktop.runBash(command, {
            cwd: typeof args.cwd === 'string' ? args.cwd : undefined,
            timeoutMs: args.timeoutMs !== undefined ? Number(args.timeoutMs) : undefined,
            background: Boolean(args.background),
          });
          linuxSummary = `Bash exit ${res.exitCode} in ${res.cwd}`;
          linuxResult = {
            content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          };
          break;
        }
        case 'file_list': {
          const dirPath = realLinuxDesktop.resolveLinuxPath(
            typeof args.path === 'string' ? args.path : '/root/Desktop',
          );
          const items = fs.readdirSync(dirPath, { withFileTypes: true }).map((entry) => {
            const full = path.join(dirPath, entry.name);
            let size = 0;
            try {
              if (entry.isFile()) size = fs.statSync(full).size;
            } catch {
              // ignore
            }
            return {
              name: entry.name,
              path: full,
              type: entry.isDirectory() ? 'dir' : 'file',
              size,
            };
          });
          linuxSummary = `${items.length} items in ${dirPath}`;
          linuxResult = {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ path: dirPath, entries: items }, null, 2),
              },
            ],
          };
          break;
        }
        case 'file_read': {
          const targetPath = realLinuxDesktop.resolveLinuxPath(String(args.path));
          const content = fs.readFileSync(targetPath, 'utf8');
          linuxSummary = `Read ${content.length} chars from ${targetPath}`;
          linuxResult = { content: [{ type: 'text', text: content }] };
          break;
        }
        case 'file_write': {
          const targetPath = realLinuxDesktop.resolveLinuxPath(String(args.path));
          const content = String(args.content ?? '');
          fs.mkdirSync(path.dirname(targetPath), { recursive: true });
          fs.writeFileSync(targetPath, content, 'utf8');
          const openInEditor = args.openInEditor === true || args.openInNotepad === true;
          if (openInEditor) {
            await realLinuxDesktop.openApp('mousepad', { filePath: targetPath });
          }
          linuxSummary = `Wrote ${Buffer.byteLength(content)} bytes to ${targetPath}`;
          linuxResult = {
            content: [
              {
                type: 'text',
                text: JSON.stringify({ path: targetPath, size: Buffer.byteLength(content) }),
              },
            ],
          };
          break;
        }
        case 'file_delete': {
          const targetPath = realLinuxDesktop.resolveLinuxPath(String(args.path));
          const existed = fs.existsSync(targetPath);
          if (existed) {
            fs.rmSync(targetPath, { recursive: true, force: true });
          }
          linuxSummary = existed ? `Deleted ${targetPath}` : `Not found ${targetPath}`;
          linuxResult = {
            content: [{ type: 'text', text: JSON.stringify({ path: targetPath, deleted: existed }) }],
          };
          break;
        }
        case 'browser_navigate': {
          const url = String(args.url ?? 'https://modelcontextprotocol.io');
          linuxSummary = await realLinuxDesktop.openApp('chromium', { url });
          await sleepMs(getPostActionSettleMs('browser_navigate', args, 'linux'));
          const [frame, meta] = await Promise.all([
            realLinuxDesktop.captureScreenshotFrame(true),
            realLinuxDesktop.getSnapshotMeta(),
          ]);
          linuxResult = {
            content: [
              { type: 'image', data: frame.data, mimeType: frame.mimeType },
              {
                type: 'text',
                text: JSON.stringify({ message: linuxSummary, activeWindow: meta.activeWindow, windows: meta.windows.map((w) => w.title) }),
              },
            ],
          };
          break;
        }
        case 'clipboard_get': {
          const clip = await realLinuxDesktop.runBash('xclip -o -selection clipboard 2>/dev/null || xsel -ob 2>/dev/null || true');
          linuxSummary = `Clipboard (${clip.stdout.length} chars)`;
          linuxResult = { content: [{ type: 'text', text: clip.stdout }] };
          break;
        }
        case 'clipboard_set': {
          const clipText = String(args.text ?? '');
          const b64 = Buffer.from(clipText, 'utf8').toString('base64');
          await realLinuxDesktop.runBash(`printf '%s' ${JSON.stringify(b64)} | base64 -d | xclip -i -selection clipboard 2>/dev/null || printf '%s' ${JSON.stringify(b64)} | base64 -d | xsel -ib 2>/dev/null || true`);
          linuxSummary = `Copied ${clipText.length} chars to clipboard`;
          linuxResult = { content: [{ type: 'text', text: linuxSummary }] };
          break;
        }
        case 'wait': {
          const ms = Math.max(100, Math.min(15000, Number(args.ms ?? 1500)));
          await sleepMs(ms);
          linuxSummary = `Waited ${ms}ms`;
          linuxResult = { content: [{ type: 'text', text: linuxSummary }] };
          break;
        }
        case 'instagram_auto_skip':
        case 'phone_action':
          linuxSummary =
            'Android telefon ulanmagan. Avval "Telefon ulash" oynasidan jarvis-phone-agent.sh ni Termux yoki kompyuter ADB orqali ishga tushiring.';
          linuxResult = {
            isError: true,
            content: [{ type: 'text', text: linuxSummary }],
          };
          break;
        default:
          linuxSummary = `Unsupported tool on Linux: ${name}`;
          linuxResult = {
            isError: true,
            content: [{ type: 'text', text: linuxSummary }],
          };
      }

      desktopStore.logActivity(
        'mcp',
        name,
        `[Linux] ${JSON.stringify(args).slice(0, 95)}`,
        linuxSummary,
        linuxResult.isError ? 'error' : 'ok',
        Date.now() - started,
      );
      return linuxResult;
    }

    if (mode === 'real-win10') {
      if (name === 'wait') {
        const ms = Math.max(100, Math.min(15000, Number(args.ms ?? 1500)));
        await sleepMs(ms);
        const msg = `Waited ${ms}ms`;
        desktopStore.logActivity('mcp', name, 'real-win10', msg, 'ok', Date.now() - started);
        return { content: [{ type: 'text', text: msg }] };
      }

      const cleanArgs = { ...args };
      delete cleanArgs.device;

      if (name === 'desktop_screenshot') {
        await sleepMs(260);
        const postWaitTs = Date.now();
        let agentMeta: unknown = null;
        try {
          agentMeta = await realWin10Bridge.executeOnAgent('desktop_screenshot', cleanArgs);
        } catch {
          // fallback to cached metadata if transient
        }
        const frame = await realWin10Bridge.waitForFreshFrame(postWaitTs, 1500);
        const status = realWin10Bridge.getStatus();
        if (frame?.data) {
          const summary = `Captured settled real device frame (${frame.width}x${frame.height})`;
          desktopStore.logActivity('mcp', name, 'real-win10', summary, 'ok', Date.now() - started);
          return {
            content: [
              { type: 'image', data: frame.data, mimeType: frame.mimeType },
              {
                type: 'text',
                text: JSON.stringify({
                  target: 'real-win10',
                  hostname: status.hostname,
                  osVersion: status.osVersion,
                  screen: { width: status.screenWidth || frame.width, height: status.screenHeight || frame.height },
                  frameSize: { width: frame.width, height: frame.height },
                  cursor: { x: frame.cursorX, y: frame.cursorY },
                  locked: status.locked,
                  desktopName: status.desktopName,
                  agentMeta,
                }),
              },
            ],
          };
        }
      }

      const agentOut = await realWin10Bridge.executeOnAgent(name, cleanArgs);
      const allFailed =
        Array.isArray(agentOut) &&
        agentOut.length > 0 &&
        agentOut.every(
          (item) => typeof item === 'object' && item !== null && (item as { ok?: unknown }).ok === false,
        );
      const textOut = typeof agentOut === 'string' ? agentOut : JSON.stringify(agentOut, null, 2);

      const visualActions = new Set([
        'desktop_click',
        'desktop_drag',
        'desktop_scroll',
        'desktop_type',
        'desktop_key',
        'browser_navigate',
        'open_app',
        'window_control',
        'unlock_pc',
        'phone_action',
      ]);
      const content: Array<Record<string, unknown>> = [];
      let postScreenMeta: unknown = null;
      if (!allFailed && visualActions.has(name)) {
        // Wait for Windows UI + network rendering to genuinely settle BEFORE recording timestamp for the fresh screenshot
        const settleMs = getPostActionSettleMs(name, cleanArgs, 'real-win10');
        await sleepMs(settleMs);
        const postSettleTs = Date.now();
        try {
          postScreenMeta = await realWin10Bridge.executeOnAgent('desktop_screenshot', {});
        } catch {
          // ignore if locked/transitioning
        }
        const freshFrame = await realWin10Bridge.waitForFreshFrame(postSettleTs, 1600);
        if (freshFrame?.data) {
          content.push({ type: 'image', data: freshFrame.data, mimeType: freshFrame.mimeType });
        }
      }
      content.push({
        type: 'text',
        text: postScreenMeta
          ? `${textOut}\n[Post-action screen state: ${JSON.stringify(postScreenMeta)}]`
          : textOut,
      });

      desktopStore.logActivity(
        'mcp',
        name,
        `[Real Device] ${JSON.stringify(args).slice(0, 90)}`,
        textOut.slice(0, 140),
        allFailed ? 'error' : 'ok',
        Date.now() - started,
      );
      return {
        ...(allFailed ? { isError: true } : {}),
        content,
      };
    }

    let result: { content: Array<Record<string, unknown>>; isError?: boolean };
    let summary = '';

    switch (name) {
      case 'desktop_screenshot': {
        const { pngBase64, layout } = desktopStore.getScreenshotPayload();
        summary = `Captured 640x360 PNG (${layout.windows.length} windows)`;
        result = {
          content: [
            { type: 'image', data: pngBase64, mimeType: 'image/png' },
            { type: 'text', text: JSON.stringify(layout, null, 2) },
          ],
        };
        break;
      }
      case 'desktop_move': {
        const x = Number(args.x ?? 640);
        const y = Number(args.y ?? 360);
        desktopStore.moveMouse(x, y, 'claude');
        summary = `Moved cursor to (${x}, ${y})`;
        result = { content: [{ type: 'text', text: summary }] };
        break;
      }
      case 'desktop_click': {
        const x = Number(args.x ?? 640);
        const y = Number(args.y ?? 360);
        const button =
          args.button === 'right' || args.button === 'double' ? args.button : 'left';
        const { hit } = desktopStore.clickAt(x, y, button, 'claude');
        summary = `${button} click (${x}, ${y}) -> ${hit}`;
        result = {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                clicked: { x, y, button, hit },
                layout: getWindowsLayoutSummary(desktopStore.getState()),
              }),
            },
          ],
        };
        break;
      }
      case 'desktop_type': {
        const text = String(args.text ?? '');
        const enter = Boolean(args.enter);
        const res = await desktopStore.typeText(text, enter);
        summary = `Typed ${text.length} chars into ${res.targetApp}`;
        result = { content: [{ type: 'text', text: summary }] };
        break;
      }
      case 'desktop_key': {
        const key = String(args.key ?? 'Enter');
        const res = await desktopStore.pressKey(key);
        summary = res.handled;
        result = { content: [{ type: 'text', text: summary }] };
        break;
      }
      case 'open_app': {
        const app = String(args.app) as AppId;
        const payload: Record<string, unknown> = {};
        if (typeof args.filePath === 'string') {
          payload.filePath = args.filePath;
          payload.path = args.filePath;
        }
        if (typeof args.url === 'string') payload.url = args.url;
        const winId = desktopStore.openApp(app, payload, 'user');
        summary = `Opened ${app} (${winId})`;
        result = {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ windowId: winId, app, layout: getWindowsLayoutSummary(desktopStore.getState()) }),
            },
          ],
        };
        break;
      }
      case 'window_control': {
        const windowId = String(args.windowId);
        const action = String(args.action);
        if (action === 'focus') desktopStore.focusWin(windowId);
        else if (action === 'minimize') desktopStore.minimizeWin(windowId);
        else if (action === 'maximize') desktopStore.maximizeWin(windowId);
        else if (action === 'close') desktopStore.closeWin(windowId);
        else if (action === 'move') desktopStore.moveWin(windowId, Number(args.x ?? 100), Number(args.y ?? 100));
        else if (action === 'resize') desktopStore.resizeWin(windowId, Number(args.width ?? 640), Number(args.height ?? 440));
        summary = `${action} on ${windowId}`;
        result = { content: [{ type: 'text', text: summary }] };
        break;
      }
      case 'run_powershell': {
        const command = String(args.command ?? '');
        const res = await desktopStore.runPowerShell(command);
        summary = `Exit ${res.exitCode} in ${res.cwd}`;
        result = {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                cwd: res.cwd,
                exitCode: res.exitCode,
                stdout: res.stdout,
                stderr: res.stderr,
              }),
            },
          ],
        };
        break;
      }
      case 'file_list': {
        const dirPath = typeof args.path === 'string' ? args.path : 'C:\\Users\\Claude\\Desktop';
        const listing = desktopStore.fsList(dirPath);
        summary = `${listing.entries.length} items in ${listing.winPath}`;
        result = { content: [{ type: 'text', text: JSON.stringify(listing, null, 2) }] };
        break;
      }
      case 'file_read': {
        const filePath = String(args.path);
        const file = desktopStore.fsRead(filePath);
        summary = `Read ${file.size} bytes from ${file.winPath}`;
        result = { content: [{ type: 'text', text: file.content }] };
        break;
      }
      case 'file_write': {
        const filePath = String(args.path);
        const content = String(args.content ?? '');
        const openInNotepad = args.openInNotepad !== false;
        const written = desktopStore.fsWrite(filePath, content);
        if (openInNotepad) {
          desktopStore.openApp('notepad', { filePath: written.winPath, content }, 'user');
        }
        summary = `Wrote ${written.size} bytes to ${written.winPath}`;
        result = { content: [{ type: 'text', text: JSON.stringify(written) }] };
        break;
      }
      case 'file_delete': {
        const delPath = String(args.path);
        const res = desktopStore.fsDelete(delPath);
        summary = res.deleted ? `Deleted ${res.winPath}` : `Not found ${res.winPath}`;
        result = { content: [{ type: 'text', text: JSON.stringify(res) }] };
        break;
      }
      case 'browser_navigate': {
        const url = String(args.url ?? 'https://modelcontextprotocol.io');
        const nav = await desktopStore.navigateEdge(url);
        summary = `Loaded "${nav.title}" (${nav.url})`;
        result = {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                url: nav.url,
                title: nav.title,
                contentPreview: nav.contentText.slice(0, 3000),
              }),
            },
          ],
        };
        break;
      }
      case 'paint_draw': {
        const rawPoints = Array.isArray(args.points) ? args.points : [];
        const points = rawPoints
          .map((p) => ({
            x: Number((p as Record<string, unknown>).x ?? 0),
            y: Number((p as Record<string, unknown>).y ?? 0),
          }))
          .slice(0, 500);
        const color = typeof args.color === 'string' ? args.color : '#0078D4';
        const width = Math.max(1, Math.min(24, Number(args.width ?? 4)));
        const clearFirst = Boolean(args.clearFirst);
        desktopStore.addPaintStroke({ color, width, points }, clearFirst);
        summary = `Drew ${points.length}-point stroke (${color})`;
        result = { content: [{ type: 'text', text: summary }] };
        break;
      }
      case 'clipboard_get': {
        summary = `Read clipboard (${sandboxClipboardText.length} chars)`;
        result = { content: [{ type: 'text', text: sandboxClipboardText }] };
        break;
      }
      case 'clipboard_set': {
        sandboxClipboardText = String(args.text ?? '');
        summary = `Copied ${sandboxClipboardText.length} chars to clipboard`;
        result = { content: [{ type: 'text', text: summary }] };
        break;
      }
      case 'wait': {
        const ms = Math.max(100, Math.min(15000, Number(args.ms ?? 1000)));
        await sleepMs(ms);
        summary = `Waited ${ms}ms`;
        result = { content: [{ type: 'text', text: summary }] };
        break;
      }
      case 'unlock_pc': {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: 'unlock_pc faqat ulangan Windows PC (Win+L qulf ekrani) uchun ishlaydi.',
            },
          ],
        };
      }
      case 'instagram_auto_skip':
      case 'phone_action': {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: 'Android telefon ulanmagan. Avval "Telefon ulash" bo‘limidan jarvis-phone-agent.sh orqali telefonni ulang.',
            },
          ],
        };
      }
      default:
        return {
          isError: true,
          content: [{ type: 'text', text: `Unknown tool: ${name}` }],
        };
    }

    desktopStore.logActivity(
      'mcp',
      name,
      JSON.stringify(args).slice(0, 110),
      summary,
      'ok',
      Date.now() - started,
    );
    return result;
  } catch (err) {
    const msg = (err as Error).message || 'Tool execution error';
    desktopStore.logActivity(
      'mcp',
      name,
      JSON.stringify(args).slice(0, 110),
      msg,
      'error',
      Date.now() - started,
    );
    return {
      isError: true,
      content: [{ type: 'text', text: msg }],
    };
  }
}

export async function handleJsonRpcMessage(body: JsonRpcRequest): Promise<Record<string, unknown> | null> {
  const { id, method, params } = body;

  // Notifications have no id and require no JSON-RPC response payload
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null;
  }

  if (method === 'initialize') {
    desktopStore.logActivity('mcp', 'mcp:initialize', 'Claude MCP handshake', 'Connected to Claude Linux Desktop', 'ok', 2);
    return {
      jsonrpc: '2.0',
      id: id ?? null,
      result: {
        protocolVersion: '2025-03-26',
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: {
          name: 'claude-linux-desktop-mcp',
          version: '2.0.0',
        },
        instructions:
          'You are connected to a live Debian GNU/Linux 12 (Bookworm) X11 desktop (1280x720 on DISPLAY=:99) running Openbox, Chromium, XFCE4 Terminal, Mousepad, PCManFM, and Galculator. You have full autonomous control: use run_bash for shell/root commands, file_* for filesystem operations, open_app / browser_navigate to launch GUI apps or websites, window_list / window_control to manage windows, and desktop_screenshot / desktop_click / desktop_drag / desktop_scroll / desktop_type / desktop_key to see and control the live GUI.',
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id: id ?? null, result: {} };
  }

  if (method === 'prompts/list') {
    return {
      jsonrpc: '2.0',
      id: id ?? null,
      result: { prompts: [] },
    };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id: id ?? null,
      result: { tools: MCP_TOOLS },
    };
  }

  if (method === 'tools/call') {
    const toolName = String(params?.name ?? '');
    const toolArgs = (params?.arguments as Record<string, unknown>) || {};
    const toolResult = await callMcpTool(toolName, toolArgs);
    return {
      jsonrpc: '2.0',
      id: id ?? null,
      result: toolResult,
    };
  }

  if (method === 'resources/list') {
    return {
      jsonrpc: '2.0',
      id: id ?? null,
      result: {
        resources: [
          {
            uri: 'linux://desktop/state',
            name: 'Debian Linux 12 Desktop State & Open X11 Windows',
            mimeType: 'application/json',
          },
          {
            uri: 'linux://fs/desktop',
            name: '/root/Desktop Directory Listing',
            mimeType: 'application/json',
          },
        ],
      },
    };
  }

  if (method === 'resources/read') {
    const uri = String(params?.uri ?? '');
    if (uri === 'linux://desktop/state' || uri === 'win10://desktop/state') {
      const meta = await realLinuxDesktop.getSnapshotMeta();
      return {
        jsonrpc: '2.0',
        id: id ?? null,
        result: {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(meta, null, 2),
            },
          ],
        },
      };
    }
    if (uri === 'linux://fs/desktop' || uri === 'win10://drive/desktop') {
      const entries = fs.readdirSync('/root/Desktop', { withFileTypes: true }).map((e) => ({
        name: e.name,
        path: path.join('/root/Desktop', e.name),
        type: e.isDirectory() ? 'dir' : 'file',
      }));
      return {
        jsonrpc: '2.0',
        id: id ?? null,
        result: {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify({ path: '/root/Desktop', entries }, null, 2),
            },
          ],
        },
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: {
      code: -32601,
      message: `Method not found: ${method}`,
    },
  };
}

export async function handleStreamableMcpPost(req: Request, res: Response): Promise<void> {
  if (!verifyMcpAuth(req)) {
    res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized Bearer token' } });
    return;
  }

  const body = req.body as JsonRpcRequest | JsonRpcRequest[];
  const sessionId = (req.headers['mcp-session-id'] as string) || `mcp-${Date.now().toString(36)}`;
  res.setHeader('Mcp-Session-Id', sessionId);

  if (Array.isArray(body)) {
    const responses = (await Promise.all(body.map((item) => handleJsonRpcMessage(item)))).filter(Boolean);
    res.status(200).json(responses);
    return;
  }

  const response = await handleJsonRpcMessage(body);
  if (response === null) {
    res.status(202).end();
    return;
  }
  res.status(200).json(response);
}

function safeMcpSseWrite(res: Response, chunk: string): boolean {
  if (res.writableEnded || res.destroyed) return false;
  try {
    res.write(chunk);
    return true;
  } catch {
    return false;
  }
}

export function handleStreamableMcpGet(req: Request, res: Response): void {
  if (!verifyMcpAuth(req)) {
    res.status(401).end('Unauthorized');
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });
  res.on('error', () => {});
  safeMcpSseWrite(res, ': connected\n\n');
  const keepalive = setInterval(() => {
    if (!safeMcpSseWrite(res, ': keepalive\n\n')) {
      clearInterval(keepalive);
    }
  }, 15000);
  req.on('close', () => {
    clearInterval(keepalive);
  });
}

export function handleLegacySseGet(req: Request, res: Response): void {
  if (!verifyMcpAuth(req)) {
    res.status(401).end('Unauthorized');
    return;
  }
  const sessionId = `sse-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });
  res.on('error', () => {});
  sseClients.set(sessionId, res);
  desktopStore.setMcpSessionCount(sseClients.size);
  safeMcpSseWrite(res, `event: endpoint\ndata: /messages?sessionId=${sessionId}\n\n`);

  const keepalive = setInterval(() => {
    if (!safeMcpSseWrite(res, ': keepalive\n\n')) {
      clearInterval(keepalive);
      sseClients.delete(sessionId);
      desktopStore.setMcpSessionCount(sseClients.size);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(keepalive);
    sseClients.delete(sessionId);
    desktopStore.setMcpSessionCount(sseClients.size);
  });
}

export async function handleLegacySsePost(req: Request, res: Response): Promise<void> {
  if (!verifyMcpAuth(req)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const sessionId = String(req.query.sessionId || '');
  const sseRes = sseClients.get(sessionId);
  const body = req.body as JsonRpcRequest;
  const response = await handleJsonRpcMessage(body);
  if (sseRes && response !== null) {
    const ok = safeMcpSseWrite(sseRes, `event: message\ndata: ${JSON.stringify(response)}\n\n`);
    if (!ok) {
      sseClients.delete(sessionId);
      desktopStore.setMcpSessionCount(sseClients.size);
    }
  }
  res.status(202).json(response ?? { ok: true });
}

export function getMcpToolManifest() {
  return MCP_TOOLS;
}
