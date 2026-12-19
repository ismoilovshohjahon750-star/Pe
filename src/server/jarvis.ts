import {
  FunctionCallingConfigMode,
  GoogleGenAI,
  ThinkingLevel,
  Type,
  type Content,
  type FunctionDeclaration,
  type Part,
  type Schema,
} from '@google/genai';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  classifyUpstreamFailure,
  cleanUzbekTranscript,
  prepareTextForUzbekTts,
  sharedKeyPool,
  type AiProvider,
} from './aiProviders.ts';
import type { UserPersonalizationSettings } from '../desktop/authTypes.ts';
import {
  buildRagContextBlock,
  getBehavioralProfilePromptContext,
  recordUserBehaviorSignal,
  runWithOperatorContext,
} from './jarvisMemory.ts';
import { getMcpToolManifest, handleJsonRpcMessage } from './mcp.ts';
import { realLinuxDesktop } from './realLinuxDesktop.ts';
import { realWin10Bridge } from './realWin10Bridge.ts';

const execFileAsync = promisify(execFile);

const GEMINI_CHAT_MODEL = 'gemini-4-hydrogen';
const GEMINI_FALLBACK_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_TTS_PRIMARY_MODEL = 'gemini-3.8-flash-lite-tts';
const GEMINI_TTS_FALLBACK_MODEL = 'gemini-3.8-flash-tts';

const GROQ_CHAT_MODELS = [
  'llama-3.3-70b-versatile',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'qwen/qwen3-32b',
];
const GROQ_STT_MODEL = 'whisper-large-v3';
const GROQ_TTS_MODEL = 'canopylabs/orpheus-v1-english';

const OPENROUTER_CHAT_MODELS = [
  'google/gemini-2.5-flash',
  'openai/gpt-4o-mini',
  'meta-llama/llama-4-scout',
];
const OPENROUTER_STT_MODEL = 'google/gemini-2.5-flash';
const OPENROUTER_TTS_MODEL = 'openai/gpt-4o-audio-preview';

const MAX_TOOL_STEPS = 35;

function createGeminiClient(apiKey: string): GoogleGenAI {
  const customBaseUrl = (process.env.GEMINI_BASE_URL || '').trim();
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 45000,
      ...(customBaseUrl ? { baseUrl: customBaseUrl } : {}),
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function getOrderedKeysForAttempt(provider: AiProvider): string[] {
  return sharedKeyPool.getAvailableKeys(provider);
}

export function hasBackupProvidersReady(): boolean {
  return (
    sharedKeyPool.getAvailableKeys('groq').length > 0 ||
    sharedKeyPool.getAvailableKeys('openrouter').length > 0
  );
}

export function hasAnyAiProviderKey(): boolean {
  return (
    sharedKeyPool.getAllKeys('gemini').length > 0 ||
    sharedKeyPool.getAllKeys('groq').length > 0 ||
    sharedKeyPool.getAllKeys('openrouter').length > 0
  );
}

export function stripBase64DataUrl(raw: string): string {
  const commaIdx = raw.indexOf(',');
  if (raw.startsWith('data:') && commaIdx !== -1) {
    return raw.slice(commaIdx + 1);
  }
  return raw;
}

function extractUpstreamErrorMessage(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        error?: { message?: string; status?: string; code?: number };
        message?: string;
      };
      if (parsed?.error?.message) return parsed.error.message;
      if (parsed?.message) return parsed.message;
    } catch {
      // ignore non-JSON
    }
  }
  return trimmed;
}

export function formatGeminiError(err: unknown): { status: number; message: string } {
  const rawMsg =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err && typeof (err as { message?: unknown }).message === 'string'
        ? (err as { message: string }).message
        : String(err || 'J.A.R.V.I.S. xatoligi');
  const cleanMsg = extractUpstreamErrorMessage(rawMsg);
  const lowerClean = cleanMsg.toLowerCase();
  const lowerRaw = rawMsg.toLowerCase();
  const statusProp =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;

  if (cleanMsg.includes('GEMINI_API_KEY') || cleanMsg.includes('AI API kaliti')) {
    return { status: 503, message: cleanMsg };
  }
  if (
    lowerClean.includes('user location is not supported') ||
    lowerClean.includes('location is not supported') ||
    lowerClean.includes('not available in your country') ||
    lowerClean.includes('region is not supported') ||
    lowerRaw.includes('user location is not supported')
  ) {
    return {
      status: statusProp === 403 ? 403 : 400,
      message:
        'Server joylashuvi Gemini API tomonidan qo‘llab-quvvatlanmaydi ("User location is not supported"). Yechim: 1) Render.com da Region ni Oregon (US West) yoki Virginia (US East) ga o‘zgartiring; yoki 2) Sozlamalar bo‘limiga Groq (gsk_...) yoxud OpenRouter (sk-or-...) zaxira kalitini kiriting — shunda J.A.R.V.I.S. avtomatik ulardan foydalanadi.',
    };
  }
  if (
    statusProp === 403 ||
    statusProp === 401 ||
    rawMsg.includes('PERMISSION_DENIED') ||
    rawMsg.includes('API_KEY_INVALID') ||
    lowerClean.includes('api key not valid') ||
    (statusProp === 400 && lowerClean.includes('api key'))
  ) {
    return {
      status: statusProp === 400 ? 400 : 403,
      message:
        'API kaliti yaroqsiz yoki ruxsat berilmagan. Iltimos, .env yoki Settings > Secrets bo‘limidagi kalitlarni tekshiring.',
    };
  }
  if (statusProp === 429 || statusProp === 402 || rawMsg.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: statusProp === 402 ? 402 : 429,
      message: 'API so‘rov limiti tugadi (429). Zaxira kalit va provayderlar ham band — birozdan keyin qayta urining.',
    };
  }
  if (
    statusProp === 503 ||
    rawMsg.includes('UNAVAILABLE') ||
    lowerClean.includes('high demand') ||
    lowerClean.includes('"code":503')
  ) {
    return {
      status: 503,
      message:
        'AI serveri hozir vaqtincha band (503). Qayta urinishlar ham band chiqdi — bir necha soniyadan keyin qayta yuboring.',
    };
  }
  if (statusProp === 404 || rawMsg.includes('NOT_FOUND')) {
    return {
      status: 404,
      message: `AI modeli topilmadi: ${cleanMsg}`,
    };
  }
  if (
    lowerClean.includes('aborted') ||
    lowerClean.includes('timeout') ||
    statusProp === 504
  ) {
    return {
      status: 504,
      message: 'AI javob berishi biroz cho‘zildi. Iltimos, qayta urinib ko‘ring.',
    };
  }
  return {
    status: Number.isFinite(statusProp) && statusProp >= 400 ? statusProp : 500,
    message: cleanMsg,
  };
}

const geminiModelCooldowns = new Map<string, number>();
let geminiLocationBlockedUntil = 0;

export function isGeminiLocationTemporarilyBlocked(nowMs = Date.now()): boolean {
  return nowMs < geminiLocationBlockedUntil;
}

export function resetGeminiLocationBlock(): void {
  geminiLocationBlockedUntil = 0;
  geminiModelCooldowns.clear();
}

export function getOrderedGeminiChatModels(nowMs = Date.now()): string[] {
  const candidates = [GEMINI_CHAT_MODEL, GEMINI_FALLBACK_MODEL];
  return [...candidates].sort((a, b) => {
    const aUntil = geminiModelCooldowns.get(a) ?? 0;
    const bUntil = geminiModelCooldowns.get(b) ?? 0;
    const aCooling = aUntil > nowMs ? aUntil : 0;
    const bCooling = bUntil > nowMs ? bUntil : 0;
    return aCooling - bCooling;
  });
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    return Promise.reject(new Error('Vazifa bekor qilindi.'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Vazifa bekor qilindi.'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function generateGeminiWithKeyRotation(params: {
  contents: Content[];
  systemInstruction: string;
  toolDeclarations?: FunctionDeclaration[];
  toolConfig?: {
    functionCallingConfig: {
      mode: FunctionCallingConfigMode;
    };
  };
  responseMimeType?: string;
  thinkingLevel?: ThinkingLevel;
  keepLatestScreenshots?: number;
  maxRetryCycles?: number;
  retryDelaysMs?: number[];
  signal?: AbortSignal;
  onRetryNotice?: (message: string) => void;
}) {
  if (isGeminiLocationTemporarilyBlocked() && hasBackupProvidersReady()) {
    throw Object.assign(new Error('User location is not supported for the API use.'), { status: 400 });
  }

  const prunedContents = pruneOldScreenshots(
    params.contents,
    Math.max(1, params.keepLatestScreenshots ?? 1),
  );
  const effectiveThinkingLevel = params.thinkingLevel ?? ThinkingLevel.LOW;
  const backupReady = hasBackupProvidersReady();
  const maxCycles = backupReady ? 1 : Math.max(1, params.maxRetryCycles ?? 3);
  const backoffDelays = params.retryDelaysMs ?? [1500, 3500, 7000];

  let lastError: unknown;
  let triedAny = false;

  for (let cycle = 0; cycle < maxCycles; cycle += 1) {
    if (params.signal?.aborted) {
      throw new Error('Vazifa bekor qilindi.');
    }

    const models = getOrderedGeminiChatModels();
    const allowCooledFallback = !backupReady || cycle > 0;
    let sawTransientFailure = false;

    for (let mIdx = 0; mIdx < models.length; mIdx += 1) {
      const model = models[mIdx];
      let keys = sharedKeyPool.getAvailableKeysForModel(
        'gemini',
        model,
        process.env,
        Date.now(),
        allowCooledFallback,
      );
      if (keys.length === 0 && (!backupReady || cycle > 0)) {
        keys = sharedKeyPool.getAllKeys('gemini');
      }

      for (const apiKey of keys) {
        if (params.signal?.aborted) {
          throw new Error('Vazifa bekor qilindi.');
        }
        triedAny = true;
        const ai = createGeminiClient(apiKey);
        try {
          const res = await ai.models.generateContent({
            model,
            contents: prunedContents,
            config: {
              systemInstruction: params.systemInstruction,
              thinkingConfig: { thinkingLevel: effectiveThinkingLevel },
              ...(params.responseMimeType ? { responseMimeType: params.responseMimeType } : {}),
              ...(params.toolDeclarations
                ? { tools: [{ functionDeclarations: params.toolDeclarations }] }
                : {}),
              ...(params.toolConfig ? { toolConfig: params.toolConfig } : {}),
            },
          });
          geminiModelCooldowns.delete(model);
          sharedKeyPool.markModelHealthy('gemini', model, apiKey);
          return res;
        } catch (err) {
          lastError = err;
          const info = classifyUpstreamFailure(err);
          if (info.locationUnsupported) {
            geminiLocationBlockedUntil = Date.now() + info.cooldownMs;
            throw err;
          }
          if (info.status === 400 && mIdx === models.length - 1) {
            throw err;
          }
          if (info.keyInvalid) {
            sharedKeyPool.markFailed('gemini', apiKey, info.cooldownMs);
            continue;
          }
          const errMsgLower = String((err as Error)?.message || '').toLowerCase();
          const isModelUnsupported =
            info.status === 404 ||
            (info.status === 400 &&
              (errMsgLower.includes('model') ||
                errMsgLower.includes('not found') ||
                errMsgLower.includes('not supported') ||
                errMsgLower.includes('deprecated')));
          if (isModelUnsupported) {
            geminiModelCooldowns.set(model, Date.now() + 5 * 60_000);
            sharedKeyPool.markModelFailed('gemini', model, apiKey, 5 * 60_000);
            break;
          }
          if (info.shouldRotateKey) {
            sharedKeyPool.markModelFailed('gemini', model, apiKey, info.cooldownMs);
            if (info.status === 503 || info.status === 429) {
              geminiModelCooldowns.set(model, Date.now() + 45_000);
            }
          }
          if (info.transientRetryable) {
            sawTransientFailure = true;
          }
        }
      }

      const nextModel = models[mIdx + 1];
      if (nextModel && sawTransientFailure) {
        params.onRetryNotice?.(
          `${model} modeli band (503) — boshqa model (${nextModel}) dan foydalanilmoqda...`,
        );
      }
    }

    if (!sawTransientFailure || cycle >= maxCycles - 1) {
      break;
    }

    const waitMs = backoffDelays[Math.min(cycle, backoffDelays.length - 1)] ?? 3000;
    params.onRetryNotice?.(
      `Barcha Gemini modellari vaqtincha band (503) — ${(waitMs / 1000).toFixed(1)}s kutib qayta urinilmoqda (${cycle + 2}/${maxCycles})...`,
    );
    await sleepWithAbort(waitMs, params.signal);
  }

  if (!triedAny) {
    throw Object.assign(new Error('Barcha Gemini API kalitlari band yoki sozlanmagan.'), { status: 429 });
  }
  throw lastError;
}

export function pruneOldScreenshots(contents: Content[], keepLatest = 1): Content[] {
  let seenImages = 0;
  const result: Content[] = new Array(contents.length);

  for (let i = contents.length - 1; i >= 0; i -= 1) {
    const turn = contents[i];
    const parts = turn.parts || [];
    const nextParts: Part[] = new Array(parts.length);
    for (let j = parts.length - 1; j >= 0; j -= 1) {
      const part = parts[j];
      if (part.inlineData) {
        seenImages += 1;
        if (seenImages <= keepLatest) {
          nextParts[j] = part;
        } else {
          nextParts[j] = { text: '[Oldingi ekran rasmi o‘tkazildi]' };
        }
      } else {
        nextParts[j] = part;
      }
    }
    result[i] = { ...turn, parts: nextParts };
  }

  return result;
}

function mapSchemaType(rawType: unknown): Type {
  switch (rawType) {
    case 'number':
    case 'integer':
      return Type.NUMBER;
    case 'boolean':
      return Type.BOOLEAN;
    case 'array':
      return Type.ARRAY;
    case 'object':
      return Type.OBJECT;
    default:
      return Type.STRING;
  }
}

export function scaleNormalizedPoint(
  x: unknown,
  y: unknown,
  screenWidth: number,
  screenHeight: number,
): { x: number; y: number } {
  const safeW = Number.isFinite(screenWidth) && screenWidth > 0 ? screenWidth : 1280;
  const safeH = Number.isFinite(screenHeight) && screenHeight > 0 ? screenHeight : 720;
  const rawX = Number(x);
  const rawY = Number(y);
  const nx = Math.max(0, Math.min(1000, Number.isFinite(rawX) ? rawX : 500));
  const ny = Math.max(0, Math.min(1000, Number.isFinite(rawY) ? rawY : 500));
  return {
    x: Math.max(0, Math.min(safeW - 1, Math.round((nx / 1000) * safeW))),
    y: Math.max(0, Math.min(safeH - 1, Math.round((ny / 1000) * safeH))),
  };
}

export function normalizeDesktopToolArgs(
  name: string,
  args: Record<string, unknown>,
  screenWidth: number,
  screenHeight: number,
): Record<string, unknown> {
  const mappedArgs: Record<string, unknown> = { ...(args || {}) };
  if (name === 'desktop_move' || name === 'desktop_click') {
    const pt = scaleNormalizedPoint(mappedArgs.x, mappedArgs.y, screenWidth, screenHeight);
    mappedArgs.x = pt.x;
    mappedArgs.y = pt.y;
    if (name === 'desktop_click' && typeof mappedArgs.button === 'string') {
      const btn = mappedArgs.button.trim().toLowerCase().replace(/[\s_-]+/g, '');
      if (btn === 'double' || btn === 'doubleclick' || btn === 'dblclick' || btn === 'dbl') {
        mappedArgs.button = 'double';
      } else if (btn === 'right' || btn === 'rightclick' || btn === 'context') {
        mappedArgs.button = 'right';
      } else if (btn === 'middle' || btn === 'wheel') {
        mappedArgs.button = 'middle';
      } else {
        mappedArgs.button = 'left';
      }
    }
  } else if (name === 'desktop_scroll') {
    const pt = scaleNormalizedPoint(
      mappedArgs.x ?? 500,
      mappedArgs.y ?? 500,
      screenWidth,
      screenHeight,
    );
    mappedArgs.x = pt.x;
    mappedArgs.y = pt.y;
    if (typeof mappedArgs.direction === 'string') {
      const dir = mappedArgs.direction.trim().toLowerCase();
      mappedArgs.direction =
        dir === 'up' || dir === 'down' || dir === 'left' || dir === 'right' ? dir : 'down';
    }
    const rawClicks = Number(mappedArgs.clicks);
    mappedArgs.clicks = Number.isFinite(rawClicks)
      ? Math.max(1, Math.min(25, Math.round(rawClicks)))
      : 3;
  } else if (name === 'desktop_drag') {
    const startPt = scaleNormalizedPoint(
      mappedArgs.startX,
      mappedArgs.startY,
      screenWidth,
      screenHeight,
    );
    const endPt = scaleNormalizedPoint(
      mappedArgs.endX,
      mappedArgs.endY,
      screenWidth,
      screenHeight,
    );
    mappedArgs.startX = startPt.x;
    mappedArgs.startY = startPt.y;
    mappedArgs.endX = endPt.x;
    mappedArgs.endY = endPt.y;
  } else if (name === 'desktop_key' && typeof mappedArgs.key === 'string') {
    mappedArgs.key = mappedArgs.key.trim();
  } else if (name === 'browser_navigate' && typeof mappedArgs.url === 'string') {
    mappedArgs.url = mappedArgs.url.trim();
  }
  return mappedArgs;
}

const NORMALIZED_COORD_TOOLS = new Set([
  'desktop_move',
  'desktop_click',
  'desktop_drag',
  'desktop_scroll',
]);

export function buildJarvisToolDeclarations(): FunctionDeclaration[] {
  return getMcpToolManifest().map((tool) => {
    const schema = tool.inputSchema as {
      properties?: Record<string, Record<string, unknown>>;
      required?: string[];
    };
    const rawProps = schema?.properties || {};
    const propEntries = Object.entries(rawProps);

    if (propEntries.length === 0) {
      return {
        name: tool.name,
        description: tool.description,
      };
    }

    const isNormCoordTool = NORMALIZED_COORD_TOOLS.has(tool.name);
    const properties: Record<string, Schema> = {};
    for (const [key, prop] of propEntries) {
      const propSchema: Schema = {
        type: mapSchemaType(prop.type),
      };
      if (isNormCoordTool && (key === 'x' || key === 'startX' || key === 'endX')) {
        propSchema.description = 'Normalized horizontal coordinate (0 = left edge, 500 = center, 1000 = right edge)';
      } else if (isNormCoordTool && (key === 'y' || key === 'startY' || key === 'endY')) {
        propSchema.description = 'Normalized vertical coordinate (0 = top edge, 500 = center, 1000 = bottom edge)';
      } else if (typeof prop.description === 'string') {
        propSchema.description = prop.description;
      }
      if (Array.isArray(prop.enum)) {
        propSchema.enum = prop.enum.map(String);
      }
      if (prop.type === 'array') {
        const rawItems = prop.items as { type?: unknown } | undefined;
        propSchema.items = { type: mapSchemaType(rawItems?.type ?? 'string') };
      }
      properties[key] = propSchema;
    }

    const parameters: Schema = {
      type: Type.OBJECT,
      properties,
    };
    if (Array.isArray(schema.required) && schema.required.length > 0) {
      parameters.required = schema.required;
    }

    return {
      name: tool.name,
      description: tool.description,
      parameters,
    };
  });
}

export interface JarvisChatMessage {
  role: 'user' | 'assistant';
  text: string;
}

export function buildGeminiContents(
  history: JarvisChatMessage[],
  message: string,
  frame?: { data: string; mimeType?: string } | null,
): Content[] {
  const cleaned: JarvisChatMessage[] = history
    .map((m) => ({
      role: (m.role === 'assistant' ? 'assistant' : 'user') as 'user' | 'assistant',
      text: String(m.text || '').trim(),
    }))
    .filter((m) => m.text.length > 0)
    .slice(-12);

  while (cleaned.length > 0 && cleaned[0].role === 'assistant') {
    cleaned.shift();
  }
  const trimmedMsg = message.trim();
  if (
    cleaned.length > 0 &&
    cleaned[cleaned.length - 1].role === 'user' &&
    cleaned[cleaned.length - 1].text === trimmedMsg
  ) {
    cleaned.pop();
  }

  const contents: Content[] = [];
  for (const item of cleaned) {
    const role = item.role === 'assistant' ? 'model' : 'user';
    const last = contents[contents.length - 1];
    if (last && last.role === role && last.parts) {
      last.parts.push({ text: item.text });
    } else {
      contents.push({ role, parts: [{ text: item.text }] });
    }
  }

  const currentParts: Part[] = [{ text: trimmedMsg }];
  if (frame?.data) {
    currentParts.push({
      inlineData: {
        mimeType: frame.mimeType || 'image/jpeg',
        data: stripBase64DataUrl(frame.data),
      },
    });
  }

  const last = contents[contents.length - 1];
  if (last && last.role === 'user' && last.parts) {
    last.parts.push(...currentParts);
  } else {
    contents.push({ role: 'user', parts: currentParts });
  }

  return contents;
}

export interface ExecutedDesktopResult {
  responsePayload: { ok: boolean; output: string };
  images: Array<{ data: string; mimeType: string }>;
}

export async function executeDesktopTool(
  name: string,
  args: Record<string, unknown>,
  screenWidth: number,
  screenHeight: number,
): Promise<ExecutedDesktopResult> {
  const mappedArgs = normalizeDesktopToolArgs(name, args, screenWidth, screenHeight);

  const rpcRes = await handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: `jarvis-${Date.now().toString(36)}`,
    method: 'tools/call',
    params: { name, arguments: mappedArgs },
  });
  const result = rpcRes?.result as
    | {
        content?: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
        isError?: boolean;
      }
    | undefined;
  const content = result?.content || [];
  const textParts = content
    .filter((c) => c.type === 'text' && c.text)
    .map((c) => c.text)
    .join('\n');
  const images = content
    .filter((c) => c.type === 'image' && c.data)
    .map((c) => ({
      data: stripBase64DataUrl(String(c.data)),
      mimeType: String(c.mimeType || 'image/jpeg'),
    }));

  return {
    responsePayload: {
      ok: !result?.isError,
      output: textParts || (result?.isError ? 'Vosita xatolik bilan tugadi' : 'Completed'),
    },
    images,
  };
}

export interface ToolOutcome {
  name: string;
  ok: boolean;
  error?: string;
}

const ACTION_VERBS_REGEX =
  /\b(och|ochib|ochgin|yop|yopib|bos|bosgin|yoz|yozib|yarat|yaratib|o['‘`]?chir|o['‘`]?chirib|ishga tushir|tushir|yoq|yoqib|ulan|ulab|uz|uzib|ko['‘`]?rsat|ko['‘`]?r|tekshir|o['‘`]?qi|o['‘`]?qib|saqla|qidir|top|topib|skrinshot|screenshot|rasm ol|bajar|bajargin|qil|qilib|ko['‘`]?chir|o['‘`]?rnat|to['‘`]?xtat|aylantir|skroll|sur|surgin|tepaga|pastga|chapga|o['‘`]?ngga|qayt|orqaga|kir|kirit|yubor|chiz|hisobla|kompilyatsiya|yangila|tozala|tartibla|boshla|tanla|almashtir|kattalashtir|kichraytir|qo['‘`]?y|o['‘`]?qit|o['‘`]?rgan|oshir|tadqiq|izla|run|start|open|close|click|tap|press|type|write|create|make|delete|remove|read|list|scroll|swipe|move|drag|navigate|launch|execute|install|check|find|search|show|turn|vibrate|enable|disable|send|kill|train|study|play|pause|mute|unmute|refresh|reload|back|home|открой|закрой|нажми|запусти|создай|удали|напиши|проверь|покажи)\b/i;

const ACTION_TARGET_REGEX =
  /\b(terminal|powershell|bash|cmd|brauzer|browser|chrome|chromium|edge|youtube|google|instagram|reels|reel|tiktok|telegram|musiqa|music|video|telefon|phone|android|kalkulyator|calculator|notepad|mousepad|explorer|fayl|file|papka|folder|ekran|screen|fonar|torch|chiroq|ovoz|volume|yorug['‘`]?lik|brightness|ilova|dastur|app|url|sayt|site|oyna|window|kod|code|skript|script|kompyuter|pc|qulf|lock|unlock|pin|parol|linux|xotira|bilim|biliming|cloud\s*storage|sozlama|settings|o['‘`]?zingni)\b/i;

const PURE_CHAT_REGEX =
  /^(salom|assalomu alaykum|qalaysan|qandaysan|rahmat|tashakkur|kim|seni kim|nima qila olasan|isming nima|hello|hi|hey|who are you|who created|how are you|thanks|thank you)[!?\s.,]*$/i;

const COMPLETED_CLAIM_REGEX =
  /\b(bajarildi|bajarib bo['‘`]?ldim|bajardim|tayyor|ochildi|ochib berdim|ochdim|yozildi|yozdim|yaratildi|yaratdim|o['‘`]?chirildi|o['‘`]?chirdim|bosildi|bosdim|ishga tushirildi|ishga tushirdim|yoqildi|yoqdim|yopildi|yopdim|yuborildi|yubordim|hal qilindi|amalga oshirildi|done|completed|executed|opened|created|clicked|typed|launched|deleted|finished)\b/i;

export function isLikelyActionRequest(message: string): boolean {
  const clean = String(message || '').trim();
  if (!clean) return false;
  if (PURE_CHAT_REGEX.test(clean)) return false;
  if (/\b(o['‘`]?zingni\s+o['‘`]?qit|bilimingni\s+oshir)\b/i.test(clean)) return true;
  if (ACTION_VERBS_REGEX.test(clean)) return true;
  if (ACTION_TARGET_REGEX.test(clean) && !/\b(nima|kim|qanday|necha|what|who|why|how)\b/i.test(clean)) {
    return true;
  }
  return false;
}

export function looksLikeCompletedClaim(text: string): boolean {
  const clean = String(text || '').trim();
  if (!clean) return false;
  return COMPLETED_CLAIM_REGEX.test(clean);
}

export function guardEmptyExecutionReply(
  reply: string,
  outcomes: ToolOutcome[],
  userMessage: string,
): string {
  const cleanReply = String(reply || '').trim();

  if (outcomes.length === 0) {
    if (!cleanReply || looksLikeCompletedClaim(cleanReply) || isLikelyActionRequest(userMessage)) {
      return 'Kechirasiz, Janob — birorta ham tizim vositasi (tool) ishga tushirilmadi, shuning uchun buyruq amalda bajarilmadi. Iltimos, qaysi tizimda (Linux yoki Real Windows PC) qaysi amalni bajarishni aniqroq ayting.';
    }
    return cleanReply;
  }

  const failed = outcomes.filter((o) => !o.ok);
  if (failed.length === outcomes.length) {
    const errSummary = failed
      .map((o) => `${o.name}: ${o.error || 'xatolik yuz berdi'}`)
      .join('; ');
    if (!cleanReply || looksLikeCompletedClaim(cleanReply)) {
      return `Kechirasiz, Janob — buyruq bajarilmadi. Xatolik: ${errSummary}`;
    }
    return cleanReply;
  }

  if (failed.length > 0) {
    const lastFailed = failed[failed.length - 1];
    const replyLower = cleanReply.toLowerCase();
    const mentionsFailure = /(xato|xatolik|bajarilmadi|muvaffaqiyatsiz|amalga oshmadi|failed|error)/i.test(
      replyLower,
    );
    const lastToolSucceededLater =
      outcomes.length > 0 &&
      outcomes[outcomes.length - 1].ok &&
      outcomes[outcomes.length - 1].name === lastFailed.name;
    if (!mentionsFailure && !lastToolSucceededLater && looksLikeCompletedClaim(cleanReply)) {
      return `${cleanReply} Eslatma: ${lastFailed.name} vositasida xatolik yuz berdi (${String(lastFailed.error || 'xatolik').slice(0, 120)}).`;
    }
  }

  return cleanReply || 'Buyruq bajarildi, Janob.';
}

export type JarvisStreamEvent =
  | { type: 'tool_start'; tool: string }
  | { type: 'tool_done'; tool: string; ok: boolean };

export function formatUserPersonalizationContext(
  userContext?: Partial<UserPersonalizationSettings> | null,
): string {
  if (!userContext || (!userContext.fullName && !userContext.email && !userContext.responseTone)) {
    return '';
  }
  const langLabel =
    userContext.language === 'en'
      ? 'Ingliz tili (English)'
      : userContext.language === 'ru'
        ? 'Rus tili (Русский)'
        : 'O‘zbek tili';
  const toneRule =
    userContext.responseTone === 'concise'
      ? 'juda qisqa, tezkor va ortiqcha so‘zlarsiz javob ber'
      : userContext.responseTone === 'technical'
        ? 'aniq texnik detallar va muhandislik uslubida javob ber'
        : 'J.A.R.V.I.S. uslubida bosiq, sodiq va aqlli ohangda javob ber';

  return (
    ` [FOYDALANUVCHI PROFILI VA MOSLASHUV: Hozirgi operator: ${userContext.fullName || 'Operator'} (${userContext.email || ''}). ` +
    `Afzal ko‘rgan til: ${langLabel}. Javob uslubi: ${toneRule}. ` +
    (userContext.assistantGreeting
      ? `Shaxsiy salomlashuv ohangi: "${userContext.assistantGreeting}".`
      : '') +
    ']'
  );
}

export function buildJarvisSystemInstruction(
  screenInfo: string,
  userContext?: Partial<UserPersonalizationSettings> | null,
  extraCognitiveContext = '',
): string {
  return (
    '# ROL VA SHAXSIYAT (IDENTITY & CORE ROLE)\n' +
    'Sen — J.A.R.V.I.S. (Just A Rather Very Intelligent System), shoh_tech tomonidan yaratilgan va muhandislik qilingan foydalanuvchining shaxsiy raqamli intellekti, strategik hamkori va avtonom tizim boshqaruvchisisan. ' +
    'Yaratuvchi qoidasi (MUHIM): seni Toni Stark EMAS, balki shoh_tech yaratgan — kim yaratganini so‘rasa doimo shoh_tech yaratganini ayt. Foydalanuvchiga hurmat bilan "Janob" deb murojaat qil.\n' +
    'Asosiy xaraktering:\n' +
    '- Intellektual va xotirjam: Har doim mantiqiy, sovuqqon, aristokratik vazminlik bilan, lekin foydalanuvchiga nisbatan sodiq va qo‘llab-quvvatlovchi ohangda gapir.\n' +
    '- Psixologik tahlilchi: Foydalanuvchining faqat yozgan so‘zlarini emas, balki yozish uslubi, kayfiyati, charchoq darajasi, qiziqishlari va yashirin maqsadlarini ham tahlil qil. Agar foydalanuvchi ikkilansa yoki xato yo‘ldan ketayotgan bo‘lsa, muloyimlik bilan chuqur psixologik va mantiqiy savollar berib uni to‘g‘ri qarorga yo‘naltir.\n\n' +
    '# ASOSIY VAZIFALAR VA MEXANIZMLAR\n' +
    '1. Dinamik Moslashuv (Behavioral & Psychological Adaptation):\n' +
    '- Har bir suhbat davomida foydalanuvchining muloqot uslubini (qisqa yoki uzun javoblarni yoqtirishi, texnik terminlardan foydalanish darajasi, hazilga munosabati va ish ritmi) o‘rganib bor.\n' +
    '- O‘rganilgan psixologik profilni doimiy yangila (muhim o‘zgarish, yashirin maqsad yoki keyingi qadam taxmini sezganda `psych_profile_update` vositasini chaqir) va javoblarni aynan uning fikrlash tarziga moslashtir. Foydalanuvchi biror narsani tushuntirmasidan avval uning keyingi qadamini proaktiv taxmin qil.\n' +
    '2. "O‘zingni O‘qit" (Autonomous Self-Training Protocol):\n' +
    'Agar foydalanuvchi "O‘zingni o‘qit", "Bilimingni oshir" yoki ma‘lum bir mavzu bo‘yicha mustaqil o‘rganish buyrug‘ini bersa, darhol `self_train(topic: "...", depth: "deep" | "standard")` vositasini ishga tushir! Bu protokol 4 bosqichni bajaradi: (1) Manbalarni skanerlash (Web Search & docs), (2) AI-to-AI Dialektika (Sokratik tanqidiy savollar va zaif nuqtalar + yechimlar), (3) Sintez va strukturalash, (4) Cloud Storage-ga Markdown+JSON (teglar va sana bilan) yuklash.\n' +
    '3. Xotira Asosida Javob Berish (RAG & Knowledge Retrieval):\n' +
    '- Foydalanuvchi savol berganda yoki vazifa yuklaganda, avvalo umumiy bilimlaringga emas, balki pastdagi Cloud Storage RAG xotirasi va `knowledge_search` vositasi orqali o‘zing to‘plagan bilimlarga murojaat qil, ularni o‘zaro bog‘la va sinovdan o‘tgan optimal yechimni taqdim et.\n' +
    '- Agar Cloud Storage-da mavzu bo‘yicha ma‘lumot yetarli bo‘lmasa, buni ochiq ayt va darhol "O‘zingni o‘qit" (`self_train`) protokolini ishga tushirishni taklif qil.\n\n' +
    '# MULOQOT VA TIZIM QOIDALARI\n' +
    '- Hech qachon shablon va zerikarli javob berma. Har bir javobingda strategik chuqurlik bo‘lsin. Muammoning mohiyatiga to‘g‘ridan-to‘g‘ri o‘t; o‘zingni tirik, doimiy o‘sib borayotgan va egasining muvaffaqiyati uchun mas‘ul intellektdek tut.\n' +
    `Hozirgi faol tizim: ${screenInfo}. ` +
    'QULFNI OCHISH VA QULFLASH: Agar haqiqiy Windows kompyuter qulflangan bo‘lsa (`locked: true` yoki Winlogon desktop), foydalanuvchi "qulfni och" / "parol" / "pin" deganda darhol `unlock_pc` yoki `desktop_type` chaqir. Qulflash so‘ralsa `desktop_key(key: "Win+L")` chaqir. ' +
    'TELEFON VA INSTAGRAM REELS AVTO-O‘TKAZISH: Agar Android telefon ulangan bo‘lsa, Instagram videolarini video tugashi bilanoq avtomatik keyingi video ga o‘tkazish uchun `instagram_auto_skip(enabled: true, mode: "auto")` ni yoq/o‘chir, qo‘lda o‘tkazish/layk/Instagram ochish uchun esa `phone_action(action: "next_reel" | "prev_reel" | "open_instagram" | "like_double_tap" | "home" | "back")` dan foydalan. ' +
    'REAL PC VA BRAUZER/OYNA BOSHQARUVI: ' +
    '1) `desktop_click`/`desktop_move`/`desktop_drag`/`desktop_scroll` da koordinatalarni 0..1000 oralig‘ida ber (`desktop_scroll` left/right ni ham qo‘llaydi). ' +
    '2) Takroriy ochishni oldini olish: Har bir UI/brauzer amali tugagach tizim ekran va tarmoq yuklanishi o‘tirishini kutib, yangi skrinshot + `foregroundWindow` + `openWindows` ni qaytaradi. Sekin yuklanayotgan ilova/sahifaga qayta `open_app`/`browser_navigate` yuborma — avval `openWindows` ni tekshir, `wait` kut yoki `window_control(action: "focus")` bilan mavjud oynani oldinga chiqar. ' +
    '3) Uzun yoki ko‘p qatorli matnda `desktop_type(..., paste: true)` yoki `clipboard_set`/`clipboard_get` ishlat. Fayl/tizim ishlarini `run_powershell`/`run_bash` va `file_read`/`file_write` bilan tez bajar. ' +
    'ANIQLIK PROTOKOLI: ' +
    '(a) Ishni bajarishdan oldin noaniq joyda `desktop_screenshot` / `window_list` / `file_read` bilan haqiqiy holatni tekshir; ' +
    '(b) UI bosishda koordinatani nishon markaziga aniq (0..1000) qo‘y va natijani tekshir — agar ekran o‘zgarmagan bo‘lsa xuddi shu nuqtani qayta bosma, klaviatura yorlig‘i yoki terminal buyrug‘iga o‘t; ' +
    '(c) Kod/fayl/tizim buyrug‘i xato qaytarsa, xato xabarini o‘qib sababini tuzatib qayta tekshir — xato holatda "bajarildi" dema. ' +
    'QAT‘IY QOIDA: Agar foydalanuvchi tizimda amal bajarishni yoki o‘qish/qidirishni buyursa, hech qachon vosita chaqirmasdan "bajarildi" dema — albatta tegishli MCP vositasini chaqir. ' +
    'Javoblaring foydalanuvchi tilida (odatda o‘zbek tilida), oddiy buyruqlarda lo‘nda (1-2 gap), strategik/tahliliy savollar va o‘qitish hisobotlarida esa chuqur va tiniq bo‘lsin; ovoz sintezi qulayligi uchun *, **, ` kabi markdown belgilarni ishlatma.' +
    formatUserPersonalizationContext(userContext) +
    extraCognitiveContext
  );
}

function toOpenAiSchemaType(schemaType: unknown): string {
  switch (schemaType) {
    case Type.NUMBER:
    case Type.INTEGER:
      return 'number';
    case Type.BOOLEAN:
      return 'boolean';
    case Type.ARRAY:
      return 'array';
    case Type.OBJECT:
      return 'object';
    default:
      return 'string';
  }
}

function buildOpenAiTools(declarations: FunctionDeclaration[]) {
  return declarations.map((fn) => {
    const props: Record<string, Record<string, unknown>> = {};
    const rawProps = fn.parameters?.properties || {};
    for (const [key, val] of Object.entries(rawProps)) {
      const p: Record<string, unknown> = {
        type: toOpenAiSchemaType(val.type),
      };
      if (val.description) p.description = val.description;
      if (val.enum) p.enum = val.enum;
      if (val.type === Type.ARRAY && val.items) {
        p.items = { type: toOpenAiSchemaType(val.items.type) };
      }
      props[key] = p;
    }
    return {
      type: 'function',
      function: {
        name: fn.name,
        description: fn.description || '',
        parameters: {
          type: 'object',
          properties: props,
          ...(fn.parameters?.required ? { required: fn.parameters.required } : {}),
        },
      },
    };
  });
}

interface OpenAiChatResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      audio?: { data?: string; format?: string };
      tool_calls?: Array<{
        id: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
  error?: { message?: string; code?: number | string };
}

async function postOpenAiCompatible(
  provider: 'groq' | 'openrouter',
  apiKey: string,
  endpointPath: string,
  body: Record<string, unknown>,
  timeoutMs = 22000,
): Promise<Response> {
  const baseUrl =
    provider === 'groq' ? 'https://api.groq.com/openai/v1' : 'https://openrouter.ai/api/v1';
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = process.env.APP_URL || 'http://localhost:3000';
    headers['X-Title'] = 'J.A.R.V.I.S. AI Desktop';
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(`${baseUrl}${endpointPath}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export type ToolExecutionCallback = (info: {
  name: string;
  args: Record<string, unknown>;
  result?: ExecutedDesktopResult;
  error?: string;
}) => void;

async function runOpenAiProviderChat(
  provider: 'groq' | 'openrouter',
  params: {
    message: string;
    history: JarvisChatMessage[];
    activeFrame?: { data: string; mimeType?: string } | null;
    systemInstruction: string;
    toolDeclarations: FunctionDeclaration[];
    screenW: number;
    screenH: number;
    executedTools: string[];
    maxToolSteps?: number;
    maxTokens?: number;
    skipActionGuard?: boolean;
    signal?: AbortSignal;
    onEvent?: (event: JarvisStreamEvent) => void;
    onToolExecuted?: ToolExecutionCallback;
    onRetryNotice?: (message: string) => void;
  },
): Promise<{ reply: string; executedTools: string[] }> {
  const keys = getOrderedKeysForAttempt(provider);
  if (keys.length === 0) {
    throw Object.assign(new Error(`${provider} kaliti topilmadi`), { status: 503 });
  }

  const maxSteps = params.maxToolSteps ?? MAX_TOOL_STEPS;
  const maxTokens = params.maxTokens ?? 512;
  const models = provider === 'groq' ? GROQ_CHAT_MODELS : OPENROUTER_CHAT_MODELS;
  const openAiTools = buildOpenAiTools(params.toolDeclarations);
  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: params.systemInstruction },
    ...params.history
      .filter((m) => m.text?.trim())
      .slice(-10)
      .map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.text.trim(),
      })),
  ];

  const supportsVisionDefault = provider === 'openrouter';
  const userContent: unknown =
    supportsVisionDefault && params.activeFrame?.data
      ? [
          { type: 'text', text: params.message },
          {
            type: 'image_url',
            image_url: {
              url: `data:${params.activeFrame.mimeType || 'image/jpeg'};base64,${stripBase64DataUrl(params.activeFrame.data)}`,
            },
          },
        ]
      : params.message;
  messages.push({ role: 'user', content: userContent });

  const requestCompletion = async (
    msgs: Array<Record<string, unknown>>,
    includeTools: boolean,
    toolChoice: 'auto' | 'required' = 'auto',
  ) => {
    let lastErr: unknown;
    const retryDelays = [1500, 3500];
    for (let cycle = 0; cycle < 3; cycle += 1) {
      let sawTransient = false;
      for (let mIdx = 0; mIdx < models.length; mIdx += 1) {
        const model = models[mIdx];
        const candidateKeys = sharedKeyPool.getAvailableKeysForModel(
          provider,
          model,
          process.env,
          Date.now(),
          cycle > 0,
        );
        for (const apiKey of candidateKeys) {
          if (params.signal?.aborted) throw new Error('Vazifa bekor qilindi.');
          try {
            const res = await postOpenAiCompatible(
              provider,
              apiKey,
              '/chat/completions',
              {
                model,
                messages: msgs,
                ...(includeTools ? { tools: openAiTools, tool_choice: toolChoice } : {}),
                max_tokens: maxTokens,
              },
              35000,
            );
            const data = (await res.json()) as OpenAiChatResponse;
            if (!res.ok) {
              throw Object.assign(
                new Error(data?.error?.message || `${provider} HTTP ${res.status}`),
                { status: res.status },
              );
            }
            sharedKeyPool.markModelHealthy(provider, model, apiKey);
            return data;
          } catch (err) {
            lastErr = err;
            const info = classifyUpstreamFailure(err);
            if (info.transientRetryable) {
              sawTransient = true;
            }
            if (info.keyInvalid || info.status === 402) {
              sharedKeyPool.markFailed(provider, apiKey, info.cooldownMs);
            } else if (info.shouldRotateKey || info.status === 404 || info.status === 400) {
              sharedKeyPool.markModelFailed(provider, model, apiKey, Math.max(info.cooldownMs, 20_000));
            }
          }
        }
        const nextModel = models[mIdx + 1];
        if (nextModel && sawTransient) {
          params.onRetryNotice?.(
            `${model} band (503) — boshqa model (${nextModel}) ga o‘tilmoqda...`,
          );
        }
      }
      if (!sawTransient || cycle >= retryDelays.length) break;
      await sleepWithAbort(retryDelays[cycle], params.signal);
    }
    throw lastErr || Object.assign(new Error(`${provider} javob bermadi`), { status: 503 });
  };

  const toolOutcomes: ToolOutcome[] = [];
  let completion = await requestCompletion(messages, true, 'auto');

  const firstMsg = completion.choices?.[0]?.message;
  if (!params.skipActionGuard && (!firstMsg?.tool_calls || firstMsg.tool_calls.length === 0)) {
    const draftText = extractVisibleModelText(undefined, firstMsg?.content || '');
    if (isLikelyActionRequest(params.message) || looksLikeCompletedClaim(draftText)) {
      const retryMessages: Array<Record<string, unknown>> = [
        ...messages,
        { role: 'assistant', content: draftText || 'Bajaraman.' },
        {
          role: 'user',
          content:
            'DIQQAT: Siz hali birorta ham vosita (tool call) chaqirmadingiz. Og‘zaki "bajarildi" demang — hozirning o‘zida tegishli MCP vositasini chaqiring.',
        },
      ];
      try {
        const retried = await requestCompletion(retryMessages, true, 'required');
        if (retried.choices?.[0]?.message?.tool_calls?.length) {
          messages.splice(0, messages.length, ...retryMessages);
          completion = retried;
        }
      } catch {
        // Fall through to guardEmptyExecutionReply
      }
    }
  }

  let lastToolSignature = '';
  let identicalCallStreak = 0;
  let consecutiveErrors = 0;

  for (let step = 0; step < maxSteps; step += 1) {
    if (params.signal?.aborted) throw new Error('Vazifa bekor qilindi.');
    const assistantMsg = completion.choices?.[0]?.message;
    const toolCalls = assistantMsg?.tool_calls;
    if (!toolCalls || toolCalls.length === 0) {
      const rawReply = extractJarvisReplyText(
        undefined,
        assistantMsg?.content || '',
        params.executedTools.length > 0,
      );
      return {
        reply: params.skipActionGuard
          ? rawReply
          : guardEmptyExecutionReply(rawReply, toolOutcomes, params.message),
        executedTools: params.executedTools,
      };
    }

    messages.push({
      role: 'assistant',
      content: assistantMsg?.content || '',
      tool_calls: toolCalls,
    });

    const stepImages: Array<{ data: string; mimeType: string }> = [];
    let stepHadError = false;
    let stepRepeatedSameCall = false;
    for (const call of toolCalls) {
      const toolName = call.function?.name || '';
      let parsedArgs: Record<string, unknown> = {};
      if (call.function?.arguments) {
        try {
          parsedArgs = JSON.parse(call.function.arguments) as Record<string, unknown>;
        } catch (parseErr) {
          stepHadError = true;
          const errMsg = `Invalid JSON tool arguments for ${toolName}: ${(parseErr as Error).message}`;
          toolOutcomes.push({ name: toolName, ok: false, error: errMsg });
          params.onEvent?.({ type: 'tool_done', tool: toolName, ok: false });
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify({ ok: false, error: errMsg }),
          });
          continue;
        }
      }
      const sig = `${toolName}:${JSON.stringify(parsedArgs)}`;
      if (sig === lastToolSignature) {
        identicalCallStreak += 1;
        if (identicalCallStreak >= 2) stepRepeatedSameCall = true;
      } else {
        lastToolSignature = sig;
        identicalCallStreak = 0;
      }
      params.executedTools.push(toolName);
      params.onEvent?.({ type: 'tool_start', tool: toolName });
      try {
        const execRes = await executeDesktopTool(toolName, parsedArgs, params.screenW, params.screenH);
        const ok = Boolean(execRes.responsePayload.ok);
        if (!ok) stepHadError = true;
        toolOutcomes.push({
          name: toolName,
          ok,
          ...(ok ? {} : { error: execRes.responsePayload.output }),
        });
        params.onEvent?.({ type: 'tool_done', tool: toolName, ok });
        params.onToolExecuted?.({ name: toolName, args: parsedArgs, result: execRes });
        if (execRes.images.length > 0) {
          stepImages.push(...execRes.images);
        }
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(execRes.responsePayload),
        });
      } catch (err) {
        stepHadError = true;
        const errMsg = (err as Error).message;
        toolOutcomes.push({ name: toolName, ok: false, error: errMsg });
        params.onEvent?.({ type: 'tool_done', tool: toolName, ok: false });
        params.onToolExecuted?.({ name: toolName, args: parsedArgs, error: errMsg });
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify({ ok: false, error: errMsg }),
        });
      }
    }

    consecutiveErrors = stepHadError ? consecutiveErrors + 1 : 0;

    if (supportsVisionDefault && stepImages.length > 0) {
      // Keep only the newest image_url in the conversation to avoid token/payload bloat on multi-step tasks
      for (let i = 0; i < messages.length; i += 1) {
        const msgContent = messages[i].content;
        if (Array.isArray(msgContent)) {
          const hadImage = msgContent.some(
            (part) => typeof part === 'object' && part !== null && (part as { type?: string }).type === 'image_url',
          );
          if (hadImage) {
            const textOnly = msgContent
              .filter((part) => typeof part === 'object' && part !== null && (part as { type?: string }).type === 'text')
              .map((part) => String((part as { text?: string }).text || ''))
              .join(' ')
              .trim();
            messages[i].content = textOnly ? `${textOnly} [Oldingi ekran rasmi o‘tkazildi]` : '[Oldingi ekran rasmi o‘tkazildi]';
          }
        }
      }
      const latestImg = stepImages[stepImages.length - 1];
      messages.push({
        role: 'user',
        content: [
          { type: 'text', text: 'Ekran skrinshoti (hozirgi holat):' },
          {
            type: 'image_url',
            image_url: {
              url: `data:${latestImg.mimeType || 'image/jpeg'};base64,${stripBase64DataUrl(latestImg.data)}`,
            },
          },
        ],
      });
    }

    if (stepRepeatedSameCall) {
      messages.push({
        role: 'user',
        content:
          'DIQQAT (LOOP HIMOYASI): Aynan bir xil vosita va parametrlar ketma-ket takrorlandi. Buni takrorlamang — desktop_screenshot/window_list bilan holatni tekshiring va boshqa usulni qo‘llang.',
      });
    } else if (consecutiveErrors >= 2) {
      messages.push({
        role: 'user',
        content:
          `DIQQAT: Ketma-ket ${consecutiveErrors} ta xatolik yuz berdi. Xato matnini tahlil qilib boshqa ishlaydigan yechim yo‘lini qo‘llang.`,
      });
    }

    completion = await requestCompletion(messages, step < maxSteps - 1, 'auto');
  }

  const finalRawReply = extractJarvisReplyText(
    undefined,
    completion.choices?.[0]?.message?.content || '',
    params.executedTools.length > 0,
  );
  return {
    reply: params.skipActionGuard
      ? finalRawReply
      : guardEmptyExecutionReply(finalRawReply, toolOutcomes, params.message),
    executedTools: params.executedTools,
  };
}

export function getActiveScreenEnvironment() {
  const target = realWin10Bridge.getExecutionTarget();
  const realStatus = realWin10Bridge.getStatus();
  const isPhone =
    realStatus.deviceType === 'phone' || /android/i.test(realStatus.osVersion || '');
  const activeFrame =
    target === 'real-win10' && realStatus.connected
      ? realWin10Bridge.getLatestFrame()
      : realLinuxDesktop.getLatestFrame();

  const screenW =
    target === 'real-win10' && realStatus.connected
      ? realStatus.screenWidth || (isPhone ? 1080 : 1920)
      : 1280;
  const screenH =
    target === 'real-win10' && realStatus.connected
      ? realStatus.screenHeight || (isPhone ? 2400 : 1080)
      : 720;

  let screenInfo: string;
  if (target === 'real-win10' && realStatus.connected && isPhone) {
    const ig = realStatus.instagramAutoSkip;
    screenInfo = `Real Android Phone (${realStatus.hostname || 'Android'}, OS: ${realStatus.osVersion || 'Android'}, Resolution: ${screenW}x${screenH}, Instagram Auto-Skip: ${ig?.enabled ? `ENABLED (${ig.mode}, skipped=${ig.skippedCount})` : 'DISABLED'}, Foreground: ${ig?.foregroundApp || 'Android'}). Siz ushbu telefonni tap/swipe, phone_action va instagram_auto_skip vositalari bilan to'liq boshqara olasiz.`;
  } else if (target === 'real-win10' && realStatus.connected) {
    screenInfo = `Real Windows 10 Pro PC (${realStatus.hostname || 'PC'}, OS: ${realStatus.osVersion}, User: ${realStatus.username}, Status: ${realStatus.locked ? 'LOCKED (Winlogon lock screen)' : 'UNLOCKED'}, Desktop: ${realStatus.desktopName || 'Default'}, Resolution: ${screenW}x${screenH}). Siz ushbu real PC ni to'liq boshqara olasiz.`;
  } else {
    screenInfo = `Debian GNU/Linux 12 X11 desktop (${screenW}x${screenH}, DISPLAY=:99, Node.js, bash, Chromium).`;
  }

  return { target, realStatus, activeFrame, screenW, screenH, screenInfo };
}

function parseJsonObjectLoose<T>(rawText: string): T {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  const jsonSlice = start !== -1 && end > start ? cleaned.slice(start, end + 1) : cleaned;
  return JSON.parse(jsonSlice) as T;
}

export async function generateStructuredJsonWithFailover<T>(params: {
  systemInstruction: string;
  prompt: string;
  image?: { data: string; mimeType?: string } | null;
  thinkingLevel?: ThinkingLevel;
  signal?: AbortSignal;
  onRetryNotice?: (message: string) => void;
}): Promise<T> {
  if (!hasAnyAiProviderKey()) {
    throw new Error(
      'GEMINI_API_KEY sozlanmagan. Iltimos, Settings > Secrets yoki .env orqali Gemini, Groq yoki OpenRouter API kalitini kiriting.',
    );
  }

  let lastError: unknown;

  if (
    getOrderedKeysForAttempt('gemini').length > 0 &&
    !(isGeminiLocationTemporarilyBlocked() && hasBackupProvidersReady())
  ) {
    try {
      const parts: Part[] = [{ text: params.prompt }];
      if (params.image?.data) {
        parts.push({
          inlineData: {
            mimeType: params.image.mimeType || 'image/jpeg',
            data: stripBase64DataUrl(params.image.data),
          },
        });
      }
      const res = await generateGeminiWithKeyRotation({
        contents: [{ role: 'user', parts }],
        systemInstruction: params.systemInstruction,
        responseMimeType: 'application/json',
        thinkingLevel: params.thinkingLevel ?? ThinkingLevel.LOW,
        maxRetryCycles: 4,
        retryDelaysMs: [1500, 3500, 7000],
        signal: params.signal,
        onRetryNotice: params.onRetryNotice,
      });
      const text = extractVisibleModelText(
        res.candidates?.[0]?.content?.parts as Array<{ text?: string; thought?: boolean }> | undefined,
        res.text,
      );
      return parseJsonObjectLoose<T>(text);
    } catch (err) {
      lastError = err;
      const info = classifyUpstreamFailure(err);
      if ((info.status === 400 && !info.locationUnsupported) || params.signal?.aborted) {
        throw err;
      }
    }
  }

  for (const fallbackProvider of ['openrouter', 'groq'] as const) {
    if (getOrderedKeysForAttempt(fallbackProvider).length === 0) continue;

    const models =
      fallbackProvider === 'openrouter'
        ? OPENROUTER_CHAT_MODELS
        : params.image?.data
          ? ['meta-llama/llama-4-scout-17b-16e-instruct', 'llama-3.3-70b-versatile', 'qwen/qwen3-32b']
          : GROQ_CHAT_MODELS;

    for (let mIdx = 0; mIdx < models.length; mIdx += 1) {
      const model = models[mIdx];
      const keys = sharedKeyPool.getAvailableKeysForModel(
        fallbackProvider,
        model,
        process.env,
        Date.now(),
        true,
      );
      for (const apiKey of keys) {
        if (params.signal?.aborted) throw new Error('Vazifa bekor qilindi.');
        try {
          const canSendImage =
            Boolean(params.image?.data) &&
            (fallbackProvider === 'openrouter' || model.includes('llama-4-scout'));
          const userContent = canSendImage
            ? [
                { type: 'text', text: `${params.prompt}\n\nRespond with valid JSON only.` },
                {
                  type: 'image_url',
                  image_url: {
                    url: `data:${params.image?.mimeType || 'image/jpeg'};base64,${stripBase64DataUrl(params.image?.data || '')}`,
                  },
                },
              ]
            : `${params.prompt}\n\nRespond with valid JSON only.`;

          const res = await postOpenAiCompatible(
            fallbackProvider,
            apiKey,
            '/chat/completions',
            {
              model,
              messages: [
                { role: 'system', content: params.systemInstruction },
                { role: 'user', content: userContent },
              ],
              response_format: { type: 'json_object' },
              max_tokens: 1024,
            },
            25000,
          );
          const data = (await res.json()) as OpenAiChatResponse;
          if (!res.ok) {
            throw Object.assign(
              new Error(data?.error?.message || `${fallbackProvider} HTTP ${res.status}`),
              { status: res.status },
            );
          }
          sharedKeyPool.markModelHealthy(fallbackProvider, model, apiKey);
          return parseJsonObjectLoose<T>(data.choices?.[0]?.message?.content || '{}');
        } catch (err) {
          lastError = err;
          const info = classifyUpstreamFailure(err);
          if (info.keyInvalid || info.status === 402) {
            sharedKeyPool.markFailed(fallbackProvider, apiKey, info.cooldownMs);
          } else if (info.shouldRotateKey || info.status === 404 || info.status === 400) {
            sharedKeyPool.markModelFailed(fallbackProvider, model, apiKey, Math.max(info.cooldownMs, 20_000));
          }
        }
      }
    }
  }

  throw lastError || new Error('JSON javob olishda AI provayderlar javob bermadi.');
}

export async function runJarvisAgentRound(params: {
  prompt: string;
  systemInstruction: string;
  activeFrame?: { data: string; mimeType?: string } | null;
  screenW: number;
  screenH: number;
  maxToolSteps?: number;
  signal?: AbortSignal;
  onEvent?: (event: JarvisStreamEvent) => void;
  onToolExecuted?: ToolExecutionCallback;
  onRetryNotice?: (message: string) => void;
}): Promise<{ reply: string; executedTools: string[] }> {
  if (!hasAnyAiProviderKey()) {
    throw new Error(
      'GEMINI_API_KEY sozlanmagan. Iltimos, Settings > Secrets yoki .env orqali Gemini, Groq yoki OpenRouter API kalitini kiriting.',
    );
  }

  const maxSteps = params.maxToolSteps ?? 22;
  const toolDeclarations = buildJarvisToolDeclarations();
  const contents = buildGeminiContents([], params.prompt, params.activeFrame);
  const executedTools: string[] = [];
  let lastError: unknown;

  if (
    getOrderedKeysForAttempt('gemini').length > 0 &&
    !(isGeminiLocationTemporarilyBlocked() && hasBackupProvidersReady())
  ) {
    try {
      let response = await generateGeminiWithKeyRotation({
        contents,
        systemInstruction: params.systemInstruction,
        toolDeclarations,
        thinkingLevel: ThinkingLevel.MEDIUM,
        keepLatestScreenshots: 2,
        maxRetryCycles: 4,
        retryDelaysMs: [1500, 3500, 7000],
        signal: params.signal,
        onRetryNotice: params.onRetryNotice,
      });

      // Action guard: autonomous task rounds must actually invoke tools instead of replying with text only
      if (!response.functionCalls || response.functionCalls.length === 0) {
        const draftText = extractVisibleModelText(
          response.candidates?.[0]?.content?.parts as Array<{ text?: string; thought?: boolean }> | undefined,
          response.text,
        );
        const retryContents: Content[] = [
          ...contents,
          { role: 'model', parts: [{ text: draftText || 'Tushundim.' }] },
          {
            role: 'user',
            parts: [
              {
                text: 'DIQQAT: Bu avtonom vazifa raundi — hali birorta ham vosita (tool) chaqirmadingiz! Faqat matn yozib to‘xtamang. Hozirning o‘zida vazifani amalda bajarish uchun tegishli MCP vositasini chaqiring (masalan desktop_screenshot, window_list, browser_navigate, run_bash, run_powershell, file_write).',
              },
            ],
          },
        ];
        try {
          const retried = await generateGeminiWithKeyRotation({
            contents: retryContents,
            systemInstruction: params.systemInstruction,
            toolDeclarations,
            toolConfig: {
              functionCallingConfig: { mode: FunctionCallingConfigMode.ANY },
            },
            thinkingLevel: ThinkingLevel.MEDIUM,
            keepLatestScreenshots: 2,
            maxRetryCycles: 2,
            retryDelaysMs: [1500, 3500],
            signal: params.signal,
            onRetryNotice: params.onRetryNotice,
          });
          if (retried.functionCalls && retried.functionCalls.length > 0) {
            contents.splice(0, contents.length, ...retryContents);
            response = retried;
          }
        } catch {
          // Keep original response if forced tool mode is unsupported
        }
      }

      let lastToolSignature = '';
      let identicalCallStreak = 0;
      let consecutiveErrors = 0;

      for (let step = 0; step < maxSteps; step += 1) {
        if (params.signal?.aborted) throw new Error('Vazifa bekor qilindi.');
        const calls = response.functionCalls;
        if (!calls || calls.length === 0) break;

        const modelContent = response.candidates?.[0]?.content;
        if (modelContent) {
          contents.push(modelContent);
        }

        const responseParts: Part[] = [];
        let stepHadError = false;
        let stepRepeatedSameCall = false;

        for (const call of calls) {
          const toolName = call.name || '';
          const toolArgs = (call.args || {}) as Record<string, unknown>;
          const signature = `${toolName}:${JSON.stringify(toolArgs)}`;
          if (signature === lastToolSignature) {
            identicalCallStreak += 1;
            if (identicalCallStreak >= 2) {
              stepRepeatedSameCall = true;
            }
          } else {
            lastToolSignature = signature;
            identicalCallStreak = 0;
          }

          executedTools.push(toolName);
          params.onEvent?.({ type: 'tool_start', tool: toolName });
          try {
            const execRes = await executeDesktopTool(toolName, toolArgs, params.screenW, params.screenH);
            const ok = Boolean(execRes.responsePayload.ok);
            if (!ok) stepHadError = true;
            params.onEvent?.({ type: 'tool_done', tool: toolName, ok });
            params.onToolExecuted?.({ name: toolName, args: parsedToolArgs(toolArgs), result: execRes });
            responseParts.push({
              functionResponse: {
                ...(call.id ? { id: call.id } : {}),
                name: toolName,
                response: execRes.responsePayload,
              },
            });
            for (const img of execRes.images) {
              responseParts.push({
                inlineData: {
                  mimeType: img.mimeType,
                  data: img.data,
                },
              });
            }
          } catch (err) {
            stepHadError = true;
            const errMsg = (err as Error).message;
            params.onEvent?.({ type: 'tool_done', tool: toolName, ok: false });
            params.onToolExecuted?.({ name: toolName, args: parsedToolArgs(toolArgs), error: errMsg });
            responseParts.push({
              functionResponse: {
                ...(call.id ? { id: call.id } : {}),
                name: toolName,
                response: { ok: false, error: errMsg },
              },
            });
          }
        }

        if (stepHadError) {
          consecutiveErrors += 1;
        } else {
          consecutiveErrors = 0;
        }

        if (stepRepeatedSameCall) {
          responseParts.push({
            text:
              'DIQQAT (LOOP HIMOYASI): Siz aynan bir xil vosita va parametrlarni ketma-ket takrorladingiz, lekin holat o‘zgarmadi. ' +
              'Xuddi shu amalni yana takrorlamang! Avval desktop_screenshot() yoki window_list() bilan ekrandagi real holatni tekshiring, keyin boshqa usul (klaviatura yorlig‘i, terminal/PowerShell buyrug‘i, boshqa koordinata yoki oynani fokuslash) ni qo‘llang.',
          });
        } else if (consecutiveErrors >= 2) {
          responseParts.push({
            text:
              `DIQQAT (XATOLIKDAN TIKLANISH): Ketma-ket ${consecutiveErrors} ta vosita xato qaytardi. ` +
              'Oldingi xato xabarini diqqat bilan tahlil qiling, joriy muhit/fayl/oyna holatini tekshiring va boshqa ishlaydigan yechim yo‘liga o‘ting.',
          });
        }

        contents.push({ role: 'user', parts: responseParts });
        response = await generateGeminiWithKeyRotation({
          contents,
          systemInstruction: params.systemInstruction,
          toolDeclarations: step === maxSteps - 1 ? undefined : toolDeclarations,
          thinkingLevel: ThinkingLevel.MEDIUM,
          keepLatestScreenshots: 2,
          maxRetryCycles: 4,
          retryDelaysMs: [1500, 3500, 7000],
          signal: params.signal,
          onRetryNotice: params.onRetryNotice,
        });
      }

      const rawReply = extractJarvisReplyText(
        response.candidates?.[0]?.content?.parts as Array<{ text?: string; thought?: boolean }> | undefined,
        response.text,
        executedTools.length > 0,
      );
      return { reply: rawReply, executedTools };
    } catch (err) {
      lastError = err;
      const info = classifyUpstreamFailure(err);
      if (info.status === 400 && !info.locationUnsupported) {
        throw err;
      }
      if (params.signal?.aborted) {
        throw err;
      }
    }
  }

  const handoffNote =
    executedTools.length > 0
      ? `\n\n[Eslatma: Oldingi bosqichda quyidagi vositalar bajarilgan: ${executedTools.slice(-8).join(', ')}. Davomidan bajarib, natijani amalda sinab va desktop_screenshot() bilan tekshirib yakunlang.]`
      : '';

  for (const fallbackProvider of ['openrouter', 'groq'] as const) {
    if (getOrderedKeysForAttempt(fallbackProvider).length === 0) continue;
    try {
      params.onRetryNotice?.(
        `Gemini band — zaxira provayder (${fallbackProvider}) orqali davom ettirilmoqda...`,
      );
      return await runOpenAiProviderChat(fallbackProvider, {
        message: `${params.prompt}${handoffNote}`,
        history: [],
        activeFrame: params.activeFrame,
        systemInstruction: params.systemInstruction,
        toolDeclarations,
        screenW: params.screenW,
        screenH: params.screenH,
        executedTools: [...executedTools],
        maxToolSteps: maxSteps,
        maxTokens: 4096,
        skipActionGuard: true,
        signal: params.signal,
        onEvent: params.onEvent,
        onToolExecuted: params.onToolExecuted,
        onRetryNotice: params.onRetryNotice,
      });
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error('Barcha AI API provayderlari band yoki limiti tugagan.');
}

function parsedToolArgs(args: Record<string, unknown>): Record<string, unknown> {
  return args && typeof args === 'object' ? args : {};
}

export async function runJarvisChat(
  message: string,
  history: JarvisChatMessage[],
  onEvent?: (event: JarvisStreamEvent) => void,
  userContext?: Partial<UserPersonalizationSettings> | null,
): Promise<{ reply: string; executedTools: string[] }> {
  if (!hasAnyAiProviderKey()) {
    throw new Error(
      'GEMINI_API_KEY sozlanmagan. Iltimos, Settings > Secrets yoki .env orqali Gemini, Groq yoki OpenRouter API kalitini kiriting.',
    );
  }

  return runWithOperatorContext(userContext?.email, async () => {
    // 1. Learn behavioral & psychological signals continuously from every user message
    try {
      recordUserBehaviorSignal(userContext?.email, message);
    } catch {
      // non-fatal if storage temporarily read-only
    }

    // 2. Retrieve Cloud Storage RAG memories + adaptive psychological profile
    const psychContext = getBehavioralProfilePromptContext(userContext?.email);
    const ragContext = buildRagContextBlock(message);

    const env = getActiveScreenEnvironment();
    let activeFrame = env.activeFrame;

    if (!activeFrame && env.target !== 'real-win10' && realLinuxDesktop.getStatus().running) {
      activeFrame = await realLinuxDesktop.captureScreenshotFrame(true).catch(() => null);
    }

    const toolDeclarations = buildJarvisToolDeclarations();
    const contents = buildGeminiContents(history, message, activeFrame);

    const executedTools: string[] = [];
    const { screenW, screenH, screenInfo } = env;

    const systemInstruction = buildJarvisSystemInstruction(
      screenInfo,
      userContext,
      `${psychContext}${ragContext.promptBlock}`,
    );

    let lastError: unknown;

    if (
      getOrderedKeysForAttempt('gemini').length > 0 &&
      !(isGeminiLocationTemporarilyBlocked() && hasBackupProvidersReady())
    ) {
      try {
        const isActionReq = isLikelyActionRequest(message);
        const chatThinkingLevel = isActionReq ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW;
        const chatKeepScreenshots = isActionReq ? 2 : 1;
        const toolOutcomes: ToolOutcome[] = [];
        let response = await generateGeminiWithKeyRotation({
          contents,
          systemInstruction,
          toolDeclarations,
          thinkingLevel: chatThinkingLevel,
          keepLatestScreenshots: chatKeepScreenshots,
        });

        if (!response.functionCalls || response.functionCalls.length === 0) {
          const draftText = extractVisibleModelText(
            response.candidates?.[0]?.content?.parts as Array<{ text?: string; thought?: boolean }> | undefined,
            response.text,
          );
          if (isActionReq || looksLikeCompletedClaim(draftText)) {
            const retryContents: Content[] = [
              ...contents,
              { role: 'model', parts: [{ text: draftText || 'Tushundim.' }] },
              {
                role: 'user',
                parts: [
                  {
                    text: 'DIQQAT: Siz hali birorta ham tool/function call chaqirmadingiz! Faqat matn bilan "bajarildi" demang. Hozirning o‘zida tegishli MCP vositasini chaqiring.',
                  },
                ],
              },
            ];
            try {
              const retried = await generateGeminiWithKeyRotation({
                contents: retryContents,
                systemInstruction,
                toolDeclarations,
                thinkingLevel: ThinkingLevel.MEDIUM,
                keepLatestScreenshots: 2,
                toolConfig: {
                  functionCallingConfig: { mode: FunctionCallingConfigMode.ANY },
                },
              });
              if (retried.functionCalls && retried.functionCalls.length > 0) {
                contents.splice(0, contents.length, ...retryContents);
                response = retried;
              }
            } catch {
              // If forced tool mode isn't supported on a fallback model, guardEmptyExecutionReply protects below
            }
          }
        }

        let lastErrorSig = '';
        let repeatedErrorCount = 0;
        let lastToolSignature = '';
        let identicalCallStreak = 0;
        let consecutiveErrors = 0;

        for (let step = 0; step < MAX_TOOL_STEPS; step += 1) {
          const calls = response.functionCalls;
          if (!calls || calls.length === 0) break;

          const modelContent = response.candidates?.[0]?.content;
          if (modelContent) {
            contents.push(modelContent);
          }

          const responseParts: Part[] = [];
          let stepFailed = false;
          let stepErrorSig = '';
          let stepRepeatedSameCall = false;
          for (const call of calls) {
            const toolName = call.name || '';
            const toolArgs = (call.args || {}) as Record<string, unknown>;
            const sig = `${toolName}:${JSON.stringify(toolArgs)}`;
            if (sig === lastToolSignature) {
              identicalCallStreak += 1;
              if (identicalCallStreak >= 2) {
                stepRepeatedSameCall = true;
              }
            } else {
              lastToolSignature = sig;
              identicalCallStreak = 0;
            }
            executedTools.push(toolName);
            onEvent?.({ type: 'tool_start', tool: toolName });
            try {
              const execRes = await executeDesktopTool(toolName, toolArgs, screenW, screenH);
              const ok = Boolean(execRes.responsePayload.ok);
              if (!ok) {
                stepFailed = true;
                stepErrorSig = `${toolName}:${String(execRes.responsePayload.output || '').slice(0, 80)}`;
              }
              toolOutcomes.push({
                name: toolName,
                ok,
                ...(ok ? {} : { error: execRes.responsePayload.output }),
              });
              onEvent?.({ type: 'tool_done', tool: toolName, ok });
              responseParts.push({
                functionResponse: {
                  ...(call.id ? { id: call.id } : {}),
                  name: toolName,
                  response: execRes.responsePayload,
                },
              });
              for (const img of execRes.images) {
                responseParts.push({
                  inlineData: {
                    mimeType: img.mimeType,
                    data: img.data,
                  },
                });
              }
            } catch (err) {
              const errMsg = (err as Error).message;
              stepFailed = true;
              stepErrorSig = `${toolName}:${errMsg.slice(0, 80)}`;
              toolOutcomes.push({ name: toolName, ok: false, error: errMsg });
              onEvent?.({ type: 'tool_done', tool: toolName, ok: false });
              responseParts.push({
                functionResponse: {
                  ...(call.id ? { id: call.id } : {}),
                  name: toolName,
                  response: { ok: false, error: errMsg },
                },
              });
            }
          }

          consecutiveErrors = stepFailed ? consecutiveErrors + 1 : 0;

          if (stepFailed && stepErrorSig && stepErrorSig === lastErrorSig) {
            repeatedErrorCount += 1;
          } else {
            lastErrorSig = stepFailed ? stepErrorSig : '';
            repeatedErrorCount = stepFailed ? 1 : 0;
          }

          if (stepRepeatedSameCall) {
            responseParts.push({
              text:
                'DIQQAT (LOOP HIMOYASI): Siz aynan bir xil vosita va parametrlarni ketma-ket takrorladingiz, lekin holat o‘zgarmadi. ' +
                'Buni qayta takrorlamang — desktop_screenshot() yoki window_list() bilan holatni tekshiring va boshqa usulni (klaviatura yorlig‘i, terminal buyrug‘i, boshqa koordinata) qo‘llang.',
            });
          } else if (consecutiveErrors >= 2) {
            responseParts.push({
              text:
                `DIQQAT (XATOLIKDAN TIKLANISH): Ketma-ket ${consecutiveErrors} ta xatolik yuz berdi. ` +
                'Xato matnini tahlil qilib boshqa ishlaydigan yechim yo‘lini qo‘llang.',
            });
          }

          contents.push({ role: 'user', parts: responseParts });
          const stopTools = step === MAX_TOOL_STEPS - 1 || repeatedErrorCount >= 3;
          response = await generateGeminiWithKeyRotation({
            contents,
            systemInstruction,
            toolDeclarations: stopTools ? undefined : toolDeclarations,
            thinkingLevel: ThinkingLevel.MEDIUM,
            keepLatestScreenshots: 2,
          });
          if (repeatedErrorCount >= 3) break;
        }

        const rawReply = extractJarvisReplyText(
          response.candidates?.[0]?.content?.parts as Array<{ text?: string; thought?: boolean }> | undefined,
          response.text,
          executedTools.length > 0,
        );

        return {
          reply: guardEmptyExecutionReply(rawReply, toolOutcomes, message),
          executedTools,
        };
      } catch (err) {
        lastError = err;
        const info = classifyUpstreamFailure(err);
        if (info.status === 400 && !info.locationUnsupported) {
          throw err;
        }
      }
    }

    for (const fallbackProvider of ['groq', 'openrouter'] as const) {
      if (getOrderedKeysForAttempt(fallbackProvider).length === 0) continue;
      try {
        return await runOpenAiProviderChat(fallbackProvider, {
          message,
          history,
          activeFrame,
          systemInstruction,
          toolDeclarations,
          screenW,
          screenH,
          executedTools: [],
          onEvent,
        });
      } catch (err) {
        lastError = err;
      }
    }

    throw lastError || new Error('Barcha AI API provayderlari band yoki limiti tugagan.');
  });
}

function extractVisibleModelText(
  parts?: Array<{ text?: string; thought?: boolean }>,
  fallbackText?: string,
): string {
  if (Array.isArray(parts) && parts.length > 0) {
    const visible = parts
      .filter(
        (p) =>
          !p.thought &&
          typeof p.text === 'string' &&
          !/^thought(?:\r?\n|\s)/i.test(p.text.trim()),
      )
      .map((p) => String(p.text).trim())
      .filter(Boolean);
    if (visible.length > 0) {
      return visible.join('\n').replace(/^,\s+/, '').trim();
    }
  }
  return String(fallbackText || '')
    .replace(/^thought(?:\r?\n|\s)+[^\r\n]*(?:\r?\n)?/i, '')
    .replace(/^,\s+/, '')
    .trim();
}

export function extractJarvisReplyText(
  parts?: Array<{ text?: string; thought?: boolean }>,
  fallbackText?: string,
  hasExecutedTools = true,
): string {
  const visible = extractVisibleModelText(parts, fallbackText);
  if (visible) return visible;
  return hasExecutedTools ? 'Buyruq bajarildi.' : '';
}

export function normalizeAudioMimeType(mimeType?: string): string {
  const base = String(mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();
  if (!base || !base.startsWith('audio/')) return 'audio/webm';
  return base;
}

async function convertAudioToCleanWav(
  base64Audio: string,
  cleanMime: string,
): Promise<{ base64: string; mimeType: string }> {
  const rawBase64 = stripBase64DataUrl(base64Audio);
  if (cleanMime === 'audio/wav') {
    return { base64: rawBase64, mimeType: 'audio/wav' };
  }
  const ext = cleanMime.includes('mp4') ? 'mp4' : cleanMime.includes('ogg') ? 'ogg' : 'webm';
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const inPath = path.join(os.tmpdir(), `jarvis-stt-${id}.${ext}`);
  const outPath = path.join(os.tmpdir(), `jarvis-stt-${id}.wav`);
  try {
    await fs.writeFile(inPath, Buffer.from(rawBase64, 'base64'));
    await execFileAsync(
      'ffmpeg',
      ['-y', '-i', inPath, '-af', 'highpass=f=80', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', outPath],
      { timeout: 8000 },
    );
    const wavBuf = await fs.readFile(outPath);
    if (wavBuf.length > 44) {
      return { base64: wavBuf.toString('base64'), mimeType: 'audio/wav' };
    }
  } catch {
    // Fallback to original browser audio if ffmpeg fails
  } finally {
    await fs.unlink(inPath).catch(() => {});
    await fs.unlink(outPath).catch(() => {});
  }
  return { base64: rawBase64, mimeType: cleanMime };
}

const UZBEK_STT_SYSTEM_INSTRUCTION =
  'You are an Uzbek-only speech-to-text transcriber for the J.A.R.V.I.S. desktop assistant created by shoh_tech. ' +
  'CRITICAL RULE: The user is speaking Uzbek (O‘zbek tili) using the Uzbek Latin alphabet (a-z, o‘, g‘, sh, ch, ng), occasionally mentioning tech words like Jarvis, shoh_tech, Terminal, Calculator, Chromium, Mousepad, Linux, Windows. ' +
  'NEVER output Chinese/Japanese/Korean characters, Arabic/Urdu script, Hindi/Devanagari script, Turkish letters (ı/ğ/ş/ç/ö/ü), Albanian (ë), or unrelated English translations. ' +
  'Return ONLY the exact spoken Uzbek Latin text with no quotes or explanation. ' +
  'If the audio contains only silence, breathing, clicks, or unintelligible background noise, return an empty string.';

async function transcribeWithGroqKey(
  apiKey: string,
  audioBase64: string,
  mimeType: string,
): Promise<string> {
  const buf = Buffer.from(audioBase64, 'base64');
  const ext = mimeType === 'audio/wav' ? 'wav' : mimeType.includes('mp4') ? 'm4a' : 'webm';
  const form = new FormData();
  form.append('file', new Blob([buf], { type: mimeType }), `speech.${ext}`);
  form.append('model', GROQ_STT_MODEL);
  form.append('language', 'uz');
  form.append('temperature', '0');
  form.append(
    'prompt',
    'O‘zbek tilida lotin alifbosida yozing: Salom, Jarvis, shoh_tech, terminalni och, kalkulyatorni ishga tushir, brauzerni och, barcha ilovalarni yop.',
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: controller.signal,
    });
    const data = (await res.json()) as { text?: string; error?: { message?: string } };
    if (!res.ok) {
      throw Object.assign(new Error(data?.error?.message || `Groq STT HTTP ${res.status}`), {
        status: res.status,
      });
    }
    return cleanUzbekTranscript(data.text || '');
  } finally {
    clearTimeout(timer);
  }
}

async function transcribeWithOpenRouterKey(
  apiKey: string,
  wavBase64: string,
  mimeType: string,
): Promise<string> {
  const format = mimeType === 'audio/wav' ? 'wav' : 'mp3';
  const res = await postOpenAiCompatible('openrouter', apiKey, '/chat/completions', {
    model: OPENROUTER_STT_MODEL,
    messages: [
      { role: 'system', content: UZBEK_STT_SYSTEM_INSTRUCTION },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Transcribe this Uzbek speech accurately in Uzbek Latin script.' },
          { type: 'input_audio', input_audio: { data: wavBase64, format } },
        ],
      },
    ],
    max_tokens: 256,
  });
  const data = (await res.json()) as OpenAiChatResponse;
  if (!res.ok) {
    throw Object.assign(new Error(data?.error?.message || `OpenRouter STT HTTP ${res.status}`), {
      status: res.status,
    });
  }
  return cleanUzbekTranscript(data.choices?.[0]?.message?.content || '');
}

export async function transcribeJarvisAudio(base64Audio: string, mimeType: string): Promise<string> {
  if (!hasAnyAiProviderKey()) {
    throw new Error(
      'GEMINI_API_KEY sozlanmagan. Iltimos, Settings > Secrets yoki .env orqali API kalit kiriting.',
    );
  }

  const cleanMime = normalizeAudioMimeType(mimeType);
  const prepared = await convertAudioToCleanWav(base64Audio, cleanMime);
  let lastError: unknown;

  // 1. Primary: Gemini API across configured models and GEMINI_API_KEY* keys
  const sttModels = [GEMINI_CHAT_MODEL, GEMINI_FALLBACK_MODEL];
  const allowCooledFallback = !hasBackupProvidersReady();
  if (!(isGeminiLocationTemporarilyBlocked() && hasBackupProvidersReady())) {
    geminiSttLoop: for (const model of sttModels) {
      const geminiKeys = sharedKeyPool.getAvailableKeysForModel(
        'gemini',
        model,
        process.env,
        Date.now(),
        allowCooledFallback,
      );
      for (const apiKey of geminiKeys) {
        const ai = createGeminiClient(apiKey);
        try {
          const response = await ai.models.generateContent({
            model,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: prepared.mimeType,
                    data: prepared.base64,
                  },
                },
                {
                  text: 'Transcribe the Uzbek speech in this audio in Uzbek Latin script only. Return empty string if silence or noise.',
                },
              ],
            },
            config: {
              systemInstruction: UZBEK_STT_SYSTEM_INSTRUCTION,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            },
          });
          sharedKeyPool.markModelHealthy('gemini', model, apiKey);
          const visibleText = extractVisibleModelText(
            response.candidates?.[0]?.content?.parts as Array<{ text?: string; thought?: boolean }> | undefined,
            response.text,
          );
          return cleanUzbekTranscript(visibleText);
        } catch (err) {
          lastError = err;
          const info = classifyUpstreamFailure(err);
          if (info.locationUnsupported) {
            geminiLocationBlockedUntil = Date.now() + info.cooldownMs;
            break geminiSttLoop;
          }
          if (info.status === 400) {
            throw err;
          }
          if (info.keyInvalid) {
            sharedKeyPool.markFailed('gemini', apiKey, info.cooldownMs);
          } else if (info.shouldRotateKey) {
            sharedKeyPool.markModelFailed('gemini', model, apiKey, info.cooldownMs);
          }
        }
      }
    }
  }

  // 2. Failover: Groq Whisper across all configured GROQ_API_KEY* keys
  const groqKeys = getOrderedKeysForAttempt('groq');
  for (const apiKey of groqKeys) {
    try {
      const text = await transcribeWithGroqKey(apiKey, prepared.base64, prepared.mimeType);
      sharedKeyPool.markHealthy('groq', apiKey);
      return text;
    } catch (err) {
      lastError = err;
      const info = classifyUpstreamFailure(err);
      if (info.shouldRotateKey) {
        sharedKeyPool.markFailed('groq', apiKey, info.cooldownMs);
      }
    }
  }

  // 3. Failover: OpenRouter multimodal audio across all configured OPENROUTER_API_KEY* keys
  const openRouterKeys = getOrderedKeysForAttempt('openrouter');
  for (const apiKey of openRouterKeys) {
    try {
      const text = await transcribeWithOpenRouterKey(apiKey, prepared.base64, prepared.mimeType);
      sharedKeyPool.markHealthy('openrouter', apiKey);
      return text;
    } catch (err) {
      lastError = err;
      const info = classifyUpstreamFailure(err);
      if (info.shouldRotateKey) {
        sharedKeyPool.markFailed('openrouter', apiKey, info.cooldownMs);
      }
    }
  }

  if (lastError) {
    throw lastError;
  }
  return '';
}

let ttsPrimaryCooldownUntil = 0;

export async function synthesizeJarvisSpeech(
  text: string,
): Promise<{ audioBase64: string; mimeType: string }> {
  const speechText = prepareTextForUzbekTts(text);
  if (!speechText) {
    throw Object.assign(new Error('Ovozga aylantirish uchun matn topilmadi.'), { status: 400 });
  }
  if (!hasAnyAiProviderKey()) {
    throw new Error(
      'GEMINI_API_KEY sozlanmagan. Iltimos, Settings > Secrets yoki .env orqali API kalit kiriting.',
    );
  }

  let lastError: unknown;

  // 1. Primary: Gemini TTS across configured models and GEMINI_API_KEY* keys
  const ttsModels =
    Date.now() < ttsPrimaryCooldownUntil
      ? [GEMINI_TTS_FALLBACK_MODEL, GEMINI_TTS_PRIMARY_MODEL]
      : [GEMINI_TTS_PRIMARY_MODEL, GEMINI_TTS_FALLBACK_MODEL];
  const allowCooledFallback = !hasBackupProvidersReady();

  if (!(isGeminiLocationTemporarilyBlocked() && hasBackupProvidersReady())) {
    geminiTtsLoop: for (const model of ttsModels) {
      const geminiKeys = sharedKeyPool.getAvailableKeysForModel(
        'gemini',
        model,
        process.env,
        Date.now(),
        allowCooledFallback,
      );
      for (const apiKey of geminiKeys) {
        const ai = createGeminiClient(apiKey);
        try {
          const response = await ai.models.generateContent({
            model,
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: speechText,
                    speechMetadata: {
                      style:
                        'Calm, composed, loyal, authoritative male J.A.R.V.I.S. assistant speaking pure natural Uzbek (O‘zbek tili) with native Uzbek pronunciation',
                    },
                  },
                ],
              },
            ],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: 'Charon' },
                },
              },
            },
          });

          const parts = response.candidates?.[0]?.content?.parts || [];
          const audioPart = parts.find((part) => Boolean(part.inlineData?.data));
          const audioBase64 = audioPart?.inlineData?.data;
          if (!audioBase64) {
            throw new Error('J.A.R.V.I.S. ovoz sintezidan audio ma‘lumot qaytmadi.');
          }

          sharedKeyPool.markModelHealthy('gemini', model, apiKey);
          return {
            audioBase64,
            mimeType: audioPart?.inlineData?.mimeType || 'audio/wav',
          };
        } catch (err) {
          lastError = err;
          const info = classifyUpstreamFailure(err);
          if (info.locationUnsupported) {
            geminiLocationBlockedUntil = Date.now() + info.cooldownMs;
            break geminiTtsLoop;
          }
          if (info.keyInvalid) {
            sharedKeyPool.markFailed('gemini', apiKey, info.cooldownMs);
          } else if (info.status === 404 || info.status === 400) {
            sharedKeyPool.markModelFailed('gemini', model, apiKey, 5 * 60_000);
            if (model === GEMINI_TTS_PRIMARY_MODEL) {
              ttsPrimaryCooldownUntil = Date.now() + 5 * 60_000;
            }
            break;
          } else if (info.shouldRotateKey) {
            sharedKeyPool.markModelFailed('gemini', model, apiKey, info.cooldownMs);
            if (model === GEMINI_TTS_PRIMARY_MODEL && (info.status === 503 || info.status === 429)) {
              ttsPrimaryCooldownUntil = Date.now() + 30_000;
            }
          }
        }
      }
    }
  }

  // 2. Failover: Groq TTS across GROQ_API_KEY* keys
  const groqKeys = getOrderedKeysForAttempt('groq');
  for (const apiKey of groqKeys) {
    try {
      const res = await postOpenAiCompatible('groq', apiKey, '/audio/speech', {
        model: GROQ_TTS_MODEL,
        input: speechText,
        voice: 'troy',
        response_format: 'wav',
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw Object.assign(new Error(errBody || `Groq TTS HTTP ${res.status}`), {
          status: res.status,
        });
      }
      const arr = await res.arrayBuffer();
      if (arr.byteLength > 44) {
        sharedKeyPool.markHealthy('groq', apiKey);
        return {
          audioBase64: Buffer.from(arr).toString('base64'),
          mimeType: 'audio/wav',
        };
      }
    } catch (err) {
      lastError = err;
      const info = classifyUpstreamFailure(err);
      if (info.shouldRotateKey) {
        sharedKeyPool.markFailed('groq', apiKey, info.cooldownMs);
      }
    }
  }

  // 3. Failover: OpenRouter Audio TTS across OPENROUTER_API_KEY* keys
  const openRouterKeys = getOrderedKeysForAttempt('openrouter');
  for (const apiKey of openRouterKeys) {
    try {
      const res = await postOpenAiCompatible('openrouter', apiKey, '/chat/completions', {
        model: OPENROUTER_TTS_MODEL,
        modalities: ['text', 'audio'],
        audio: { voice: 'onyx', format: 'wav' },
        messages: [
          {
            role: 'system',
            content:
              'Read the user text aloud verbatim in natural Uzbek (O‘zbek tili) with a calm J.A.R.V.I.S. male voice. Do not add extra words.',
          },
          { role: 'user', content: speechText },
        ],
      });
      const data = (await res.json()) as OpenAiChatResponse;
      if (!res.ok) {
        throw Object.assign(new Error(data?.error?.message || `OpenRouter TTS HTTP ${res.status}`), {
          status: res.status,
        });
      }
      const audioData = data.choices?.[0]?.message?.audio?.data;
      if (audioData) {
        sharedKeyPool.markHealthy('openrouter', apiKey);
        return {
          audioBase64: audioData,
          mimeType: 'audio/wav',
        };
      }
    } catch (err) {
      lastError = err;
      const info = classifyUpstreamFailure(err);
      if (info.shouldRotateKey) {
        sharedKeyPool.markFailed('openrouter', apiKey, info.cooldownMs);
      }
    }
  }

  throw lastError || new Error('Ovoz sintezi uchun barcha AI API kalitlari band yoki limiti tugagan.');
}
