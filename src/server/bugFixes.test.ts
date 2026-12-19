import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { mergeEnvWithProviderKeys } from './settingsManager.ts';
import { realWin10Bridge } from './realWin10Bridge.ts';
import { checkUnlockRateLimit, recordUnlockFailure } from './siteAuth.ts';

test('mergeEnvWithProviderKeys preserves unrelated env vars, sanitizes values, and clears removed keys', () => {
  const existing = [
    '# Core secrets',
    'SITE_AUTH_SECRET="super-secret-value"',
    'OPERATOR_SHOHJAHON_PASSWORD="my-password"',
    'DATABASE_URL="postgres://user:pass@localhost/db"',
    'GEMINI_API_KEY="old-gemini-key"',
    'GEMINI_API_KEYS="old-gemini-key,old-gemini-key-2"',
    'GEMINI_API_KEY_1="old-gemini-key"',
    'GROQ_API_KEY="old-groq-key"',
    'OPENROUTER_API_KEY_1="old-openrouter-key"',
  ].join('\n');

  const merged = mergeEnvWithProviderKeys(existing, {
    geminiKeys: ['AIzaTestKey123456\nINJECTED=1', 'AIzaTestKey123456', 'AIzaTestKey123456', 'AIzaSecondKey7890"'],
    groqKeys: [],
    openRouterKeys: ['sk-or-valid-key-12345'],
  });

  assert.match(merged.content, /^# Core secrets$/m);
  assert.match(merged.content, /^SITE_AUTH_SECRET="super-secret-value"$/m);
  assert.match(merged.content, /^OPERATOR_SHOHJAHON_PASSWORD="my-password"$/m);
  assert.match(merged.content, /^DATABASE_URL="postgres:\/\/user:pass@localhost\/db"$/m);

  // Old/cleared keys are gone
  assert.doesNotMatch(merged.content, /old-gemini-key/);
  assert.doesNotMatch(merged.content, /GROQ_API_KEY/);
  assert.doesNotMatch(merged.content, /old-openrouter-key/);

  // No injected standalone env var line created
  assert.doesNotMatch(merged.content, /^INJECTED=/m);

  // New keys are sanitized and deduplicated
  assert.deepEqual(merged.gemini, [
    'AIzaTestKey123456INJECTED=1',
    'AIzaTestKey123456',
    'AIzaSecondKey7890',
  ]);
  assert.equal(merged.groq.length, 0);
  assert.deepEqual(merged.openRouter, ['sk-or-valid-key-12345']);
  assert.match(merged.content, /^GEMINI_API_KEY="AIzaTestKey123456INJECTED=1"$/m);
  assert.match(merged.content, /^OPENROUTER_API_KEY_1="sk-or-valid-key-12345"$/m);
});

test('realWin10Bridge handles socket errors and send failures cleanly without crashing', async () => {
  class FakeSocket extends EventEmitter {
    readyState = 1;
    sendThrows = false;
    send() {
      if (this.sendThrows) {
        throw new Error('Socket broken');
      }
    }
    close() {
      this.readyState = 3;
      this.emit('close');
    }
    terminate() {
      this.readyState = 3;
    }
  }

  const fake = new FakeSocket();
  realWin10Bridge.attachAgent(fake as never);

  // Emitting an error event must not throw unhandled
  assert.doesNotThrow(() => {
    fake.emit('error', new Error('Transient network reset'));
  });

  // Synchronous send throw rejects cleanly
  fake.sendThrows = true;
  await assert.rejects(
    () => realWin10Bridge.executeOnAgent('desktop_screenshot', {}),
    /Socket broken/,
  );

  // Non-OPEN socket rejects cleanly
  fake.readyState = 3;
  await assert.rejects(
    () => realWin10Bridge.executeOnAgent('desktop_screenshot', {}),
    /not connected/,
  );

  await realWin10Bridge.disconnectAgent();
  realWin10Bridge.allowReconnect();
});

test('siteAuth rate limiter expires old windows cleanly', () => {
  const key = `test-client-${Date.now()}`;
  const t0 = 1_000_000;
  for (let i = 0; i < 8; i += 1) {
    recordUnlockFailure(key, t0);
  }
  const blocked = checkUnlockRateLimit(key, t0 + 1000);
  assert.equal(blocked.allowed, false);

  const afterWindow = checkUnlockRateLimit(key, t0 + 61_000);
  assert.equal(afterWindow.allowed, true);
});
