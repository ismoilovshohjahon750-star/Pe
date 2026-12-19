import fs from 'node:fs';
import path from 'node:path';
import type {
  UserPersonalizationSettings,
  WorkspaceNoteItem,
} from '../desktop/authTypes.ts';
import { getAllowedOperator, normalizeEmail } from './siteAuth.ts';

const PROFILES_BASE_DIR = path.resolve(process.cwd(), 'win10-drive', 'user-profiles');

function getSafeUserFilePath(email: string): string {
  const cleanEmail = normalizeEmail(email);
  const allowed = getAllowedOperator(cleanEmail);
  if (!allowed) {
    throw new Error('Ruxsat yo‘q: foydalanuvchi topilmadi.');
  }
  const safeName = allowed.email.replace(/[^a-z0-9._-]/g, '_') + '.json';
  const resolved = path.resolve(PROFILES_BASE_DIR, safeName);
  if (!resolved.startsWith(PROFILES_BASE_DIR + path.sep)) {
    throw new Error('Noto‘g‘ri fayl yo‘li.');
  }
  return resolved;
}

interface StoredUserData {
  settings: UserPersonalizationSettings;
  notes: WorkspaceNoteItem[];
}

function buildDefaultSettings(email: string): UserPersonalizationSettings {
  const allowed = getAllowedOperator(email);
  const fullName = allowed?.fullName || 'Operator';
  return {
    email: allowed?.email || email,
    fullName,
    preferredTarget: 'linux',
    language: 'uz',
    assistantGreeting: `Salom, ${fullName}! Barcha tizimlar sizga moslashtirilgan, Janob.`,
    responseTone: 'jarvis',
    themeAccent: 'cyan',
    autoOpenJarvis: false,
    quickPrompts: [
      'Terminalni och va tizim holatini tekshir',
      'Brauzerda zamonaviy landing sayt yarat',
      'Real Windows PC ulanish holatini ko‘rsat',
    ],
    updatedAt: new Date().toISOString(),
  };
}

function readUserData(email: string): StoredUserData {
  const filePath = getSafeUserFilePath(email);
  if (!fs.existsSync(PROFILES_BASE_DIR)) {
    fs.mkdirSync(PROFILES_BASE_DIR, { recursive: true });
  }
  if (!fs.existsSync(filePath)) {
    return {
      settings: buildDefaultSettings(email),
      notes: [],
    };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredUserData>;
    const defaults = buildDefaultSettings(email);
    return {
      settings: {
        ...defaults,
        ...(parsed.settings || {}),
        email: defaults.email,
        quickPrompts: Array.isArray(parsed.settings?.quickPrompts)
          ? parsed.settings.quickPrompts.slice(0, 8).map(String)
          : defaults.quickPrompts,
      },
      notes: Array.isArray(parsed.notes) ? parsed.notes.slice(0, 50) : [],
    };
  } catch {
    return {
      settings: buildDefaultSettings(email),
      notes: [],
    };
  }
}

function writeUserData(email: string, data: StoredUserData): void {
  const filePath = getSafeUserFilePath(email);
  if (!fs.existsSync(PROFILES_BASE_DIR)) {
    fs.mkdirSync(PROFILES_BASE_DIR, { recursive: true });
  }
  const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function getUserPersonalization(email: string): StoredUserData {
  return readUserData(email);
}

export function saveUserPersonalization(
  email: string,
  patch: Partial<UserPersonalizationSettings>,
): UserPersonalizationSettings {
  const current = readUserData(email);
  const allowed = getAllowedOperator(email);
  const next: UserPersonalizationSettings = {
    ...current.settings,
    email: allowed?.email || current.settings.email,
    fullName:
      typeof patch.fullName === 'string' && patch.fullName.trim()
        ? patch.fullName.trim().slice(0, 80)
        : current.settings.fullName,
    preferredTarget:
      patch.preferredTarget === 'real-win10' || patch.preferredTarget === 'linux'
        ? patch.preferredTarget
        : current.settings.preferredTarget,
    language:
      patch.language === 'en' || patch.language === 'ru' || patch.language === 'uz'
        ? patch.language
        : current.settings.language,
    assistantGreeting:
      typeof patch.assistantGreeting === 'string' && patch.assistantGreeting.trim()
        ? patch.assistantGreeting.trim().slice(0, 160)
        : current.settings.assistantGreeting,
    responseTone:
      patch.responseTone === 'concise' || patch.responseTone === 'technical' || patch.responseTone === 'jarvis'
        ? patch.responseTone
        : current.settings.responseTone,
    themeAccent:
      patch.themeAccent === 'emerald' || patch.themeAccent === 'violet' || patch.themeAccent === 'cyan'
        ? patch.themeAccent
        : current.settings.themeAccent,
    autoOpenJarvis:
      typeof patch.autoOpenJarvis === 'boolean' ? patch.autoOpenJarvis : current.settings.autoOpenJarvis,
    quickPrompts: Array.isArray(patch.quickPrompts)
      ? patch.quickPrompts
          .map((q) => String(q || '').trim().slice(0, 200))
          .filter(Boolean)
          .slice(0, 8)
      : current.settings.quickPrompts,
    updatedAt: new Date().toISOString(),
  };

  writeUserData(email, { settings: next, notes: current.notes });
  return next;
}

export function upsertUserNote(
  email: string,
  noteInput: { id?: string; title: string; content: string; category?: 'task' | 'command' | 'note'; pinned?: boolean },
): WorkspaceNoteItem[] {
  const current = readUserData(email);
  const now = new Date().toISOString();
  const title = String(noteInput.title || '').trim().slice(0, 120);
  const content = String(noteInput.content || '').trim().slice(0, 2000);
  if (!title || !content) {
    throw new Error('Sarlavha va matn bo‘sh bo‘lmasligi kerak.');
  }
  const category =
    noteInput.category === 'task' || noteInput.category === 'command' ? noteInput.category : 'note';
  const noteId =
    typeof noteInput.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(noteInput.id)
      ? noteInput.id
      : `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  const existingIdx = current.notes.findIndex((n) => n.id === noteId);
  const item: WorkspaceNoteItem = {
    id: noteId,
    title,
    content,
    category,
    pinned: Boolean(noteInput.pinned),
    createdAt: existingIdx >= 0 ? current.notes[existingIdx].createdAt : now,
    updatedAt: now,
  };

  const nextNotes =
    existingIdx >= 0
      ? current.notes.map((n, idx) => (idx === existingIdx ? item : n))
      : [item, ...current.notes].slice(0, 50);

  writeUserData(email, { settings: current.settings, notes: nextNotes });
  return nextNotes;
}

export function deleteUserNote(email: string, noteId: string): WorkspaceNoteItem[] {
  const current = readUserData(email);
  const nextNotes = current.notes.filter((n) => n.id !== noteId);
  writeUserData(email, { settings: current.settings, notes: nextNotes });
  return nextNotes;
}
