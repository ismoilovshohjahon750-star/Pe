import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

const ENV_PATH = path.resolve(process.cwd(), '.env');

export function getSettingsKeys(): {
  geminiKeys: string[];
  groqKeys: string[];
  openRouterKeys: string[];
} {
  try {
    if (fs.existsSync(ENV_PATH)) {
      dotenv.config({ path: ENV_PATH, override: true });
    }
  } catch {
    // ignore
  }

  const geminiKeys: string[] = [];
  const groqKeys: string[] = [];
  const openRouterKeys: string[] = [];

  for (let i = 1; i <= 20; i += 1) {
    const g = process.env[`GEMINI_API_KEY_${i}`];
    if (g && g.trim() && !g.includes('MY_') && !g.includes('YOUR_')) geminiKeys.push(g.trim());

    const gr = process.env[`GROQ_API_KEY_${i}`];
    if (gr && gr.trim() && !gr.includes('MY_') && !gr.includes('YOUR_')) groqKeys.push(gr.trim());

    const o = process.env[`OPENROUTER_API_KEY_${i}`];
    if (o && o.trim() && !o.includes('MY_') && !o.includes('YOUR_')) openRouterKeys.push(o.trim());
  }

  const singleGemini = process.env.GEMINI_API_KEY;
  if (singleGemini && singleGemini.trim() && !singleGemini.includes('MY_') && !singleGemini.includes('YOUR_')) {
    if (!geminiKeys.includes(singleGemini.trim())) geminiKeys.push(singleGemini.trim());
  }
  const pluralGemini = process.env.GEMINI_API_KEYS;
  if (pluralGemini) {
    for (const p of pluralGemini.split(/[\s,;]+/)) {
      const c = p.trim().replace(/^["']+|["']+$/g, '');
      if (c && c.length >= 8 && !c.includes('MY_') && !c.includes('YOUR_') && !geminiKeys.includes(c)) {
        geminiKeys.push(c);
      }
    }
  }

  const singleGroq = process.env.GROQ_API_KEY;
  if (singleGroq && singleGroq.trim() && !singleGroq.includes('MY_') && !singleGroq.includes('YOUR_')) {
    if (!groqKeys.includes(singleGroq.trim())) groqKeys.push(singleGroq.trim());
  }
  const pluralGroq = process.env.GROQ_API_KEYS;
  if (pluralGroq) {
    for (const p of pluralGroq.split(/[\s,;]+/)) {
      const c = p.trim().replace(/^["']+|["']+$/g, '');
      if (c && c.length >= 8 && !c.includes('MY_') && !c.includes('YOUR_') && !groqKeys.includes(c)) {
        groqKeys.push(c);
      }
    }
  }

  const singleOpenRouter = process.env.OPENROUTER_API_KEY;
  if (singleOpenRouter && singleOpenRouter.trim() && !singleOpenRouter.includes('MY_') && !singleOpenRouter.includes('YOUR_')) {
    if (!openRouterKeys.includes(singleOpenRouter.trim())) openRouterKeys.push(singleOpenRouter.trim());
  }
  const pluralOpenRouter = process.env.OPENROUTER_API_KEYS;
  if (pluralOpenRouter) {
    for (const p of pluralOpenRouter.split(/[\s,;]+/)) {
      const c = p.trim().replace(/^["']+|["']+$/g, '');
      if (c && c.length >= 8 && !c.includes('MY_') && !c.includes('YOUR_') && !openRouterKeys.includes(c)) {
        openRouterKeys.push(c);
      }
    }
  }

  return { geminiKeys, groqKeys, openRouterKeys };
}

const MANAGED_KEY_RE = /^(GEMINI|GROQ|OPENROUTER)_API_KEY(S|_\d+)?$/;

function sanitizeEnvValue(val: string): string {
  return val.replace(/[\r\n"\\]+/g, '').trim();
}

export function mergeEnvWithProviderKeys(
  existingEnvText: string,
  data: {
    geminiKeys?: string[];
    groqKeys?: string[];
    openRouterKeys?: string[];
  },
): { content: string; gemini: string[]; groq: string[]; openRouter: string[] } {
  const cleanList = (list?: string[]) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of list || []) {
      const k = sanitizeEnvValue(String(raw || ''));
      if (k.length >= 8 && !k.includes('MY_') && !k.includes('YOUR_') && !seen.has(k)) {
        seen.add(k);
        out.push(k);
      }
    }
    return out;
  };

  const gemini = cleanList(data.geminiKeys);
  const groq = cleanList(data.groqKeys);
  const openRouter = cleanList(data.openRouterKeys);

  const preservedLines: string[] = [];
  for (const line of existingEnvText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    if (!trimmed.startsWith('#') && eqIdx > 0) {
      const key = trimmed.slice(0, eqIdx).trim();
      if (MANAGED_KEY_RE.test(key)) {
        continue;
      }
    }
    preservedLines.push(line);
  }

  const nextLines: string[] = [...preservedLines];

  const appendProvider = (prefix: string, keys: string[]) => {
    if (keys.length === 0) return;
    nextLines.push(`${prefix}_API_KEY="${keys[0]}"`);
    nextLines.push(`${prefix}_API_KEYS="${keys.join(',')}"`);
    keys.forEach((k, idx) => {
      nextLines.push(`${prefix}_API_KEY_${idx + 1}="${k}"`);
    });
  };

  appendProvider('GEMINI', gemini);
  appendProvider('GROQ', groq);
  appendProvider('OPENROUTER', openRouter);

  return {
    content: nextLines.join('\n') + (nextLines.length > 0 ? '\n' : ''),
    gemini,
    groq,
    openRouter,
  };
}

function clearManagedProcessEnv(): void {
  for (const envKey of Object.keys(process.env)) {
    if (MANAGED_KEY_RE.test(envKey)) {
      delete process.env[envKey];
    }
  }
}

export function saveSettingsKeys(data: {
  geminiKeys?: string[];
  groqKeys?: string[];
  openRouterKeys?: string[];
}): void {
  let existingText = '';
  try {
    if (fs.existsSync(ENV_PATH)) {
      existingText = fs.readFileSync(ENV_PATH, 'utf-8');
    }
  } catch {
    existingText = '';
  }

  const merged = mergeEnvWithProviderKeys(existingText, data);

  clearManagedProcessEnv();
  const applyEnv = (prefix: string, keys: string[]) => {
    if (keys.length === 0) return;
    process.env[`${prefix}_API_KEY`] = keys[0];
    process.env[`${prefix}_API_KEYS`] = keys.join(',');
    keys.forEach((k, idx) => {
      process.env[`${prefix}_API_KEY_${idx + 1}`] = k;
    });
  };
  applyEnv('GEMINI', merged.gemini);
  applyEnv('GROQ', merged.groq);
  applyEnv('OPENROUTER', merged.openRouter);

  const tmpPath = `${ENV_PATH}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, merged.content, 'utf-8');
  fs.renameSync(tmpPath, ENV_PATH);
  dotenv.config({ path: ENV_PATH, override: true });
}
