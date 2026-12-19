import assert from 'node:assert/strict';
import test from 'node:test';
import { getMcpToolManifest } from './mcp.ts';
import { sharedKeyPool } from './aiProviders.ts';
import {
  buildGeminiContents,
  buildJarvisSystemInstruction,
  buildJarvisToolDeclarations,
  extractJarvisReplyText,
  formatGeminiError,
  generateGeminiWithKeyRotation,
  guardEmptyExecutionReply,
  isGeminiLocationTemporarilyBlocked,
  isLikelyActionRequest,
  looksLikeCompletedClaim,
  normalizeAudioMimeType,
  normalizeDesktopToolArgs,
  pruneOldScreenshots,
  resetGeminiLocationBlock,
  runJarvisChat,
  scaleNormalizedPoint,
  stripBase64DataUrl,
  synthesizeJarvisSpeech,
  transcribeJarvisAudio,
} from './jarvis.ts';

test('J.A.R.V.I.S. exposes every MCP tool with matching schema declarations', () => {
  const mcpTools = getMcpToolManifest();
  const jarvisTools = buildJarvisToolDeclarations();

  assert.equal(jarvisTools.length, mcpTools.length);
  const jarvisNames = jarvisTools.map((t) => t.name);
  for (const mcpTool of mcpTools) {
    assert.ok(jarvisNames.includes(mcpTool.name), `Missing MCP tool in J.A.R.V.I.S.: ${mcpTool.name}`);
  }
  assert.ok(jarvisNames.includes('desktop_drag'));
  assert.ok(jarvisNames.includes('desktop_scroll'));
  assert.ok(jarvisNames.includes('window_list'));
  assert.ok(jarvisNames.includes('window_control'));
  assert.ok(jarvisNames.includes('run_bash'));
  assert.ok(jarvisNames.includes('file_write'));
  assert.ok(jarvisNames.includes('wait'));

  for (const toolName of ['desktop_screenshot', 'desktop_click', 'open_app', 'run_bash']) {
    const decl = jarvisTools.find((t) => t.name === toolName);
    assert.ok(decl?.parameters?.properties?.device, `Expected "device" param on ${toolName}`);
  }
  for (const cogTool of ['web_search', 'self_train', 'knowledge_search', 'knowledge_save', 'psych_profile_update']) {
    assert.ok(jarvisNames.includes(cogTool), `Missing cognitive MCP tool: ${cogTool}`);
  }
  const knowledgeSaveDecl = jarvisTools.find((t) => t.name === 'knowledge_save');
  assert.ok(knowledgeSaveDecl?.parameters?.properties?.tags?.items, 'Expected array items schema on tags');
});

test('buildGeminiContents normalizes alternating turns and avoids duplicating current user message', () => {
  const contents = buildGeminiContents(
    [
      { role: 'assistant', text: 'Should be dropped when leading' },
      { role: 'user', text: 'Salom' },
      { role: 'assistant', text: 'Salom! Yordam berishga tayyorman.' },
      { role: 'user', text: 'Terminal och' },
    ],
    'Terminal och',
    { data: 'data:image/jpeg;base64,ABC123', mimeType: 'image/jpeg' },
  );

  assert.equal(contents.length, 3);
  assert.equal(contents[0].role, 'user');
  assert.equal(contents[1].role, 'model');
  assert.equal(contents[2].role, 'user');
  assert.equal(contents[2].parts?.[0]?.text, 'Terminal och');
  assert.equal(contents[2].parts?.[1]?.inlineData?.data, 'ABC123');
});

test('pruneOldScreenshots retains only the most recent screenshot to avoid 504 payload bloat', () => {
  const pruned = pruneOldScreenshots(
    [
      { role: 'user', parts: [{ text: 'Step 1' }, { inlineData: { mimeType: 'image/jpeg', data: 'IMG1' } }] },
      { role: 'user', parts: [{ text: 'Step 2' }, { inlineData: { mimeType: 'image/jpeg', data: 'IMG2' } }] },
    ],
    1,
  );
  assert.equal(pruned[0].parts?.[1]?.inlineData, undefined);
  assert.ok(pruned[0].parts?.[1]?.text?.includes('o‘tkazildi'));
  assert.equal(pruned[1].parts?.[1]?.inlineData?.data, 'IMG2');
});

test('scaleNormalizedPoint converts 0..1000 Gemini coordinates to screen pixel coordinates', () => {
  assert.deepEqual(scaleNormalizedPoint(500, 500, 1280, 720), { x: 640, y: 360 });
  assert.deepEqual(scaleNormalizedPoint(430, 555, 1280, 720), { x: 550, y: 400 });
  assert.deepEqual(scaleNormalizedPoint(1000, 1000, 1920, 1080), { x: 1919, y: 1079 });
});

test('stripBase64DataUrl strips data URI headers cleanly', () => {
  assert.equal(stripBase64DataUrl('data:image/png;base64,XYZ'), 'XYZ');
  assert.equal(stripBase64DataUrl('RAWBASE64'), 'RAWBASE64');
});

test('formatGeminiError maps missing key and upstream status codes accurately', () => {
  assert.equal(formatGeminiError(new Error('GEMINI_API_KEY sozlanmagan')).status, 503);
  assert.equal(formatGeminiError({ status: 403, message: 'PERMISSION_DENIED' }).status, 403);
  assert.equal(formatGeminiError({ status: 429, message: 'RESOURCE_EXHAUSTED' }).status, 429);
  assert.equal(formatGeminiError({ status: 404, message: 'NOT_FOUND' }).status, 404);
  const unavailable = formatGeminiError(
    new Error('{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}'),
  );
  assert.equal(unavailable.status, 503);
  assert.ok(!unavailable.message.startsWith('{'));
  assert.equal(formatGeminiError(new Error('This operation was aborted')).status, 504);
});

test('extractJarvisReplyText excludes thought parts and stray leading punctuation', () => {
  const cleaned = extractJarvisReplyText(
    [
      { thought: true, text: 'Internal thinking...' },
      { text: 'thought\nTerminal terminali muvaffaqiyatli ochildi.' },
      { text: ', terminal ochildi.' },
    ],
    'fallback',
  );
  assert.equal(cleaned, 'terminal ochildi.');
});

test('buildJarvisSystemInstruction credits shoh_tech and includes psychological analyst, adaptation, self-training, and RAG rules', () => {
  const prompt = buildJarvisSystemInstruction('Debian GNU/Linux 12 X11 desktop (1280x720)');
  assert.ok(prompt.includes('shoh_tech'));
  assert.ok(prompt.includes('Toni Stark EMAS'));
  assert.ok(prompt.includes('Janob'));
  assert.ok(prompt.includes('1280x720'));
  assert.ok(prompt.includes('Psixologik tahlilchi'));
  assert.ok(prompt.includes('Dinamik Moslashuv'));
  assert.ok(prompt.includes('self_train'));
  assert.ok(prompt.includes('knowledge_search'));
});

test('normalizeAudioMimeType strips codecs parameters cleanly', () => {
  assert.equal(normalizeAudioMimeType('audio/webm;codecs=opus'), 'audio/webm');
  assert.equal(normalizeAudioMimeType('AUDIO/MP4; codecs=mp4a.40.2'), 'audio/mp4');
  assert.equal(normalizeAudioMimeType(''), 'audio/webm');
});

test('isLikelyActionRequest and looksLikeCompletedClaim accurately detect commands, self-training, and false claims', () => {
  assert.equal(isLikelyActionRequest('Terminalni och va ls yoz'), true);
  assert.equal(isLikelyActionRequest('Kompyuter qulfini och'), true);
  assert.equal(isLikelyActionRequest("O'zingni o'qit: PostgreSQL sharding haqida"), true);
  assert.equal(isLikelyActionRequest('Bilimingni oshir: Kubernetes'), true);
  assert.equal(isLikelyActionRequest('Salom'), false);
  assert.equal(isLikelyActionRequest('Seni kim yaratgan?'), false);

  assert.equal(looksLikeCompletedClaim('Bajarildi, Janob!'), true);
  assert.equal(looksLikeCompletedClaim('Terminal muvaffaqiyatli ochildi.'), true);
  assert.equal(looksLikeCompletedClaim('Salom, Janob. Sizga qanday yordam beray?'), false);
});

test('guardEmptyExecutionReply prevents hallucinated Bajarildi when no tools ran or all tools failed', () => {
  const blockedZeroTools = guardEmptyExecutionReply('Bajarildi, Janob!', [], 'Chrome och');
  assert.ok(!blockedZeroTools.includes('Bajarildi, Janob'));
  assert.ok(blockedZeroTools.includes('bajarilmadi'));

  const blockedAllFailed = guardEmptyExecutionReply(
    'Bajarildi, Janob.',
    [{ name: 'desktop_click', ok: false, error: 'Kompyuter qulflangan (Win+L)' }],
    'tugmani bos',
  );
  assert.ok(blockedAllFailed.includes('bajarilmadi'));
  assert.ok(blockedAllFailed.includes('Win+L'));

  assert.equal(
    guardEmptyExecutionReply(
      'Terminal ochildi, Janob.',
      [{ name: 'open_app', ok: true }],
      'Terminal och',
    ),
    'Terminal ochildi, Janob.',
  );

  assert.equal(
    guardEmptyExecutionReply(
      'Meni shoh_tech yaratgan, Janob.',
      [],
      'Seni kim yaratgan?',
    ),
    'Meni shoh_tech yaratgan, Janob.',
  );

  assert.equal(extractJarvisReplyText([], '', false), '');
});

test('formatGeminiError explains User location is not supported clearly with Render US region and fallback hints', () => {
  const geoJson = formatGeminiError(
    Object.assign(
      new Error(
        '{"error":{"code":400,"message":"User location is not supported for the API use.","status":"FAILED_PRECONDITION"}}',
      ),
      { status: 400 },
    ),
  );
  assert.equal(geoJson.status, 400);
  assert.ok(geoJson.message.includes('User location is not supported'));
  assert.ok(geoJson.message.includes('Oregon'));
  assert.ok(geoJson.message.includes('Groq'));
  assert.ok(geoJson.message.includes('OpenRouter'));

  const geoPlain = formatGeminiError({
    status: 400,
    message: 'User location is not supported for the API use.',
  });
  assert.equal(geoPlain.status, 400);
  assert.ok(geoPlain.message.includes('qo‘llab-quvvatlanmaydi'));
});

test('runJarvisChat, transcribeJarvisAudio, and synthesizeJarvisSpeech failover to Groq when Gemini blocks location', async () => {
  const origFetch = globalThis.fetch;
  const origGemini = process.env.GEMINI_API_KEY;
  const origGeminiPlural = process.env.GEMINI_API_KEYS;
  const origGroq = process.env.GROQ_API_KEY;
  const origOpenRouter = process.env.OPENROUTER_API_KEY;

  sharedKeyPool.clear();
  resetGeminiLocationBlock();
  process.env.GEMINI_API_KEY = 'AIzaTestLocationBlockedKey123456';
  delete process.env.GEMINI_API_KEYS;
  process.env.GROQ_API_KEY = 'gsk_test_fallback_key_123456';
  delete process.env.OPENROUTER_API_KEY;

  let geminiCalls = 0;
  let groqChatCalls = 0;
  let groqSttCalls = 0;
  let groqTtsCalls = 0;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url.includes('generativelanguage.googleapis.com')) {
      geminiCalls += 1;
      return new Response(
        JSON.stringify({
          error: {
            code: 400,
            message: 'User location is not supported for the API use.',
            status: 'FAILED_PRECONDITION',
          },
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url === 'https://api.groq.com/openai/v1/chat/completions') {
      groqChatCalls += 1;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Salom, Janob! Zaxira tizim orqali ishlayapman.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url === 'https://api.groq.com/openai/v1/audio/transcriptions') {
      groqSttCalls += 1;
      return new Response(JSON.stringify({ text: 'Salom Jarvis' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url === 'https://api.groq.com/openai/v1/audio/speech') {
      groqTtsCalls += 1;
      return new Response(new Uint8Array(64), {
        status: 200,
        headers: { 'Content-Type': 'audio/wav' },
      });
    }

    throw new Error(`Unexpected fetch URL in test: ${url}`);
  }) as typeof fetch;

  try {
    const chatRes = await runJarvisChat('Salom', []);
    assert.equal(chatRes.reply, 'Salom, Janob! Zaxira tizim orqali ishlayapman.');
    assert.equal(geminiCalls, 1);
    assert.equal(groqChatCalls, 1);
    assert.equal(isGeminiLocationTemporarilyBlocked(), true);

    // Subsequent STT and TTS should immediately route to Groq without hitting blocked Gemini again
    const sttRes = await transcribeJarvisAudio('AAAA', 'audio/wav');
    assert.equal(sttRes, 'Salom Jarvis');
    assert.equal(groqSttCalls, 1);

    const ttsRes = await synthesizeJarvisSpeech('Salom, Janob');
    assert.equal(ttsRes.mimeType, 'audio/wav');
    assert.ok(ttsRes.audioBase64.length > 0);
    assert.equal(groqTtsCalls, 1);
    assert.equal(geminiCalls, 1);
  } finally {
    globalThis.fetch = origFetch;
    sharedKeyPool.clear();
    resetGeminiLocationBlock();
    if (origGemini !== undefined) process.env.GEMINI_API_KEY = origGemini;
    else delete process.env.GEMINI_API_KEY;
    if (origGeminiPlural !== undefined) process.env.GEMINI_API_KEYS = origGeminiPlural;
    else delete process.env.GEMINI_API_KEYS;
    if (origGroq !== undefined) process.env.GROQ_API_KEY = origGroq;
    else delete process.env.GROQ_API_KEY;
    if (origOpenRouter !== undefined) process.env.OPENROUTER_API_KEY = origOpenRouter;
    else delete process.env.OPENROUTER_API_KEY;
  }
});

test('generateGeminiWithKeyRotation retries 503 UNAVAILABLE spikes with backoff and recovers', async () => {
  const origFetch = globalThis.fetch;
  const origGemini = process.env.GEMINI_API_KEY;
  const origGroq = process.env.GROQ_API_KEY;
  const origOpenRouter = process.env.OPENROUTER_API_KEY;

  sharedKeyPool.clear();
  resetGeminiLocationBlock();
  process.env.GEMINI_API_KEY = 'AIzaTestTransient503Key123456';
  delete process.env.GROQ_API_KEY;
  delete process.env.OPENROUTER_API_KEY;

  let attempts = 0;
  globalThis.fetch = (async () => {
    attempts += 1;
    if (attempts <= 2) {
      return new Response(
        JSON.stringify({
          error: {
            code: 503,
            message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.',
            status: 'UNAVAILABLE',
          },
        }),
        { status: 503, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: 'Qayta urinib javob berdim!' }] } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  const notices: string[] = [];
  try {
    const res = await generateGeminiWithKeyRotation({
      contents: [{ role: 'user', parts: [{ text: 'Salom' }] }],
      systemInstruction: 'Test',
      maxRetryCycles: 3,
      retryDelaysMs: [1, 1],
      onRetryNotice: (msg) => notices.push(msg),
    });
    assert.equal(attempts, 3);
    assert.ok(notices.length >= 1);
    assert.equal(res.text, 'Qayta urinib javob berdim!');
  } finally {
    globalThis.fetch = origFetch;
    sharedKeyPool.clear();
    resetGeminiLocationBlock();
    if (origGemini !== undefined) process.env.GEMINI_API_KEY = origGemini;
    else delete process.env.GEMINI_API_KEY;
    if (origGroq !== undefined) process.env.GROQ_API_KEY = origGroq;
    else delete process.env.GROQ_API_KEY;
    if (origOpenRouter !== undefined) process.env.OPENROUTER_API_KEY = origOpenRouter;
    else delete process.env.OPENROUTER_API_KEY;
  }
});

test('503 on one model immediately switches to alternative healthy models across Gemini and OpenRouter', async () => {
  const origFetch = globalThis.fetch;
  const origGemini = process.env.GEMINI_API_KEY;
  const origGroq = process.env.GROQ_API_KEY;
  const origOpenRouter = process.env.OPENROUTER_API_KEY;

  sharedKeyPool.clear();
  resetGeminiLocationBlock();
  process.env.GEMINI_API_KEY = 'AIzaTestModelSwitchKey123456';
  delete process.env.GROQ_API_KEY;
  delete process.env.OPENROUTER_API_KEY;

  const geminiModelsHit: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('gemini-4-hydrogen')) {
      geminiModelsHit.push('gemini-4-hydrogen');
      return new Response(
        JSON.stringify({ error: { code: 503, message: 'High demand', status: 'UNAVAILABLE' } }),
        { status: 503, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('gemini-3.5-flash-lite')) {
      geminiModelsHit.push('gemini-3.5-flash-lite');
      return new Response(
        JSON.stringify({
          candidates: [{ content: { role: 'model', parts: [{ text: 'Flash-lite zaxira modelidan javob!' }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;

  try {
    const notices: string[] = [];
    const res1 = await generateGeminiWithKeyRotation({
      contents: [{ role: 'user', parts: [{ text: 'Salom' }] }],
      systemInstruction: 'Test',
      retryDelaysMs: [1],
      onRetryNotice: (m) => notices.push(m),
    });
    assert.equal(res1.text, 'Flash-lite zaxira modelidan javob!');
    assert.deepEqual(geminiModelsHit, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);
    assert.ok(notices.some((n) => n.includes('gemini-3.5-flash-lite')));

    // Next call should prioritize gemini-3.5-flash-lite directly instead of hitting cooled-down gemini-4-hydrogen first
    const res2 = await generateGeminiWithKeyRotation({
      contents: [{ role: 'user', parts: [{ text: 'Yana' }] }],
      systemInstruction: 'Test',
      retryDelaysMs: [1],
    });
    assert.equal(res2.text, 'Flash-lite zaxira modelidan javob!');
    assert.deepEqual(geminiModelsHit, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite']);

    // Now test OpenRouter model switch when google/gemini-2.5-flash returns 503 -> switches to openai/gpt-4o-mini
    sharedKeyPool.clear();
    resetGeminiLocationBlock();
    delete process.env.GEMINI_API_KEY;
    process.env.OPENROUTER_API_KEY = 'sk-or-test-key-123456';

    const openRouterModelsHit: string[] = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}')) as { model?: string };
      openRouterModelsHit.push(String(body.model));
      if (body.model === 'google/gemini-2.5-flash') {
        return new Response(
          JSON.stringify({ error: { message: 'Provider returned error: 503 UNAVAILABLE' } }),
          { status: 503, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Salom, Janob! GPT-4o-mini orqali javob berdim.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const chatRes = await runJarvisChat('Salom', []);
    assert.equal(chatRes.reply, 'Salom, Janob! GPT-4o-mini orqali javob berdim.');
    assert.deepEqual(openRouterModelsHit, ['google/gemini-2.5-flash', 'openai/gpt-4o-mini']);
  } finally {
    globalThis.fetch = origFetch;
    sharedKeyPool.clear();
    resetGeminiLocationBlock();
    if (origGemini !== undefined) process.env.GEMINI_API_KEY = origGemini;
    else delete process.env.GEMINI_API_KEY;
    if (origGroq !== undefined) process.env.GROQ_API_KEY = origGroq;
    else delete process.env.GROQ_API_KEY;
    if (origOpenRouter !== undefined) process.env.OPENROUTER_API_KEY = origOpenRouter;
    else delete process.env.OPENROUTER_API_KEY;
  }
});

test('scaleNormalizedPoint and normalizeDesktopToolArgs sanitize NaN coordinates, click button aliases, and scroll bounds', () => {
  assert.deepEqual(scaleNormalizedPoint(Number.NaN, undefined, 1920, 1080), { x: 960, y: 540 });
  assert.deepEqual(scaleNormalizedPoint('bad', Number.POSITIVE_INFINITY, 0, -5), { x: 640, y: 360 });

  assert.deepEqual(
    normalizeDesktopToolArgs('desktop_click', { x: 500, y: 500, button: 'double-click' }, 1280, 720),
    { x: 640, y: 360, button: 'double' },
  );
  assert.deepEqual(
    normalizeDesktopToolArgs('desktop_scroll', { x: 250, y: 500, direction: 'UP', clicks: 99 }, 1000, 1000),
    { x: 250, y: 500, direction: 'up', clicks: 25 },
  );
  assert.deepEqual(
    normalizeDesktopToolArgs('desktop_scroll', { direction: 'sideways', clicks: Number.NaN }, 1000, 1000),
    { x: 500, y: 500, direction: 'down', clicks: 3 },
  );
});

test('guardEmptyExecutionReply surfaces partial tool failures and isLikelyActionRequest detects Uzbek voice navigation', () => {
  assert.equal(isLikelyActionRequest('pastga sur'), true);
  assert.equal(isLikelyActionRequest('orqaga qayt'), true);
  assert.equal(isLikelyActionRequest('musiqani qo‘y'), true);

  const partialReply = guardEmptyExecutionReply(
    'Bajarildi, Janob!',
    [
      { name: 'open_app', ok: true },
      { name: 'desktop_click', ok: false, error: 'Element topilmadi' },
    ],
    'Chrome och va tugmani bos',
  );
  assert.ok(partialReply.includes('desktop_click'));
  assert.ok(partialReply.includes('Element topilmadi'));

  const systemPrompt = buildJarvisSystemInstruction('Debian 12');
  assert.ok(systemPrompt.includes('ANIQLIK PROTOKOLI'));
});
