import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  classifyUpstreamFailure,
  collectProviderKeys,
  sharedKeyPool,
} from './aiProviders.ts';

export interface KnowledgeSource {
  title: string;
  url: string;
}

export interface KnowledgeEntry {
  id: string;
  slug: string;
  topic: string;
  filename: string;
  summary: string;
  tags: string[];
  sources: KnowledgeSource[];
  dialecticNotes: string;
  contentMarkdown: string;
  trainedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PsychologicalProfile {
  ownerEmail: string;
  interactionCount: number;
  communicationStyle: 'concise' | 'balanced' | 'detailed';
  technicalDepth: 'beginner' | 'intermediate' | 'advanced';
  humorReceptivity: 'low' | 'moderate' | 'high';
  detectedMood: 'calm' | 'focused' | 'curious' | 'hesitant' | 'frustrated' | 'tired' | 'excited';
  fatigueLevel: 'low' | 'moderate' | 'high';
  workRhythm: string;
  interests: string[];
  hesitationSignals: number;
  hiddenIntentHypotheses: string[];
  proactivePredictions: string[];
  adaptationNotes: string[];
  updatedAt: string;
}

export interface PsychProfileUpdateInput {
  communicationStyle?: 'concise' | 'balanced' | 'detailed';
  technicalDepth?: 'beginner' | 'intermediate' | 'advanced';
  humorReceptivity?: 'low' | 'moderate' | 'high';
  detectedMood?: PsychologicalProfile['detectedMood'];
  fatigueLevel?: 'low' | 'moderate' | 'high';
  interests?: string[];
  hiddenIntentNote?: string;
  proactiveNextStep?: string;
  adaptationNote?: string;
}

export interface WebSearchResult {
  query: string;
  summary: string;
  sources: KnowledgeSource[];
  provider: 'gemini_search' | 'duckduckgo_fallback' | 'synthetic';
}

export interface SelfTrainStageEvent {
  stage: 1 | 2 | 3 | 4;
  title: string;
  detail: string;
}

export interface SelfTrainDeps {
  webSearch?: (query: string, focus?: string) => Promise<WebSearchResult>;
  generateText?: (systemInstruction: string, prompt: string, preferCriticModel?: boolean) => Promise<string>;
}

const DEFAULT_MEMORY_ROOT = path.resolve(process.cwd(), 'win10-drive', 'cloud-memory');
const DEFAULT_OPERATOR_EMAIL = 'operator@local';

const operatorContextStorage = new AsyncLocalStorage<{ email: string }>();

export function runWithOperatorContext<T>(email: string | null | undefined, fn: () => T): T {
  const normalized = normalizeEmailKey(email);
  return operatorContextStorage.run({ email: normalized }, fn);
}

export function getActiveOperatorEmail(): string {
  return operatorContextStorage.getStore()?.email || DEFAULT_OPERATOR_EMAIL;
}

export function normalizeEmailKey(email?: string | null): string {
  const clean = String(email || '').trim().toLowerCase();
  return clean || DEFAULT_OPERATOR_EMAIL;
}

function safeProfileFilename(email: string): string {
  const clean = normalizeEmailKey(email).replace(/[^a-z0-9._-]+/g, '_');
  return `${clean.slice(0, 96) || 'operator'}.json`;
}

export function slugifyTopic(topic: string): string {
  const normalized = String(topic || '')
    .toLowerCase()
    .replace(/[‘’`']/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return normalized || 'bilim_mavzusi';
}

export function formatTimestampForFilename(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` +
    `_${pad(date.getUTCHours())}-${pad(date.getUTCMinutes())}-${pad(date.getUTCSeconds())}`
  );
}

export function sanitizeHttpUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function getStorageDirs(memoryRoot = DEFAULT_MEMORY_ROOT) {
  const root = path.resolve(memoryRoot);
  const knowledgeDir = path.join(root, 'knowledge');
  const profilesDir = path.join(root, 'profiles');
  const indexPath = path.join(knowledgeDir, 'index.json');
  fs.mkdirSync(knowledgeDir, { recursive: true });
  fs.mkdirSync(profilesDir, { recursive: true });
  return { root, knowledgeDir, profilesDir, indexPath };
}

function resolveConfinedKnowledgeFile(knowledgeDir: string, filename: string): string {
  const baseName = path.basename(String(filename || '').trim());
  const resolved = path.resolve(knowledgeDir, baseName);
  if (!resolved.startsWith(knowledgeDir + path.sep)) {
    throw new Error('Noto‘g‘ri fayl yo‘li.');
  }
  return resolved;
}

function resolveConfinedProfileFile(profilesDir: string, email: string): string {
  const resolved = path.resolve(profilesDir, safeProfileFilename(email));
  if (!resolved.startsWith(profilesDir + path.sep)) {
    throw new Error('Noto‘g‘ri profil yo‘li.');
  }
  return resolved;
}

function readKnowledgeIndex(memoryRoot = DEFAULT_MEMORY_ROOT): KnowledgeEntry[] {
  const { indexPath } = getStorageDirs(memoryRoot);
  if (!fs.existsSync(indexPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as { entries?: KnowledgeEntry[] };
    return Array.isArray(parsed.entries) ? parsed.entries : [];
  } catch {
    return [];
  }
}

function writeKnowledgeIndex(entries: KnowledgeEntry[], memoryRoot = DEFAULT_MEMORY_ROOT): void {
  const { indexPath } = getStorageDirs(memoryRoot);
  const tmpPath = `${indexPath}.tmp.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmpPath, JSON.stringify({ entries }, null, 2), 'utf8');
  fs.renameSync(tmpPath, indexPath);
}

export function saveCloudKnowledge(
  input: {
    topic: string;
    summary: string;
    contentMarkdown: string;
    tags?: string[];
    sources?: KnowledgeSource[];
    dialecticNotes?: string;
    trainedBy?: string;
    now?: Date;
  },
  memoryRoot = DEFAULT_MEMORY_ROOT,
): KnowledgeEntry {
  const { knowledgeDir } = getStorageDirs(memoryRoot);
  const now = input.now ?? new Date();
  const iso = now.toISOString();
  const slug = slugifyTopic(input.topic);
  const stamp = formatTimestampForFilename(now);
  const id = `${slug}_${stamp}_${crypto.randomBytes(2).toString('hex')}`;
  const defaultFilename = `${slug}_${stamp}.md`;
  const defaultPath = resolveConfinedKnowledgeFile(knowledgeDir, defaultFilename);
  const filename = fs.existsSync(defaultPath) ? `${id}.md` : defaultFilename;
  const filePath = resolveConfinedKnowledgeFile(knowledgeDir, filename);

  const cleanTags = Array.from(
    new Set(
      (input.tags || [])
        .map((t) => String(t).trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 12),
    ),
  );
  if (cleanTags.length === 0) {
    cleanTags.push(...slug.split('_').filter((w) => w.length > 2).slice(0, 5));
  }

  const cleanSources: KnowledgeSource[] = [];
  const seenUrls = new Set<string>();
  for (const s of input.sources || []) {
    const validUrl = sanitizeHttpUrl(s?.url || '');
    if (!validUrl || seenUrls.has(validUrl)) continue;
    seenUrls.add(validUrl);
    cleanSources.push({
      title: String(s?.title || validUrl).trim().slice(0, 140),
      url: validUrl,
    });
  }

  const headerLines = [
    `# ${input.topic.trim()}`,
    '',
    `- **ID**: ${id}`,
    `- **Sana**: ${iso}`,
    `- **Teglar**: ${cleanTags.join(', ') || 'umumiy'}`,
    `- **Manba muallif**: ${normalizeEmailKey(input.trainedBy)}`,
    '',
    '## Qisqacha sintez',
    input.summary.trim(),
    '',
  ];
  if (input.dialecticNotes?.trim()) {
    headerLines.push('## AI-to-AI Sokratik dialektika xulosalari', input.dialecticNotes.trim(), '');
  }
  headerLines.push('## Chuqur bilimlar va amaliy qo‘llanma', input.contentMarkdown.trim(), '');
  if (cleanSources.length > 0) {
    headerLines.push(
      '## Tasdiqlangan manbalar',
      ...cleanSources.map((s) => `- [${s.title}](${s.url})`),
      '',
    );
  }

  const fullMarkdown = headerLines.join('\n');
  fs.writeFileSync(filePath, fullMarkdown, 'utf8');

  const entry: KnowledgeEntry = {
    id,
    slug,
    topic: input.topic.trim(),
    filename,
    summary: input.summary.trim(),
    tags: cleanTags,
    sources: cleanSources,
    dialecticNotes: (input.dialecticNotes || '').trim(),
    contentMarkdown: input.contentMarkdown.trim(),
    trainedBy: normalizeEmailKey(input.trainedBy),
    createdAt: iso,
    updatedAt: iso,
  };

  const existing = readKnowledgeIndex(memoryRoot).filter((item) => item.id !== id);
  existing.unshift(entry);
  writeKnowledgeIndex(existing.slice(0, 300), memoryRoot);
  return entry;
}

export function listCloudKnowledge(limit = 50, memoryRoot = DEFAULT_MEMORY_ROOT): KnowledgeEntry[] {
  return readKnowledgeIndex(memoryRoot).slice(0, Math.max(1, limit));
}

export function deleteCloudKnowledge(id: string, memoryRoot = DEFAULT_MEMORY_ROOT): boolean {
  const { knowledgeDir } = getStorageDirs(memoryRoot);
  const existing = readKnowledgeIndex(memoryRoot);
  const target = existing.find((e) => e.id === id);
  if (!target) return false;

  try {
    const filePath = resolveConfinedKnowledgeFile(knowledgeDir, target.filename);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore file unlink issues if already removed
  }

  const next = existing.filter((e) => e.id !== id);
  writeKnowledgeIndex(next, memoryRoot);
  return true;
}

const STOP_WORDS = new Set([
  'va', 'ham', 'bilan', 'uchun', 'bu', 'u', 'shu', 'o‘sha', 'oshanda', 'haqida', 'qanday',
  'nima', 'kim', 'qayerda', 'nega', 'bo‘yicha', 'boyicha', 'qil', 'ber', 'edi', 'bor', 'yo‘q',
  'the', 'and', 'for', 'with', 'how', 'what', 'why', 'about', 'into', 'from', 'that', 'this',
]);

function tokenizeQuery(text: string): string[] {
  return Array.from(
    new Set(
      String(text || '')
        .toLowerCase()
        .replace(/[‘’`']/g, '')
        .split(/[^a-z0-9а-яёўқғҳ]+/i)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2 && !STOP_WORDS.has(t)),
    ),
  );
}

export function searchCloudKnowledge(
  query: string,
  tags?: string[],
  limit = 4,
  memoryRoot = DEFAULT_MEMORY_ROOT,
): { entries: Array<KnowledgeEntry & { score: number }>; totalCount: number } {
  const all = readKnowledgeIndex(memoryRoot);
  if (all.length === 0) {
    return { entries: [], totalCount: 0 };
  }

  const queryTokens = tokenizeQuery(query);
  const filterTags = (tags || []).map((t) => t.trim().toLowerCase()).filter(Boolean);

  if (queryTokens.length === 0 && filterTags.length === 0) {
    return {
      entries: all.slice(0, limit).map((e) => ({ ...e, score: 1 })),
      totalCount: all.length,
    };
  }

  const scored: Array<KnowledgeEntry & { score: number }> = [];
  for (const entry of all) {
    const topicLower = entry.topic.toLowerCase();
    const summaryLower = entry.summary.toLowerCase();
    const bodyLower = entry.contentMarkdown.toLowerCase();
    const entryTags = entry.tags.map((t) => t.toLowerCase());

    let score = 0;
    for (const ft of filterTags) {
      if (entryTags.some((t) => t.includes(ft) || ft.includes(t))) {
        score += 5;
      }
    }
    for (const token of queryTokens) {
      const stem = token.length > 5 ? token.slice(0, 5) : token;
      if (topicLower.includes(token)) score += 6;
      else if (stem.length >= 4 && topicLower.includes(stem)) score += 3;

      if (entryTags.some((t) => t === token)) score += 5;
      else if (entryTags.some((t) => t.includes(token) || (stem.length >= 4 && t.includes(stem)))) score += 3;

      if (summaryLower.includes(token)) score += 3;
      else if (stem.length >= 4 && summaryLower.includes(stem)) score += 1.5;

      if (bodyLower.includes(token)) score += 1.5;
    }

    if (score >= 2.5) {
      const ageDays = Math.max(
        0,
        (Date.now() - new Date(entry.updatedAt || entry.createdAt).getTime()) / (1000 * 60 * 60 * 24),
      );
      const recencyBoost = ageDays < 7 ? 0.8 : ageDays < 30 ? 0.3 : 0;
      scored.push({ ...entry, score: Number((score + recencyBoost).toFixed(2)) });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return {
    entries: scored.slice(0, Math.max(1, limit)),
    totalCount: all.length,
  };
}

export function buildRagContextBlock(
  query: string,
  memoryRoot = DEFAULT_MEMORY_ROOT,
): { promptBlock: string; matchedEntries: KnowledgeEntry[]; totalEntries: number } {
  const cleanQuery = String(query || '').trim();
  const { entries, totalCount } = searchCloudKnowledge(cleanQuery, undefined, 3, memoryRoot);

  if (totalCount === 0) {
    return {
      matchedEntries: [],
      totalEntries: 0,
      promptBlock:
        '\n[CLOUD STORAGE RAG XOTIRASI: Hozircha Cloud Storage bilimlar bazasi bo‘sh (0 ta yozuv). ' +
        'Agar foydalanuvchi chuqur tahlil, arxitektura, yangi texnologiya yoki o‘rganishni talab qiladigan savol bersa, Cloud Storage-da saqlangan ma‘lumot hali yo‘qligini ochiq ayt va darhol "O‘zingni o‘qit" (`self_train`) protokolini ishga tushirishni taklif qil.]',
    };
  }

  if (entries.length === 0) {
    return {
      matchedEntries: [],
      totalEntries: totalCount,
      promptBlock:
        `\n[CLOUD STORAGE RAG XOTIRASI (${totalCount} ta saqlangan bilim mavjud, lekin ushbu so‘rovga bevosita mos yozuv topilmadi): ` +
        'Agar savol maxsus bilim yoki tadqiqot talab qilsa, Cloud Storage bazasida bu mavzu bo‘yicha yetarli ma‘lumot yo‘qligini ochiq ayt va hoziroq `self_train` orqali o‘rganib bazaga saqlashni taklif qil.]',
    };
  }

  const formatted = entries
    .map((e, idx) => {
      const excerpt = e.contentMarkdown.slice(0, 750).replace(/\n+/g, ' ');
      const srcs = e.sources.slice(0, 3).map((s) => `${s.title} (${s.url})`).join('; ');
      return (
        `${idx + 1}. Mavzu: "${e.topic}" [${e.filename}, sana: ${e.createdAt.slice(0, 10)}, teglar: ${e.tags.join(', ')}]\n` +
        `   Sintez: ${e.summary}\n` +
        (e.dialecticNotes ? `   Dialektika: ${e.dialecticNotes.slice(0, 320)}\n` : '') +
        `   Asosiy bilim: ${excerpt}` +
        (srcs ? `\n   Manbalar: ${srcs}` : '')
      );
    })
    .join('\n');

  return {
    matchedEntries: entries,
    totalEntries: totalCount,
    promptBlock:
      `\n[CLOUD STORAGE RAG XOTIRASI (AVVAL SHU BILIMLARGA TAYAN, ULARNI O‘ZARO BOG‘LA):\n${formatted}\n` +
      'Qoida: Javobingda avvalo Cloud Storage-dagi ushbu sinovdan o‘tgan bilimlar va dialektik xulosalarga tayan. Agar bazadagi ma‘lumot savolning bir qismini qamrab olmasa, buni ochiq aytib, `self_train` bilan to‘ldirishni taklif qil.]',
  };
}

export function createDefaultPsychProfile(email: string): PsychologicalProfile {
  return {
    ownerEmail: normalizeEmailKey(email),
    interactionCount: 0,
    communicationStyle: 'balanced',
    technicalDepth: 'intermediate',
    humorReceptivity: 'moderate',
    detectedMood: 'focused',
    fatigueLevel: 'low',
    workRhythm: 'Kunduzgi faol rejim',
    interests: [],
    hesitationSignals: 0,
    hiddenIntentHypotheses: [],
    proactivePredictions: [],
    adaptationNotes: [],
    updatedAt: new Date().toISOString(),
  };
}

export function getPsychProfile(
  email?: string | null,
  memoryRoot = DEFAULT_MEMORY_ROOT,
): PsychologicalProfile {
  const normalized = normalizeEmailKey(email);
  const { profilesDir } = getStorageDirs(memoryRoot);
  const filePath = resolveConfinedProfileFile(profilesDir, normalized);
  if (!fs.existsSync(filePath)) {
    return createDefaultPsychProfile(normalized);
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<PsychologicalProfile>;
    return {
      ...createDefaultPsychProfile(normalized),
      ...parsed,
      ownerEmail: normalized,
    };
  } catch {
    return createDefaultPsychProfile(normalized);
  }
}

function savePsychProfile(profile: PsychologicalProfile, memoryRoot = DEFAULT_MEMORY_ROOT): PsychologicalProfile {
  const { profilesDir } = getStorageDirs(memoryRoot);
  const filePath = resolveConfinedProfileFile(profilesDir, profile.ownerEmail);
  const updated: PsychologicalProfile = {
    ...profile,
    updatedAt: new Date().toISOString(),
  };
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmpPath, JSON.stringify(updated, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
  return updated;
}

const TECH_VOCAB_REGEX =
  /\b(api|saas|paas|typescript|react|node|docker|kubernetes|sql|postgres|firebase|oauth|mcp|rag|llm|architecture|arxitektura|server|backend|frontend|deploy|render|git|websocket|algorithm|algoritm|security|xavfsizlik|database|baza)\b/i;

const HESITATION_REGEX =
  /\b(bilmayman|ikkilan|qaysi\s+biri|balki|to['‘`]?g['‘`]?rimi|adashmayapmanmi|shunchaki|qanday\s+bo['‘`]?larkin|ikkalasidan|maslahat|tavsiy|unsure|hesitat|maybe|not sure|confused|which one)\b/i;

const FATIGUE_REGEX =
  /\b(charchadim|uxla|uyqu|boshim|asab|holdan\s*toy|qiyin|uxlayapman|kech\s*bo['‘`]?ldi|tired|exhausted|burnout|sleepy|headache)\b/i;

const FRUSTRATION_REGEX =
  /\b(ishlamayapti|yana\s+xato|jin\s+ursin|be['‘`]?kor|qotib|nega\s+bunday|chala|broken|annoying|failed again|wtf)\b/i;

const HUMOR_REGEX =
  /\b(haha|xaxa|lol|hazil|kulgi|zo['‘`]?rku|😂|😄|😅|😉)\b/i;

const INTEREST_KEYWORDS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\b(saas|paas|startup|biznes|monetizatsiya|subscription)\b/i, label: 'SaaS/PaaS arxitektura' },
  { pattern: /\b(ai|llm|gemini|agent|rag|dialektika|o['‘`]?zingni o['‘`]?qit|mcp)\b/i, label: 'Avtonom AI & RAG' },
  { pattern: /\b(react|next|tailwind|ui|ux|dizayn|frontend|reels)\b/i, label: 'Frontend & UI/UX' },
  { pattern: /\b(windows|pc|desktop|powershell|linux|zorin|os)\b/i, label: 'Tizim boshqaruvi & OS' },
  { pattern: /\b(xavfsizlik|security|auth|oauth|firebase|token)\b/i, label: 'Kiberxavfsizlik & Auth' },
  { pattern: /\b(video|reels|kontent|youtube|media|audio|ovoz)\b/i, label: 'Media & Video texnologiyalar' },
];

export function recordUserBehaviorSignal(
  email: string | null | undefined,
  message: string,
  nowDate = new Date(),
  memoryRoot = DEFAULT_MEMORY_ROOT,
): PsychologicalProfile {
  const cleanMsg = String(message || '').trim();
  const profile = getPsychProfile(email, memoryRoot);
  if (!cleanMsg) return profile;

  profile.interactionCount += 1;
  const wordCount = cleanMsg.split(/\s+/).filter(Boolean).length;

  // Communication style adaptation
  if (wordCount <= 7 && !/\?/.test(cleanMsg)) {
    profile.communicationStyle = profile.interactionCount > 3 && profile.communicationStyle === 'detailed'
      ? 'balanced'
      : 'concise';
  } else if (wordCount >= 32) {
    profile.communicationStyle = 'detailed';
  } else if (profile.interactionCount >= 2 && wordCount >= 12 && profile.communicationStyle === 'concise') {
    profile.communicationStyle = 'balanced';
  }

  // Technical depth inference
  const techMatches = cleanMsg.match(new RegExp(TECH_VOCAB_REGEX.source, 'gi')) || [];
  if (techMatches.length >= 2) {
    profile.technicalDepth = 'advanced';
  } else if (techMatches.length === 1 && profile.technicalDepth === 'beginner') {
    profile.technicalDepth = 'intermediate';
  }

  // Humor receptivity
  if (HUMOR_REGEX.test(cleanMsg)) {
    profile.humorReceptivity = 'high';
  }

  // Hour-based work rhythm & fatigue (use Uzbekistan UTC+5 heuristic if server runs UTC)
  const uzHour = (nowDate.getUTCHours() + 5) % 24;
  if (uzHour >= 23 || uzHour < 5) {
    profile.workRhythm = 'Tungi chuqur fokus rejimi (kech soatlarda)';
  } else if (uzHour >= 5 && uzHour < 12) {
    profile.workRhythm = 'Ertalabki strategik ish ritmi';
  } else if (uzHour >= 12 && uzHour < 18) {
    profile.workRhythm = 'Kunduzgi intensiv ish ritmi';
  } else {
    profile.workRhythm = 'Kechki faol ish ritmi';
  }

  // Mood & fatigue detection
  if (FATIGUE_REGEX.test(cleanMsg)) {
    profile.fatigueLevel = 'high';
    profile.detectedMood = 'tired';
  } else if (uzHour >= 1 && uzHour < 5 && profile.fatigueLevel === 'low') {
    profile.fatigueLevel = 'moderate';
  }

  if (FRUSTRATION_REGEX.test(cleanMsg)) {
    profile.detectedMood = 'frustrated';
  } else if (HESITATION_REGEX.test(cleanMsg)) {
    profile.hesitationSignals += 1;
    profile.detectedMood = 'hesitant';
  } else if (/\b(zo['‘`]?r|ajoyib|rahmat|super|yaxshi|great)\b/i.test(cleanMsg)) {
    profile.detectedMood = 'excited';
    if (!FATIGUE_REGEX.test(cleanMsg) && !(uzHour >= 1 && uzHour < 5)) {
      profile.fatigueLevel = 'low';
    }
  } else if (/\b(o['‘`]?rgat|o['‘`]?zingni o['‘`]?qit|bilim|qanday|nega|tahlil)\b/i.test(cleanMsg)) {
    profile.detectedMood = 'curious';
  } else if (!FATIGUE_REGEX.test(cleanMsg)) {
    profile.detectedMood = 'focused';
  }

  // Interest extraction
  const nextInterests = [...profile.interests];
  for (const kw of INTEREST_KEYWORDS) {
    if (kw.pattern.test(cleanMsg) && !nextInterests.includes(kw.label)) {
      nextInterests.unshift(kw.label);
    }
  }
  profile.interests = nextInterests.slice(0, 12);

  return savePsychProfile(profile, memoryRoot);
}

export function applyAiPsychUpdate(
  email: string | null | undefined,
  patch: PsychProfileUpdateInput,
  memoryRoot = DEFAULT_MEMORY_ROOT,
): PsychologicalProfile {
  const profile = getPsychProfile(email, memoryRoot);
  if (patch.communicationStyle) profile.communicationStyle = patch.communicationStyle;
  if (patch.technicalDepth) profile.technicalDepth = patch.technicalDepth;
  if (patch.humorReceptivity) profile.humorReceptivity = patch.humorReceptivity;
  if (patch.detectedMood) profile.detectedMood = patch.detectedMood;
  if (patch.fatigueLevel) profile.fatigueLevel = patch.fatigueLevel;

  if (Array.isArray(patch.interests) && patch.interests.length > 0) {
    const merged = Array.from(
      new Set([...patch.interests.map((s) => String(s).trim()).filter(Boolean), ...profile.interests]),
    );
    profile.interests = merged.slice(0, 12);
  }
  if (patch.hiddenIntentNote?.trim()) {
    profile.hiddenIntentHypotheses = [
      patch.hiddenIntentNote.trim(),
      ...profile.hiddenIntentHypotheses.filter((n) => n !== patch.hiddenIntentNote?.trim()),
    ].slice(0, 5);
  }
  if (patch.proactiveNextStep?.trim()) {
    profile.proactivePredictions = [
      patch.proactiveNextStep.trim(),
      ...profile.proactivePredictions.filter((n) => n !== patch.proactiveNextStep?.trim()),
    ].slice(0, 5);
  }
  if (patch.adaptationNote?.trim()) {
    profile.adaptationNotes = [
      patch.adaptationNote.trim(),
      ...profile.adaptationNotes.filter((n) => n !== patch.adaptationNote?.trim()),
    ].slice(0, 6);
  }

  return savePsychProfile(profile, memoryRoot);
}

export function getBehavioralProfilePromptContext(
  email?: string | null,
  memoryRoot = DEFAULT_MEMORY_ROOT,
): string {
  const p = getPsychProfile(email, memoryRoot);
  const styleDesc =
    p.communicationStyle === 'concise'
      ? 'tezkor, lo‘nda va mohiyatga to‘g‘ridan-to‘g‘ri javoblarni yoqtiradi'
      : p.communicationStyle === 'detailed'
        ? 'chuqur, tizimli va keng tahliliy javoblarni yoqtiradi'
        : 'muvozanatli, strategik va aniq javoblarni yoqtiradi';

  const parts = [
    `[DINAMIK PSIXOLOGIK VA XULQ-ATVOR PROFILI (${p.ownerEmail}, muloqotlar: ${p.interactionCount})]:`,
    `- Muloqot uslubi: ${styleDesc}; Texnik daraja: ${p.technicalDepth}; Hazilga munosabat: ${p.humorReceptivity}.`,
    `- Joriy kayfiyat: ${p.detectedMood}; Charchoq darajasi: ${p.fatigueLevel}; Ish ritmi: ${p.workRhythm}.`,
  ];
  if (p.interests.length > 0) {
    parts.push(`- Asosiy qiziqishlar: ${p.interests.join(', ')}.`);
  }
  if (p.hiddenIntentHypotheses.length > 0) {
    parts.push(`- Yashirin maqsad gipotezasi: ${p.hiddenIntentHypotheses[0]}.`);
  }
  if (p.proactivePredictions.length > 0) {
    parts.push(`- Taxminiy keyingi qadam (Proaktiv yordam): ${p.proactivePredictions[0]}.`);
  }
  if (p.adaptationNotes.length > 0) {
    parts.push(`- Moslashuv eslatmasi: ${p.adaptationNotes.slice(0, 2).join(' | ')}.`);
  }
  if (p.detectedMood === 'hesitant' || p.fatigueLevel === 'high') {
    parts.push(
      '- MAXSUS PSIXOLOGIK YO‘RIQ: Foydalanuvchida ikkilanish yoki charchoq alomati sezilmoqda — bosiq qo‘llab-quvvatlovchi ohangda aniq, muloyim lekin chuqur psixologik/mantiqiy yo‘naltiruvchi savol berib to‘g‘ri qarorga olib chiq.',
    );
  }
  return `\n${parts.join('\n')}`;
}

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

async function callOpenAiCompatibleText(
  provider: 'groq' | 'openrouter',
  systemInstruction: string,
  prompt: string,
  preferCriticModel = false,
): Promise<string | null> {
  const keys = sharedKeyPool.getAvailableKeys(provider, process.env);
  if (keys.length === 0) return null;

  const models =
    provider === 'openrouter'
      ? preferCriticModel
        ? ['openai/gpt-4o-mini', 'google/gemini-2.5-flash']
        : ['google/gemini-2.5-flash', 'openai/gpt-4o-mini']
      : preferCriticModel
        ? ['qwen/qwen3-32b', 'llama-3.3-70b-versatile']
        : ['llama-3.3-70b-versatile', 'qwen/qwen3-32b'];

  const baseUrl =
    provider === 'groq' ? 'https://api.groq.com/openai/v1' : 'https://openrouter.ai/api/v1';

  for (const model of models) {
    for (const apiKey of keys) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      try {
        const res = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            ...(provider === 'openrouter'
              ? {
                  'HTTP-Referer': process.env.APP_URL || 'http://localhost:3000',
                  'X-Title': 'J.A.R.V.I.S. AI Self-Training',
                }
              : {}),
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: systemInstruction },
              { role: 'user', content: prompt },
            ],
            max_tokens: 1800,
          }),
          signal: controller.signal,
        });
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          error?: { message?: string };
        };
        if (!res.ok) {
          throw Object.assign(new Error(data?.error?.message || `${provider} HTTP ${res.status}`), {
            status: res.status,
          });
        }
        const text = data.choices?.[0]?.message?.content?.trim();
        if (text) {
          sharedKeyPool.markModelHealthy(provider, model, apiKey);
          return text;
        }
      } catch (err) {
        const info = classifyUpstreamFailure(err);
        if (info.shouldRotateKey) {
          sharedKeyPool.markModelFailed(provider, model, apiKey, Math.max(info.cooldownMs, 20_000));
        }
      } finally {
        clearTimeout(timer);
      }
    }
  }
  return null;
}

export async function generateTrainingText(
  systemInstruction: string,
  prompt: string,
  preferCriticModel = false,
): Promise<string> {
  // For Stage 2 Critic AI, try a second provider first when available so real AI-to-AI diversity occurs!
  if (preferCriticModel) {
    const openRouterText = await callOpenAiCompatibleText('openrouter', systemInstruction, prompt, true);
    if (openRouterText) return openRouterText;
    const groqText = await callOpenAiCompatibleText('groq', systemInstruction, prompt, true);
    if (groqText) return groqText;
  }

  const geminiKeys = collectProviderKeys(process.env, 'gemini');
  const models = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'];

  for (const model of models) {
    const ready = sharedKeyPool.getAvailableKeysForModel('gemini', model, process.env, Date.now(), true);
    const attemptKeys = ready.length > 0 ? ready : geminiKeys;
    for (const apiKey of attemptKeys) {
      const ai = createGeminiClient(apiKey);
      try {
        const res = await ai.models.generateContent({
          model,
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });
        const text = String(res.text || '').trim();
        if (text) {
          sharedKeyPool.markModelHealthy('gemini', model, apiKey);
          return text;
        }
      } catch (err) {
        const info = classifyUpstreamFailure(err);
        if (info.shouldRotateKey) {
          sharedKeyPool.markModelFailed('gemini', model, apiKey, info.cooldownMs);
        }
      }
    }
  }

  const groqFallback = await callOpenAiCompatibleText('groq', systemInstruction, prompt, preferCriticModel);
  if (groqFallback) return groqFallback;

  const openRouterFallback = await callOpenAiCompatibleText(
    'openrouter',
    systemInstruction,
    prompt,
    preferCriticModel,
  );
  if (openRouterFallback) return openRouterFallback;

  throw new Error('O‘qitish uchun barcha AI modellar band yoki kalit topilmadi.');
}

export async function performWebSearch(query: string, focus?: string): Promise<WebSearchResult> {
  const fullQuery = focus?.trim() ? `${query.trim()} (${focus.trim()})` : query.trim();
  const geminiKeys = collectProviderKeys(process.env, 'gemini');

  for (const model of ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']) {
    const ready = sharedKeyPool.getAvailableKeysForModel('gemini', model, process.env, Date.now(), true);
    const attemptKeys = ready.length > 0 ? ready : geminiKeys;
    for (const apiKey of attemptKeys) {
      const ai = createGeminiClient(apiKey);
      try {
        const response = await ai.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text:
                    `Search the live web for deep, up-to-date technical facts, official documentation, architecture tradeoffs, and failure modes about: ${fullQuery}\n` +
                    'Return concise high-signal engineering findings with concrete specifics.',
                },
              ],
            },
          ],
          config: {
            tools: [{ googleSearch: {} }],
          },
        });

        const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        const sources: KnowledgeSource[] = [];
        const seen = new Set<string>();
        for (const ch of chunks) {
          const uri = sanitizeHttpUrl(ch?.web?.uri || '');
          if (!uri || seen.has(uri)) continue;
          seen.add(uri);
          sources.push({
            title: String(ch?.web?.title || uri).trim().slice(0, 140),
            url: uri,
          });
        }
        const summary = String(response.text || '').trim();
        if (summary) {
          sharedKeyPool.markModelHealthy('gemini', model, apiKey);
          return {
            query: fullQuery,
            summary,
            sources,
            provider: 'gemini_search',
          };
        }
      } catch (err) {
        const info = classifyUpstreamFailure(err);
        if (info.shouldRotateKey) {
          sharedKeyPool.markModelFailed('gemini', model, apiKey, info.cooldownMs);
        }
      }
    }
  }

  // Fallback HTTP instant knowledge search (DuckDuckGo API)
  try {
    const ddgRes = await fetch(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(fullQuery)}&format=json&no_html=1&skip_disambig=1`,
      { signal: AbortSignal.timeout(10000) },
    );
    if (ddgRes.ok) {
      const ddg = (await ddgRes.json()) as {
        AbstractText?: string;
        AbstractURL?: string;
        Heading?: string;
        RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>;
      };
      const lines: string[] = [];
      const sources: KnowledgeSource[] = [];
      if (ddg.AbstractText) lines.push(ddg.AbstractText);
      const absUrl = sanitizeHttpUrl(ddg.AbstractURL || '');
      if (absUrl) {
        sources.push({ title: ddg.Heading || fullQuery, url: absUrl });
      }
      for (const item of (ddg.RelatedTopics || []).slice(0, 5)) {
        if (item.Text) lines.push(`- ${item.Text}`);
        const u = sanitizeHttpUrl(item.FirstURL || '');
        if (u) sources.push({ title: (item.Text || u).slice(0, 100), url: u });
      }
      if (lines.length > 0) {
        return {
          query: fullQuery,
          summary: lines.join('\n'),
          sources,
          provider: 'duckduckgo_fallback',
        };
      }
    }
  } catch {
    // fallback below
  }

  return {
    query: fullQuery,
    summary: `Web qidiruv (${fullQuery}) bo‘yicha tashqi qidiruv xizmati hozir javob bermadi; keyingi bosqichda AI dialektik tahlil bilan davom ettiriladi.`,
    sources: [],
    provider: 'synthetic',
  };
}

function parseSynthesisJson(raw: string, topic: string): {
  summary: string;
  tags: string[];
  contentMarkdown: string;
} {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1)) as {
        summary?: string;
        tags?: unknown[];
        contentMarkdown?: string;
      };
      if (parsed.summary && parsed.contentMarkdown) {
        return {
          summary: String(parsed.summary).trim(),
          tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : [],
          contentMarkdown: String(parsed.contentMarkdown).trim(),
        };
      }
    } catch {
      // fall through to markdown wrapper
    }
  }
  return {
    summary: `${topic} bo‘yicha chuqur skanerlash va AI-to-AI dialektika asosida sintez qilingan amaliy bilimlar.`,
    tags: slugifyTopic(topic).split('_').filter((w) => w.length > 2),
    contentMarkdown: raw.trim(),
  };
}

export interface SelfTrainingResult {
  entry: KnowledgeEntry;
  stages: SelfTrainStageEvent[];
  webSourcesCount: number;
  dialecticRounds: number;
}

export async function runAutonomousSelfTraining(params: {
  topic: string;
  depth?: 'standard' | 'deep';
  ownerEmail?: string | null;
  memoryRoot?: string;
  onProgress?: (event: SelfTrainStageEvent) => void;
  deps?: SelfTrainDeps;
}): Promise<SelfTrainingResult> {
  const cleanTopic = String(params.topic || '').trim();
  if (!cleanTopic) {
    throw new Error('O‘rganish uchun mavzu bo‘sh bo‘lmasligi kerak.');
  }

  const webSearchFn = params.deps?.webSearch ?? performWebSearch;
  const generateTextFn = params.deps?.generateText ?? generateTrainingText;
  const depth = params.depth === 'deep' ? 'deep' : 'standard';
  const dialecticRounds = depth === 'deep' ? 2 : 1;
  const stages: SelfTrainStageEvent[] = [];

  const emitStage = (stage: 1 | 2 | 3 | 4, title: string, detail: string) => {
    const ev = { stage, title, detail };
    stages.push(ev);
    params.onProgress?.(ev);
  };

  // 1-BOSQICH: Manbalarni skanerlash (Web Search & Docs)
  emitStage(1, 'Manbalarni skanerlash', `"${cleanTopic}" bo‘yicha eng so‘nggi hujjatlar va maqolalar qidirilmoqda...`);
  const [primaryScan, pitfallScan] = await Promise.all([
    webSearchFn(cleanTopic, 'official documentation architecture best practices'),
    webSearchFn(cleanTopic, 'common pitfalls production failures security performance tradeoffs'),
  ]);
  const allSources = [...primaryScan.sources, ...pitfallScan.sources];
  const scanBundle = [
    `[Manba skani 1 — Asosiy arxitektura va hujjatlar]:\n${primaryScan.summary}`,
    `[Manba skani 2 — Amaliy xatolar, cheklovlar va tradeoffs]:\n${pitfallScan.summary}`,
  ].join('\n\n');

  // 2-BOSQICH: AI-to-AI Dialektika (Sokratik o‘rganish)
  emitStage(
    2,
    'AI-to-AI Dialektika (Sokratik o‘rganish)',
    'Tanqidchi AI va Me‘mor AI o‘rtasida zaif nuqtalar va muqobil yechimlar tahlili boshlandi...',
  );

  const dialecticHistory: string[] = [];
  for (let round = 1; round <= dialecticRounds; round += 1) {
    const criticReply = await generateTextFn(
      'Sen — Principal Critic & Adversarial Systems Architect AI san. Sening vazifang: berilgan mavzu va skanerlash natijalariga shubha bilan qarash, yuzaki javoblarni rad etish, 4-5 ta eng og‘ir texnik/strategik savollar berish hamda yashirin zaif nuqtalar (edge cases, scalability bottlenecks, security risks, failure modes) ni fosh qilish. O‘zbek tilida yoz.',
      `Mavzu: ${cleanTopic}\nSkanerlangan manbalar:\n${scanBundle}\n` +
        (dialecticHistory.length > 0 ? `\nOldingi dialektika:\n${dialecticHistory.join('\n')}` : '') +
        `\n\n${round}-raund tanqidiy Sokratik savollar va zaif nuqtalarni chiqaring.`,
      true,
    );

    const architectDefense = await generateTextFn(
      'Sen — Lead Principal AI Architect (J.A.R.V.I.S.) san. Tanqidchi AI qo‘ygan eng og‘ir savollarga yuzaki emas, sinovdan o‘tgan muhandislik dalillari, aniq arxitektura naqshlari, himoya choralari va amaliy yechimlar bilan javob ber. O‘zbek tilida yoz.',
      `Mavzu: ${cleanTopic}\nTanqidchi AI e‘tirozlari va savollari:\n${criticReply}\n\nSkanerlangan manbalar:\n${scanBundle}\n\nHar bir zaif nuqta uchun konkret yechim bering.`,
      false,
    );

    dialecticHistory.push(
      `### Dialektika Raund ${round}\n**Tanqidchi AI savollari:**\n${criticReply}\n\n**Me‘mor AI yechimlari:**\n${architectDefense}`,
    );
  }
  const combinedDialectic = dialecticHistory.join('\n\n');

  // 3-BOSQICH: Sintez va Strukturalash
  emitStage(
    3,
    'Sintez va Strukturalash',
    'Keraksiz shovqinlar tozalanib, yuqori qiymatli amaliy bilimlar tuzilmoqda...',
  );
  const synthesisRaw = await generateTextFn(
    'Sen bilim muhandisisan. Manba skani va AI-to-AI Sokratik dialektika natijalarini tahlil qilib, keraksiz umumiy gaplarni olib tashla va faqat yuqori qiymatli, amaliy bilimlarni ajratib ol. Javobni FAQAT JSON formatida ber: { "summary": string, "tags": string[], "contentMarkdown": string }. "summary" 2-3 ta strategik gapdan iborat bo‘lsin. "contentMarkdown" bo‘limida: Asosiy tamoyillar, Aniqlangan zaif nuqtalar va yechimlar, Strategik qarorlar matritsasi aniq Markdown ro‘yxatlar ko‘rinishida bo‘lsin.',
    `Mavzu: ${cleanTopic}\n\n[Manbalar]:\n${scanBundle}\n\n[AI-to-AI Dialektika]:\n${combinedDialectic}`,
    false,
  );
  const parsed = parseSynthesisJson(synthesisRaw, cleanTopic);

  // 4-BOSQICH: Cloud Storage-ga Yuklash (Memory Persistence)
  emitStage(
    4,
    'Cloud Storage-ga Yuklash',
    'Bilimlar JSON va Markdown formatida teglar va sana bilan doimiy xotiraga saqlanmoqda...',
  );

  const entry = saveCloudKnowledge(
    {
      topic: cleanTopic,
      summary: parsed.summary,
      contentMarkdown: parsed.contentMarkdown,
      tags: parsed.tags,
      sources: allSources,
      dialecticNotes: combinedDialectic.slice(0, 2600),
      trainedBy: params.ownerEmail || getActiveOperatorEmail(),
    },
    params.memoryRoot ?? DEFAULT_MEMORY_ROOT,
  );

  return {
    entry,
    stages,
    webSourcesCount: entry.sources.length,
    dialecticRounds,
  };
}
