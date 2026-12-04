import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACCESS_DENIED_MESSAGE,
  ALLOWED_OPERATOR_EMAILS,
  checkUnlockRateLimit,
  clearUnlockFailures,
  extractBearerToken,
  getVerifiedSessionUser,
  isAllowedOperatorEmail,
  issueSiteSessionToken,
  recordUnlockFailure,
  revokeSiteSessionToken,
  verifyFirebaseIdTokenWithLookup,
  verifyOperatorCredentials,
  verifySitePin,
  verifySiteSessionToken,
} from './siteAuth.ts';
import {
  deleteUserNote,
  getUserPersonalization,
  saveUserPersonalization,
  upsertUserNote,
} from './userProfileStore.ts';

test('verifySitePin accepts configured access PIN and rejects wrong inputs', () => {
  const prev = process.env.SITE_ACCESS_PIN;
  delete process.env.SITE_ACCESS_PIN;
  try {
    assert.equal(verifySitePin('1264'), true);
    assert.equal(verifySitePin(' 1264 '), true);
    assert.equal(verifySitePin('0000'), false);
    assert.equal(verifySitePin('126'), false);
    assert.equal(verifySitePin('12645'), false);
    assert.equal(verifySitePin(''), false);

    process.env.SITE_ACCESS_PIN = '9876';
    assert.equal(verifySitePin('9876'), true);
    assert.equal(verifySitePin('1264'), false);
  } finally {
    if (prev === undefined) {
      delete process.env.SITE_ACCESS_PIN;
    } else {
      process.env.SITE_ACCESS_PIN = prev;
    }
  }
});

test('verifyOperatorCredentials allows ONLY the two allowlisted emails with valid passwords', () => {
  assert.deepEqual(ALLOWED_OPERATOR_EMAILS, [
    'husniddinbohodirov22@gmail.com',
    'ismoilovshohjahon750@gmail.com',
  ]);
  assert.equal(isAllowedOperatorEmail('husniddinbohodirov22@gmail.com'), true);
  assert.equal(isAllowedOperatorEmail('ISMOILOVSHOHJAHON750@gmail.com'), true);
  assert.equal(isAllowedOperatorEmail('intruder@gmail.com'), false);

  const husniddinOk = verifyOperatorCredentials(
    'HusniddinBohodirov22@gmail.com',
    'Husniddin_0097',
  );
  assert.equal(husniddinOk.ok, true);
  if (husniddinOk.ok) {
    assert.equal(husniddinOk.operator.email, 'husniddinbohodirov22@gmail.com');
    assert.equal(husniddinOk.operator.fullName, 'Bahodirov Husniddin');
  }

  const shohjahonOk = verifyOperatorCredentials(
    'ismoilovshohjahon750@gmail.com',
    '1264',
  );
  assert.equal(shohjahonOk.ok, true);
  if (shohjahonOk.ok) {
    assert.equal(shohjahonOk.operator.email, 'ismoilovshohjahon750@gmail.com');
    assert.equal(shohjahonOk.operator.fullName, 'Ismoilov Shohjahon');
    assert.equal(shohjahonOk.operator.role, 'owner');
  }

  const wrongPass = verifyOperatorCredentials('ismoilovshohjahon750@gmail.com', '0000');
  assert.equal(wrongPass.ok, false);
  if (!wrongPass.ok) {
    assert.equal(wrongPass.status, 401);
    assert.equal(wrongPass.reason, 'invalid_password');
  }

  const intruder = verifyOperatorCredentials('otheruser@gmail.com', '1264');
  assert.equal(intruder.ok, false);
  if (!intruder.ok) {
    assert.equal(intruder.status, 403);
    assert.equal(intruder.reason, 'forbidden_email');
    assert.equal(intruder.error, ACCESS_DENIED_MESSAGE);
    assert.ok(intruder.error.includes('Ruxsat yo‘q'));
  }
});

test('verifyFirebaseIdTokenWithLookup admits allowlisted verified emails and rejects outsiders with 403', async () => {
  const allowedMockFetch = (async () =>
    new Response(
      JSON.stringify({
        users: [
          {
            localId: 'uid-husniddin',
            email: 'husniddinbohodirov22@gmail.com',
            emailVerified: true,
          },
        ],
      }),
      { status: 200 },
    )) as unknown as typeof fetch;

  const okRes = await verifyFirebaseIdTokenWithLookup('fake-token', 'fake-api-key', allowedMockFetch);
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.operator.email, 'husniddinbohodirov22@gmail.com');
    assert.equal(okRes.operator.firebaseUid, 'uid-husniddin');
  }

  const outsiderMockFetch = (async () =>
    new Response(
      JSON.stringify({
        users: [
          {
            localId: 'uid-stranger',
            email: 'stranger@gmail.com',
            emailVerified: true,
          },
        ],
      }),
      { status: 200 },
    )) as unknown as typeof fetch;

  const deniedRes = await verifyFirebaseIdTokenWithLookup(
    'fake-token',
    'fake-api-key',
    outsiderMockFetch,
  );
  assert.equal(deniedRes.ok, false);
  if (!deniedRes.ok) {
    assert.equal(deniedRes.status, 403);
    assert.ok(deniedRes.error.includes('Ruxsat yo‘q'));
  }

  const unverifiedMockFetch = (async () =>
    new Response(
      JSON.stringify({
        users: [
          {
            localId: 'uid-shohjahon',
            email: 'ismoilovshohjahon750@gmail.com',
            emailVerified: false,
          },
        ],
      }),
      { status: 200 },
    )) as unknown as typeof fetch;

  const unverifiedRes = await verifyFirebaseIdTokenWithLookup(
    'fake-token',
    'fake-api-key',
    unverifiedMockFetch,
  );
  assert.equal(unverifiedRes.ok, false);
  if (!unverifiedRes.ok) {
    assert.equal(unverifiedRes.status, 403);
  }
});

test('issueSiteSessionToken, verifySiteSessionToken, getVerifiedSessionUser, and revokeSiteSessionToken enforce valid sessions', () => {
  const { token, expiresAt } = issueSiteSessionToken(60_000, {
    email: 'ismoilovshohjahon750@gmail.com',
    fullName: 'Ismoilov Shohjahon',
    role: 'owner',
    authMethod: 'password',
  });
  assert.ok(expiresAt > Date.now());
  assert.equal(verifySiteSessionToken(token), true);
  const verifiedUser = getVerifiedSessionUser(token);
  assert.equal(verifiedUser?.email, 'ismoilovshohjahon750@gmail.com');
  assert.equal(verifiedUser?.fullName, 'Ismoilov Shohjahon');

  assert.equal(verifySiteSessionToken(`${token}tampered`), false);
  assert.equal(verifySiteSessionToken('invalid'), false);
  assert.equal(verifySiteSessionToken(''), false);

  assert.equal(extractBearerToken(`Bearer ${token}`), token);
  assert.equal(extractBearerToken('Basic abc'), null);

  assert.equal(revokeSiteSessionToken(token), true);
  assert.equal(verifySiteSessionToken(token), false);
  assert.equal(getVerifiedSessionUser(token), null);
});

test('userProfileStore isolates personalization per allowed operator and rejects non-allowlisted emails', () => {
  assert.throws(() => getUserPersonalization('nobody@gmail.com'), /Ruxsat yo‘q/);

  const before = getUserPersonalization('husniddinbohodirov22@gmail.com');
  const updated = saveUserPersonalization('husniddinbohodirov22@gmail.com', {
    responseTone: 'technical',
    themeAccent: 'emerald',
  });
  assert.equal(updated.responseTone, 'technical');
  assert.equal(updated.themeAccent, 'emerald');

  const notes = upsertUserNote('husniddinbohodirov22@gmail.com', {
    id: 'test-note-1',
    title: 'Test shablon',
    content: 'Terminalni och',
    category: 'command',
    pinned: true,
  });
  assert.ok(notes.some((n) => n.id === 'test-note-1'));

  const afterDel = deleteUserNote('husniddinbohodirov22@gmail.com', 'test-note-1');
  assert.equal(
    afterDel.some((n) => n.id === 'test-note-1'),
    false,
  );

  // Restore initial tone/accent
  saveUserPersonalization('husniddinbohodirov22@gmail.com', {
    responseTone: before.settings.responseTone,
    themeAccent: before.settings.themeAccent,
  });
});

test('unlock rate limiter throttles after repeated failed attempts and clears on success', () => {
  const key = 'test-client-1';
  clearUnlockFailures(key);
  const start = 1_000_000;

  for (let i = 0; i < 8; i += 1) {
    assert.equal(checkUnlockRateLimit(key, start + i * 100).allowed, true);
    recordUnlockFailure(key, start + i * 100);
  }

  const blocked = checkUnlockRateLimit(key, start + 1000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);

  clearUnlockFailures(key);
  assert.equal(checkUnlockRateLimit(key, start + 1000).allowed, true);
});
