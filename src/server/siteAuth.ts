import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { AuthenticatedOperator, OperatorRole } from '../desktop/authTypes.ts';

const DEFAULT_PIN_SALT = 'shohos-site-gate-v1';
const DEFAULT_PIN_HASH_HEX =
  '48b53e95aab02834f82b304a66b37dbcdab9fff92f1a73405a277fced26762b55c6d34fdbcc39a6d9e251c8d74649b2838673022b7b98c1ca249dfc5266d9c07';

const SESSION_SIGNING_SECRET =
  (process.env.SITE_AUTH_SECRET || '').trim() || randomBytes(32).toString('hex');

const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_ATTEMPTS = 8;

const activeSessions = new Map<string, number>();
const failedAttempts = new Map<string, { count: number; resetAt: number }>();

function pruneExpiredAuthState(now = Date.now()): void {
  for (const [jti, exp] of activeSessions.entries()) {
    if (now > exp) activeSessions.delete(jti);
  }
  for (const [key, entry] of failedAttempts.entries()) {
    if (now >= entry.resetAt) failedAttempts.delete(key);
  }
}

interface OperatorRecord {
  email: string;
  fullName: string;
  role: OperatorRole;
  salt: string;
  passwordHashHex: string;
  envOverrideVar: string;
}

const ALLOWLISTED_OPERATORS: readonly OperatorRecord[] = [
  {
    email: 'husniddinbohodirov22@gmail.com',
    fullName: 'Bahodirov Husniddin',
    role: 'operator',
    salt: 'shohos-user-husniddin-v1',
    passwordHashHex:
      '7e604d6caac8873ffa3e97fea18f4c06c25d0e5366efd18e0559977e161a59ceb5f6f2fd2f7a9de12afc2f6b0fc85b3c7c8ff8fcb3017ad5c24470c6949af972',
    envOverrideVar: 'OPERATOR_HUSNIDDIN_PASSWORD',
  },
  {
    email: 'ismoilovshohjahon750@gmail.com',
    fullName: 'Ismoilov Shohjahon',
    role: 'owner',
    salt: 'shohos-user-shohjahon-v1',
    passwordHashHex:
      '508da537b3215655fdfc96f6762b7d5d05e5b16999d21bfb34c49df0d5c9d0a3435b34d64c3aeedab4900467f87d3249c8becccce270cf6dfe1cf5f02c830861',
    envOverrideVar: 'OPERATOR_SHOHJAHON_PASSWORD',
  },
];

export const ALLOWED_OPERATOR_EMAILS = ALLOWLISTED_OPERATORS.map((u) => u.email);

export const ACCESS_DENIED_MESSAGE =
  'Ruxsat yo‘q: Bu tizimga faqat ruxsat berilgan ikkita email (husniddinbohodirov22@gmail.com va ismoilovshohjahon750@gmail.com) kirishi mumkin.';

function scryptDigest(input: string, salt: string): Buffer {
  return scryptSync(input, salt, 64);
}

export function normalizeEmail(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

export function isAllowedOperatorEmail(email: string): boolean {
  const clean = normalizeEmail(email);
  return ALLOWLISTED_OPERATORS.some((u) => u.email === clean);
}

export function getAllowedOperator(
  email: string,
): { email: string; fullName: string; role: OperatorRole } | null {
  const clean = normalizeEmail(email);
  const found = ALLOWLISTED_OPERATORS.find((u) => u.email === clean);
  if (!found) return null;
  return { email: found.email, fullName: found.fullName, role: found.role };
}

export function verifyOperatorCredentials(
  email: string,
  password: string,
):
  | { ok: true; operator: { email: string; fullName: string; role: OperatorRole } }
  | { ok: false; status: 400 | 401 | 403; reason: 'missing_fields' | 'forbidden_email' | 'invalid_password'; error: string } {
  const cleanEmail = normalizeEmail(email);
  const cleanPassword = String(password ?? '').trim();

  if (!cleanEmail || !cleanPassword) {
    return {
      ok: false,
      status: 400,
      reason: 'missing_fields',
      error: 'Email va parolni kiriting.',
    };
  }

  const record = ALLOWLISTED_OPERATORS.find((u) => u.email === cleanEmail);
  if (!record) {
    return {
      ok: false,
      status: 403,
      reason: 'forbidden_email',
      error: ACCESS_DENIED_MESSAGE,
    };
  }

  if (cleanPassword.length > 128) {
    return {
      ok: false,
      status: 401,
      reason: 'invalid_password',
      error: 'Parol noto‘g‘ri.',
    };
  }

  const envOverride = (process.env[record.envOverrideVar] || '').trim();
  const candidateBuf = scryptDigest(cleanPassword, record.salt);
  const expectedBuf = envOverride
    ? scryptDigest(envOverride, record.salt)
    : Buffer.from(record.passwordHashHex, 'hex');

  const matches =
    candidateBuf.length === expectedBuf.length && timingSafeEqual(candidateBuf, expectedBuf);

  if (!matches) {
    return {
      ok: false,
      status: 401,
      reason: 'invalid_password',
      error: 'Parol noto‘g‘ri.',
    };
  }

  return {
    ok: true,
    operator: {
      email: record.email,
      fullName: record.fullName,
      role: record.role,
    },
  };
}

export async function verifyFirebaseIdTokenWithLookup(
  idToken: string,
  firebaseApiKey: string,
  fetchFn: typeof fetch = fetch,
): Promise<{
  ok: true;
  operator: { email: string; fullName: string; role: OperatorRole; firebaseUid: string };
} | {
  ok: false;
  status: 401 | 403;
  error: string;
}> {
  const cleanToken = String(idToken || '').trim();
  if (!cleanToken || !firebaseApiKey) {
    return { ok: false, status: 401, error: 'Firebase ID token topilmadi.' };
  }

  const res = await fetchFn(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: cleanToken }),
    },
  );

  if (!res.ok) {
    return { ok: false, status: 401, error: 'Firebase sessiyasini tasdiqlab bo‘lmadi.' };
  }

  const data = (await res.json()) as {
    users?: Array<{ localId?: string; email?: string; emailVerified?: boolean; displayName?: string }>;
  };
  const fbUser = data?.users?.[0];
  if (!fbUser?.email || !fbUser?.localId || fbUser.emailVerified !== true) {
    return { ok: false, status: 403, error: 'Tasdiqlangan email topilmadi. Ruxsat yo‘q.' };
  }

  const allowed = getAllowedOperator(fbUser.email);
  if (!allowed) {
    return { ok: false, status: 403, error: ACCESS_DENIED_MESSAGE };
  }

  return {
    ok: true,
    operator: {
      email: allowed.email,
      fullName: allowed.fullName,
      role: allowed.role,
      firebaseUid: fbUser.localId,
    },
  };
}

export function verifySitePin(candidate: string): boolean {
  const normalized = String(candidate ?? '').trim();
  if (!normalized || normalized.length > 64) {
    return false;
  }

  const configuredPin = (process.env.SITE_ACCESS_PIN || '').trim();
  if (configuredPin) {
    const salt = `env-${DEFAULT_PIN_SALT}`;
    const candidateBuf = scryptDigest(normalized, salt);
    const expectedBuf = scryptDigest(configuredPin, salt);
    return (
      candidateBuf.length === expectedBuf.length &&
      timingSafeEqual(candidateBuf, expectedBuf)
    );
  }

  const candidateBuf = scryptDigest(normalized, DEFAULT_PIN_SALT);
  const expectedBuf = Buffer.from(DEFAULT_PIN_HASH_HEX, 'hex');
  return (
    candidateBuf.length === expectedBuf.length &&
    timingSafeEqual(candidateBuf, expectedBuf)
  );
}

interface SiteSessionPayload {
  jti: string;
  iat: number;
  exp: number;
  email?: string;
  fullName?: string;
  role?: OperatorRole;
  authMethod?: 'password' | 'firebase_google';
  firebaseUid?: string;
}

function signPayload(encodedPayload: string): string {
  return createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(encodedPayload)
    .digest('base64url');
}

export function issueSiteSessionToken(
  ttlMs = DEFAULT_SESSION_TTL_MS,
  operator?: AuthenticatedOperator,
): {
  token: string;
  expiresAt: number;
} {
  const now = Date.now();
  const expiresAt = now + Math.max(1000, ttlMs);
  const jti = randomBytes(16).toString('hex');
  const payload: SiteSessionPayload = {
    jti,
    iat: now,
    exp: expiresAt,
    ...(operator
      ? {
          email: operator.email,
          fullName: operator.fullName,
          role: operator.role,
          authMethod: operator.authMethod,
          ...(operator.firebaseUid ? { firebaseUid: operator.firebaseUid } : {}),
        }
      : {}),
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(encodedPayload);
  pruneExpiredAuthState(now);
  activeSessions.set(jti, expiresAt);
  return {
    token: `${encodedPayload}.${sig}`,
    expiresAt,
  };
}

function parseVerifiedToken(token?: string | null): SiteSessionPayload | null {
  const raw = String(token || '').trim();
  const dotIdx = raw.indexOf('.');
  if (!raw || dotIdx <= 0 || dotIdx === raw.length - 1) {
    return null;
  }

  const encodedPayload = raw.slice(0, dotIdx);
  const providedSig = raw.slice(dotIdx + 1);
  const expectedSig = signPayload(encodedPayload);

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8'),
    ) as Partial<SiteSessionPayload>;
    if (
      !parsed ||
      typeof parsed.jti !== 'string' ||
      typeof parsed.exp !== 'number' ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    if (!activeSessions.has(parsed.jti)) {
      return null;
    }
    if (parsed.email && !isAllowedOperatorEmail(parsed.email)) {
      return null;
    }
    return {
      jti: parsed.jti,
      iat: typeof parsed.iat === 'number' ? parsed.iat : 0,
      exp: parsed.exp,
      ...(parsed.email ? { email: parsed.email } : {}),
      ...(parsed.fullName ? { fullName: parsed.fullName } : {}),
      ...(parsed.role ? { role: parsed.role } : {}),
      ...(parsed.authMethod ? { authMethod: parsed.authMethod } : {}),
      ...(parsed.firebaseUid ? { firebaseUid: parsed.firebaseUid } : {}),
    };
  } catch {
    return null;
  }
}

export function verifySiteSessionToken(token?: string | null): boolean {
  return parseVerifiedToken(token) !== null;
}

export function getVerifiedSessionUser(token?: string | null): AuthenticatedOperator | null {
  const parsed = parseVerifiedToken(token);
  if (!parsed || !parsed.email || !isAllowedOperatorEmail(parsed.email)) {
    return null;
  }
  const canonical = getAllowedOperator(parsed.email);
  if (!canonical) return null;
  return {
    email: canonical.email,
    fullName: parsed.fullName || canonical.fullName,
    role: canonical.role,
    authMethod: parsed.authMethod || 'password',
    ...(parsed.firebaseUid ? { firebaseUid: parsed.firebaseUid } : {}),
  };
}

export function revokeSiteSessionToken(token?: string | null): boolean {
  const parsed = parseVerifiedToken(token);
  if (!parsed) return false;
  return activeSessions.delete(parsed.jti);
}

export function extractBearerToken(authHeader?: string | null): string | null {
  const raw = String(authHeader || '').trim();
  if (!raw.toLowerCase().startsWith('bearer ')) {
    return null;
  }
  const token = raw.slice(7).trim();
  return token || null;
}

export function checkUnlockRateLimit(
  clientKey: string,
  now = Date.now(),
): { allowed: boolean; retryAfterSec: number } {
  const key = clientKey || 'unknown';
  const entry = failedAttempts.get(key);
  if (!entry || now >= entry.resetAt) {
    if (entry) failedAttempts.delete(key);
    return { allowed: true, retryAfterSec: 0 };
  }
  if (entry.count >= RATE_LIMIT_MAX_ATTEMPTS) {
    const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordUnlockFailure(clientKey: string, now = Date.now()): void {
  if (failedAttempts.size > 200) {
    pruneExpiredAuthState(now);
  }
  const key = clientKey || 'unknown';
  const existing = failedAttempts.get(key);
  if (!existing || now >= existing.resetAt) {
    failedAttempts.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return;
  }
  existing.count += 1;
}

export function clearUnlockFailures(clientKey: string): void {
  failedAttempts.delete(clientKey || 'unknown');
}
