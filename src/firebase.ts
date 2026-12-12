import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import type {
  UserPersonalizationSettings,
  WorkspaceNoteItem,
} from './desktop/authTypes.ts';

export const ALLOWED_OPERATOR_EMAILS = [
  'husniddinbohodirov22@gmail.com',
  'ismoilovshohjahon750@gmail.com',
] as const;

export function isAllowedOperatorEmail(email?: string | null): boolean {
  const clean = String(email || '').trim().toLowerCase();
  return ALLOWED_OPERATOR_EMAILS.includes(
    clean as (typeof ALLOWED_OPERATOR_EMAILS)[number],
  );
}

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

const QUOTA_COOLOFF_KEY = 'jarvis_firestore_quota_cooloff_until';
const TEST_CONN_DONE_KEY = 'jarvis_firestore_conn_checked';
const QUOTA_COOLOFF_MS = 15 * 60 * 1000;
let memoryQuotaCooloffUntil = 0;

export function isFirestoreQuotaError(error: unknown): boolean {
  const code = String((error as { code?: unknown })?.code || '').toLowerCase();
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  return (
    code === 'resource-exhausted' ||
    msg.includes('quota limit exceeded') ||
    msg.includes('quota exceeded') ||
    msg.includes('free daily read units') ||
    msg.includes('resource-exhausted')
  );
}

export function isFirestoreSyncDegraded(): boolean {
  if (Date.now() < memoryQuotaCooloffUntil) return true;
  try {
    const raw = sessionStorage.getItem(QUOTA_COOLOFF_KEY);
    if (!raw) return false;
    const until = Number(raw);
    if (Number.isFinite(until) && Date.now() < until) {
      memoryQuotaCooloffUntil = until;
      return true;
    }
    sessionStorage.removeItem(QUOTA_COOLOFF_KEY);
  } catch {
    // ignore storage access issues
  }
  return false;
}

function markFirestoreQuotaCooloff(): void {
  const until = Date.now() + QUOTA_COOLOFF_MS;
  memoryQuotaCooloffUntil = until;
  try {
    sessionStorage.setItem(QUOTA_COOLOFF_KEY, String(until));
  } catch {
    // ignore
  }
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  if (isFirestoreQuotaError(error)) {
    markFirestoreQuotaCooloff();
  }
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  if (isFirestoreSyncDegraded()) return;
  try {
    if (sessionStorage.getItem(TEST_CONN_DONE_KEY) === '1') return;
    sessionStorage.setItem(TEST_CONN_DONE_KEY, '1');
  } catch {
    // ignore
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markFirestoreQuotaCooloff();
      return;
    }
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export async function signInWithAllowedGooglePopup(): Promise<{
  idToken: string;
  user: User;
}> {
  const credential = await signInWithPopup(auth, googleProvider);
  const user = credential.user;
  if (!user.email || !user.emailVerified || !isAllowedOperatorEmail(user.email)) {
    await signOut(auth).catch(() => {});
    throw new Error(
      'Ruxsat yo‘q: Bu tizimga faqat ruxsat berilgan ikkita email (husniddinbohodirov22@gmail.com va ismoilovshohjahon750@gmail.com) kirishi mumkin.',
    );
  }
  const idToken = await user.getIdToken();
  return { idToken, user };
}

export async function signOutFirebase(): Promise<void> {
  await signOut(auth).catch(() => {});
}

function timestampToIso(val: unknown): string {
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as Timestamp).toDate === 'function') {
    return (val as Timestamp).toDate().toISOString();
  }
  if (typeof val === 'string' && val) return val;
  return new Date().toISOString();
}

export async function syncProfileAndPrefsFromFirestore(
  uid: string,
  email: string,
  fallback: UserPersonalizationSettings,
): Promise<UserPersonalizationSettings> {
  if (isFirestoreSyncDegraded()) {
    return fallback;
  }

  const userPath = `users/${uid}`;
  const prefPath = `users/${uid}/preferences/main`;
  const userRef = doc(db, 'users', uid);
  const prefRef = doc(db, 'users', uid, 'preferences', 'main');

  let mergedFullName = fallback.fullName;
  let mergedTarget = fallback.preferredTarget;
  let mergedLang = fallback.language;

  try {
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) {
      await setDoc(userRef, {
        uid,
        email: email.toLowerCase(),
        fullName: fallback.fullName.slice(0, 80),
        preferredTarget: fallback.preferredTarget,
        language: fallback.language,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const data = userSnap.data();
      if (typeof data.fullName === 'string' && data.fullName.trim()) {
        mergedFullName = data.fullName.trim();
      }
      if (data.preferredTarget === 'linux' || data.preferredTarget === 'real-win10') {
        mergedTarget = data.preferredTarget;
      }
      if (data.language === 'uz' || data.language === 'en' || data.language === 'ru') {
        mergedLang = data.language;
      }
    }
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markFirestoreQuotaCooloff();
      return fallback;
    }
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }

  try {
    const prefSnap = await getDoc(prefRef);
    if (!prefSnap.exists()) {
      await setDoc(prefRef, {
        ownerUid: uid,
        preferredTarget: mergedTarget,
        assistantGreeting: fallback.assistantGreeting.slice(0, 160),
        responseTone: fallback.responseTone,
        themeAccent: fallback.themeAccent,
        autoOpenJarvis: Boolean(fallback.autoOpenJarvis),
        quickPrompts: fallback.quickPrompts.slice(0, 8),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return {
        ...fallback,
        email: email.toLowerCase(),
        fullName: mergedFullName,
        preferredTarget: mergedTarget,
        language: mergedLang,
      };
    }

    const pData = prefSnap.data();
    return {
      email: email.toLowerCase(),
      fullName: mergedFullName,
      preferredTarget:
        pData.preferredTarget === 'real-win10' || pData.preferredTarget === 'linux'
          ? pData.preferredTarget
          : mergedTarget,
      language: mergedLang,
      assistantGreeting:
        typeof pData.assistantGreeting === 'string' && pData.assistantGreeting.trim()
          ? pData.assistantGreeting.trim()
          : fallback.assistantGreeting,
      responseTone:
        pData.responseTone === 'concise' || pData.responseTone === 'technical' || pData.responseTone === 'jarvis'
          ? pData.responseTone
          : fallback.responseTone,
      themeAccent:
        pData.themeAccent === 'emerald' || pData.themeAccent === 'violet' || pData.themeAccent === 'cyan'
          ? pData.themeAccent
          : fallback.themeAccent,
      autoOpenJarvis:
        typeof pData.autoOpenJarvis === 'boolean' ? pData.autoOpenJarvis : fallback.autoOpenJarvis,
      quickPrompts: Array.isArray(pData.quickPrompts)
        ? pData.quickPrompts.map(String).filter(Boolean).slice(0, 8)
        : fallback.quickPrompts,
      updatedAt: timestampToIso(pData.updatedAt),
    };
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markFirestoreQuotaCooloff();
      return fallback;
    }
    handleFirestoreError(error, OperationType.WRITE, prefPath);
  }
}

export async function savePreferencesToFirestore(
  uid: string,
  email: string,
  settings: UserPersonalizationSettings,
): Promise<void> {
  if (isFirestoreSyncDegraded()) return;
  const userPath = `users/${uid}`;
  const prefPath = `users/${uid}/preferences/main`;
  const userRef = doc(db, 'users', uid);
  const prefRef = doc(db, 'users', uid, 'preferences', 'main');

  try {
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) {
      await setDoc(userRef, {
        uid,
        email: email.toLowerCase(),
        fullName: settings.fullName.slice(0, 80),
        preferredTarget: settings.preferredTarget,
        language: settings.language,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(userRef, {
        fullName: settings.fullName.slice(0, 80),
        preferredTarget: settings.preferredTarget,
        language: settings.language,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markFirestoreQuotaCooloff();
      return;
    }
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }

  try {
    const prefSnap = await getDoc(prefRef);
    const cleanPrompts = settings.quickPrompts
      .map((q) => q.trim().slice(0, 200))
      .filter(Boolean)
      .slice(0, 8);
    if (!prefSnap.exists()) {
      await setDoc(prefRef, {
        ownerUid: uid,
        preferredTarget: settings.preferredTarget,
        assistantGreeting: settings.assistantGreeting.slice(0, 160),
        responseTone: settings.responseTone,
        themeAccent: settings.themeAccent,
        autoOpenJarvis: Boolean(settings.autoOpenJarvis),
        quickPrompts: cleanPrompts,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(prefRef, {
        preferredTarget: settings.preferredTarget,
        assistantGreeting: settings.assistantGreeting.slice(0, 160),
        responseTone: settings.responseTone,
        themeAccent: settings.themeAccent,
        autoOpenJarvis: Boolean(settings.autoOpenJarvis),
        quickPrompts: cleanPrompts,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markFirestoreQuotaCooloff();
      return;
    }
    handleFirestoreError(error, OperationType.UPDATE, prefPath);
  }
}

export function subscribeToUserNotes(
  uid: string,
  onNotes: (notes: WorkspaceNoteItem[]) => void,
  onError?: (err: Error) => void,
): () => void {
  if (isFirestoreSyncDegraded()) {
    return () => {};
  }
  const notesPath = `users/${uid}/notes`;
  const q = query(collection(db, 'users', uid, 'notes'), where('ownerUid', '==', uid), limit(50));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: WorkspaceNoteItem[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          title: String(data.title || ''),
          content: String(data.content || ''),
          category:
            data.category === 'task' || data.category === 'command' ? data.category : 'note',
          pinned: Boolean(data.pinned),
          createdAt: timestampToIso(data.createdAt),
          updatedAt: timestampToIso(data.updatedAt),
        };
      });
      items.sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
      onNotes(items);
    },
    (error) => {
      if (isFirestoreQuotaError(error)) {
        markFirestoreQuotaCooloff();
        return;
      }
      try {
        handleFirestoreError(error, OperationType.LIST, notesPath);
      } catch (wrapped) {
        if (onError) onError(wrapped as Error);
      }
    },
  );
}

export async function saveUserNoteToFirestore(
  uid: string,
  note: { id?: string; title: string; content: string; category: 'task' | 'command' | 'note'; pinned: boolean },
): Promise<string> {
  const noteId =
    note.id && /^[a-zA-Z0-9_-]{1,64}$/.test(note.id)
      ? note.id
      : `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  if (isFirestoreSyncDegraded()) return noteId;
  const notePath = `users/${uid}/notes/${noteId}`;
  const noteRef = doc(db, 'users', uid, 'notes', noteId);
  try {
    const existing = await getDoc(noteRef);
    if (!existing.exists()) {
      await setDoc(noteRef, {
        ownerUid: uid,
        title: note.title.trim().slice(0, 120),
        content: note.content.trim().slice(0, 2000),
        category: note.category,
        pinned: Boolean(note.pinned),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(noteRef, {
        title: note.title.trim().slice(0, 120),
        content: note.content.trim().slice(0, 2000),
        category: note.category,
        pinned: Boolean(note.pinned),
        updatedAt: serverTimestamp(),
      });
    }
    return noteId;
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markFirestoreQuotaCooloff();
      return noteId;
    }
    handleFirestoreError(error, OperationType.WRITE, notePath);
  }
}

export async function deleteUserNoteFromFirestore(uid: string, noteId: string): Promise<void> {
  if (isFirestoreSyncDegraded()) return;
  const notePath = `users/${uid}/notes/${noteId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'notes', noteId));
  } catch (error) {
    if (isFirestoreQuotaError(error)) {
      markFirestoreQuotaCooloff();
      return;
    }
    handleFirestoreError(error, OperationType.DELETE, notePath);
  }
}
