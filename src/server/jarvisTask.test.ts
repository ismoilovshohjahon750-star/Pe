import assert from 'node:assert/strict';
import test from 'node:test';
import { createInitialRealAgentStatus } from '../desktop/bridge.ts';
import type { JarvisTaskStreamEvent } from '../desktop/taskTypes.ts';
import { classifyTaskDomain, createTaskManager, shouldRequireClarification } from './jarvisTask.ts';

test('shouldRequireClarification identifies vague website prompts vs detailed specifications and platform workflows', () => {
  assert.equal(shouldRequireClarification('men web site qil'), true);
  assert.equal(shouldRequireClarification('sayt yasab ber'), true);
  assert.equal(
    shouldRequireClarification(
      'Lazzat Restoran uchun to‘q rang (dark theme) landing sayt yarat, menyu bo‘limi, narxlar, buyurtma formasi va Node.js API port 3255 da ishlasin',
    ),
    false,
  );
  assert.equal(
    shouldRequireClarification(
      'aistudio.google.com saytida 4 haydagan bilan reelsflow nomli to‘liq SaaS ilova qil',
    ),
    false,
  );
  assert.equal(
    shouldRequireClarification('Desktopdagi barcha skrinshot fayllarni Screenshots papkasiga ko‘chir'),
    false,
  );
});

test('classifyTaskDomain distinguishes external web automation, local builds, and desktop operations', () => {
  assert.equal(
    classifyTaskDomain('aistudio.google.com saytida reelsflow nomli SaaS ilova yarat'),
    'web_automation',
  );
  assert.equal(classifyTaskDomain('Kafe uchun Node.js veb sayt yasab ber'), 'build_local');
  assert.equal(
    classifyTaskDomain('Desktopdagi barcha PDF fayllarni Hujjatlar papkasiga tartibla'),
    'desktop_ops',
  );
});

test('Autonomous task clarifies goal, builds in Node.js, enforces post-edit screenshot, self-corrects, and awaits approval on every change', async () => {
  let evalCallCount = 0;
  let roundCallCount = 0;
  let forcedScreenshotCount = 0;

  const manager = createTaskManager({
    hasKeys: () => true,
    getScreenEnv: () => ({
      target: 'linux',
      realStatus: createInitialRealAgentStatus(),
      activeFrame: null,
      screenW: 1280,
      screenH: 720,
      screenInfo: 'Debian GNU/Linux 12 X11 desktop (1280x720)',
    }),
    generateJson: async ({ systemInstruction }) => {
      if (systemInstruction.includes('aniqlashtiruvchi savollar')) {
        return {
          needsClarification: true,
          summary: 'Sayt turini aniqlashtiraylik, Janob.',
          questions: [
            {
              id: 'site_type',
              question: 'Qanday veb-sayt kerak?',
              options: ['Kafe sayti', 'Portfolio'],
            },
          ],
        } as never;
      }

      evalCallCount += 1;
      if (evalCallCount === 1) {
        return {
          passed: false,
          summary: 'Sarlavha kontrasti past, rangini yaxshilash kerak.',
          visualChecks: ['Server 200 OK berdi'],
          issuesFound: ['Hero sarlavha kontrastini oshirish kerak'],
        } as never;
      }

      return {
        passed: true,
        summary: 'Sayt brauzerda to‘liq va chiroyli aks etdi.',
        visualChecks: ['Navbar ko‘rinmoqda', 'Hero bo‘limi aniq'],
        issuesFound: [],
      } as never;
    },
    runAgentRound: async ({ onToolExecuted }) => {
      roundCallCount += 1;
      onToolExecuted?.({
        name: 'file_write',
        args: { path: '/root/Projects/cafe/server.mjs', content: '// node server' },
        result: { responsePayload: { ok: true, output: 'wrote' }, images: [] },
      });
      onToolExecuted?.({
        name: 'run_bash',
        args: { command: 'node /root/Projects/cafe/server.mjs', background: true },
        result: {
          responsePayload: { ok: true, output: 'Listening on http://127.0.0.1:3255' },
          images: [],
        },
      });
      onToolExecuted?.({
        name: 'browser_navigate',
        args: { url: 'http://127.0.0.1:3255/' },
        result: { responsePayload: { ok: true, output: 'Opened chromium' }, images: [] },
      });

      if (roundCallCount >= 2) {
        // Round 2 & revision take screenshot directly inside agent loop
        onToolExecuted?.({
          name: 'desktop_screenshot',
          args: {},
          result: {
            responsePayload: { ok: true, output: 'Captured' },
            images: [{ data: 'ROUND_SHOT_BASE64', mimeType: 'image/jpeg' }],
          },
        });
      }
      // Note: Round 1 deliberately omits desktop_screenshot to test mandatory post-edit proof guard!
      return {
        reply: `Raund #${roundCallCount} bajarildi va http://127.0.0.1:3255/ da ishga tushirildi.`,
        executedTools: ['file_write', 'run_bash', 'browser_navigate'],
      };
    },
    execTool: async (name) => {
      if (name === 'desktop_screenshot') {
        forcedScreenshotCount += 1;
        return {
          responsePayload: { ok: true, output: 'Captured screenshot' },
          images: [{ data: `FORCED_SHOT_${forcedScreenshotCount}`, mimeType: 'image/jpeg' }],
        };
      }
      return { responsePayload: { ok: true, output: 'ok' }, images: [] };
    },
  });

  // 1. Vague prompt triggers clarification
  const events1: JarvisTaskStreamEvent[] = [];
  const started = await manager.startTask('men web site qil', (ev) => events1.push(ev));
  assert.equal(started.phase, 'clarifying');
  assert.equal(started.questions.length, 1);
  assert.ok(events1.some((e) => e.type === 'clarification'));

  // 2. Submitting answers triggers autonomous loop:
  //    Round 1 omits screenshot -> proof guard captures FORCED_SHOT_1 -> eval fails ->
  //    Round 2 auto-fixes & captures ROUND_SHOT_BASE64 -> eval passes -> awaiting_approval!
  const afterClarify = await manager.respondTask(started.id, {
    action: 'answer_clarification',
    answers: { site_type: 'Kafe sayti' },
    notes: 'To‘q tema bo‘lsin',
  });

  assert.equal(roundCallCount, 2);
  assert.equal(forcedScreenshotCount, 1);
  assert.equal(afterClarify.phase, 'awaiting_approval');
  assert.equal(afterClarify.evaluation?.passed, true);
  assert.equal(afterClarify.latestScreenshot?.data, 'ROUND_SHOT_BASE64');
  assert.equal(afterClarify.previewUrl, 'http://127.0.0.1:3255/');
  assert.ok(afterClarify.filesChanged.includes('/root/Projects/cafe/server.mjs'));

  // 3. Reverify captures fresh screenshot and returns awaiting_approval
  const afterReverify = await manager.respondTask(started.id, { action: 'reverify' });
  assert.equal(afterReverify.phase, 'awaiting_approval');
  assert.equal(afterReverify.latestScreenshot?.data, 'FORCED_SHOT_2');

  // 4. Requesting a revision runs another code -> screenshot -> approval cycle
  const afterRevise = await manager.respondTask(started.id, {
    action: 'revise',
    feedback: 'Menyu narxlarini kattaroq qil',
  });
  assert.equal(roundCallCount, 3);
  assert.equal(afterRevise.phase, 'awaiting_approval');
  assert.equal(afterRevise.latestScreenshot?.data, 'ROUND_SHOT_BASE64');

  // 5. Final confirmation marks task completed
  const completed = await manager.respondTask(started.id, { action: 'approve' });
  assert.equal(completed.phase, 'completed');
});

test('Autonomous task does not stop when 503 UNAVAILABLE occurs during execution or screenshot evaluation', async () => {
  let agentCalls = 0;

  const manager = createTaskManager({
    hasKeys: () => true,
    sleepMs: async () => {},
    getScreenEnv: () => ({
      target: 'linux',
      realStatus: createInitialRealAgentStatus(),
      activeFrame: null,
      screenW: 1280,
      screenH: 720,
      screenInfo: 'Debian GNU/Linux 12 X11 desktop (1280x720)',
    }),
    generateJson: async ({ systemInstruction }) => {
      if (systemInstruction.includes('aniqlashtiruvchi savollar')) {
        return {
          needsClarification: false,
          summary: 'Tayyor.',
          questions: [],
        } as never;
      }
      throw Object.assign(
        new Error(
          '{"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.","status":"UNAVAILABLE"}}',
        ),
        { status: 503 },
      );
    },
    runAgentRound: async ({ onToolExecuted }) => {
      agentCalls += 1;
      if (agentCalls === 1) {
        onToolExecuted?.({
          name: 'file_write',
          args: { path: '/root/Projects/app/server.mjs', content: '// app' },
          result: { responsePayload: { ok: true, output: 'wrote' }, images: [] },
        });
        throw new Error(
          '{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}',
        );
      }
      onToolExecuted?.({
        name: 'run_bash',
        args: { command: 'node /root/Projects/app/server.mjs', background: true },
        result: { responsePayload: { ok: true, output: 'http://127.0.0.1:3260' }, images: [] },
      });
      onToolExecuted?.({
        name: 'desktop_screenshot',
        args: {},
        result: {
          responsePayload: { ok: true, output: 'Captured' },
          images: [{ data: 'SHOT_AFTER_503_RECOVERY', mimeType: 'image/jpeg' }],
        },
      });
      return {
        reply: 'Sayt tayyor va http://127.0.0.1:3260 da ishga tushirildi.',
        executedTools: ['file_write', 'run_bash', 'desktop_screenshot'],
      };
    },
    execTool: async () => ({
      responsePayload: { ok: true, output: 'ok' },
      images: [{ data: 'SHOT_AFTER_503_RECOVERY', mimeType: 'image/jpeg' }],
    }),
  });

  const result = await manager.startTask(
    'Lazzat Restoran uchun to‘q rang (dark theme) landing sayt yarat, menyu bo‘limi, narxlar, buyurtma formasi va Node.js API port 3260 da ishlasin',
  );

  assert.equal(agentCalls, 2);
  assert.equal(result.phase, 'awaiting_approval');
  assert.equal(result.latestScreenshot?.data, 'SHOT_AFTER_503_RECOVERY');
  assert.ok(result.timeline.some((t) => t.text.includes('503')));
});

test('Universal Task Mode drives external web automation (aistudio.google.com SaaS) across multiple autonomous refinement rounds on Real PC', async () => {
  let roundCount = 0;
  let evalCount = 0;
  let capturedSystemPrompt = '';

  const manager = createTaskManager({
    hasKeys: () => true,
    getScreenEnv: () => ({
      target: 'real-win10',
      realStatus: {
        ...createInitialRealAgentStatus(),
        connected: true,
        hostname: 'USER-PC',
        username: 'Shohjahon',
        screenWidth: 1920,
        screenHeight: 1080,
      },
      activeFrame: null,
      screenW: 1920,
      screenH: 1080,
      screenInfo: 'Real Windows 10 Pro PC (USER-PC)',
    }),
    generateJson: async ({ systemInstruction }) => {
      if (systemInstruction.includes('aniqlashtiruvchi savollar')) {
        return {
          needsClarification: false,
          summary: 'Topshiriq aniq.',
          questions: [],
          planTitles: [
            'AI Studio platformasini ochish',
            'ReelsFlow SaaS talablarini kiritish',
            'Yaratilishini kutish va tekshirish',
            'SaaS darajasiga olib chiqish',
          ],
        } as never;
      }
      evalCount += 1;
      if (evalCount === 1) {
        return {
          passed: false,
          summary: 'AI Studio hali MVP holatida, auth va billing yo‘q.',
          visualChecks: ['aistudio.google.com ochilgan'],
          issuesFound: ['ReelsFlow ga foydalanuvchi kabineti, DB va SaaS tariflar qo‘shing'],
        } as never;
      }
      return {
        passed: true,
        summary: 'ReelsFlow to‘liq SaaS ilovasi AI Studio previewda ishlamoqda.',
        visualChecks: ['Dashboard va loyiha preview tayyor'],
        issuesFound: [],
      } as never;
    },
    runAgentRound: async ({ systemInstruction, onToolExecuted }) => {
      roundCount += 1;
      capturedSystemPrompt = systemInstruction;
      onToolExecuted?.({
        name: 'browser_navigate',
        args: { url: 'https://aistudio.google.com' },
        result: {
          responsePayload: { ok: true, output: 'Opened browser' },
          images: [],
        },
      });
      onToolExecuted?.({
        name: 'desktop_type',
        args: { text: 'Build ReelsFlow full SaaS platform', enter: true },
        result: {
          responsePayload: { ok: true, output: 'Typed' },
          images: [{ data: `REELSFLOW_SHOT_R${roundCount}`, mimeType: 'image/jpeg' }],
        },
      });
      return {
        reply: `ReelsFlow SaaS raund #${roundCount} bajarildi.`,
        executedTools: ['browser_navigate', 'desktop_type'],
      };
    },
    execTool: async () => ({
      responsePayload: { ok: true, output: 'ok' },
      images: [{ data: 'FALLBACK_SHOT', mimeType: 'image/jpeg' }],
    }),
  });

  const state = await manager.startTask(
    'aistudio.google.com saytida Gemini 4 bilan reelsflow nomli video SaaS ilova yaratib to‘liq darajagacha olib chiq',
  );

  assert.equal(roundCount, 2);
  assert.equal(state.phase, 'awaiting_approval');
  assert.equal(state.filesChanged.length, 0);
  assert.equal(state.previewUrl, 'https://aistudio.google.com');
  assert.equal(state.latestScreenshot?.data, 'REELSFLOW_SHOT_R2');
  assert.ok(capturedSystemPrompt.includes('TASHQI PLATFORMADA'));
  assert.ok(capturedSystemPrompt.includes('browser_navigate'));
});

test('Autonomous task surfaces failed tool errors to QA evaluator and next refinement round', async () => {
  let evalPromptSeen = '';
  let secondRoundPromptSeen = '';
  let roundCount = 0;

  const manager = createTaskManager({
    hasKeys: () => true,
    getScreenEnv: () => ({
      target: 'linux',
      realStatus: createInitialRealAgentStatus(),
      activeFrame: null,
      screenW: 1280,
      screenH: 720,
      screenInfo: 'Debian GNU/Linux 12 X11 desktop (1280x720)',
    }),
    generateJson: async ({ systemInstruction, prompt }) => {
      if (systemInstruction.includes('aniqlashtiruvchi savollar')) {
        return { needsClarification: false, summary: 'Tayyor.', questions: [] } as never;
      }
      if (roundCount === 1) {
        evalPromptSeen = prompt;
        return {
          passed: false,
          summary: 'Buyruq xatolik berdi, qayta bajarish kerak.',
          issuesFound: ['Port bandligi sababli server ishga tushmadi'],
        } as never;
      }
      return {
        passed: true,
        summary: 'Xatolik tuzatildi va server ishga tushdi.',
        issuesFound: [],
      } as never;
    },
    runAgentRound: async ({ prompt, systemInstruction, onToolExecuted }) => {
      roundCount += 1;
      assert.ok(systemInstruction.includes('ANIQLIK VA TEKSHIRUV PROTOKOLI'));
      if (roundCount === 1) {
        onToolExecuted?.({
          name: 'run_bash',
          args: { command: 'node server.mjs' },
          result: { responsePayload: { ok: false, output: 'EADDRINUSE: port 3000' }, images: [] },
        });
      } else {
        secondRoundPromptSeen = prompt;
        onToolExecuted?.({
          name: 'desktop_screenshot',
          args: {},
          result: {
            responsePayload: { ok: true, output: 'Captured' },
            images: [{ data: 'FIXED_SHOT', mimeType: 'image/jpeg' }],
          },
        });
      }
      return { reply: `Round ${roundCount}`, executedTools: ['run_bash'] };
    },
    execTool: async () => ({
      responsePayload: { ok: true, output: 'Captured' },
      images: [{ data: 'ROUND1_SHOT', mimeType: 'image/jpeg' }],
    }),
  });

  const finalState = await manager.startTask(
    'Desktopdagi server.mjs skriptini ishga tushir va ishlayotganini tekshir',
  );

  assert.equal(roundCount, 2);
  assert.ok(evalPromptSeen.includes('EADDRINUSE: port 3000'));
  assert.ok(secondRoundPromptSeen.includes('EADDRINUSE: port 3000'));
  assert.equal(finalState.phase, 'awaiting_approval');
});

