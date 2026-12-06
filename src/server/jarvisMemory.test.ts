import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  applyAiPsychUpdate,
  buildRagContextBlock,
  deleteCloudKnowledge,
  formatTimestampForFilename,
  getPsychProfile,
  getBehavioralProfilePromptContext,
  listCloudKnowledge,
  recordUserBehaviorSignal,
  runAutonomousSelfTraining,
  saveCloudKnowledge,
  searchCloudKnowledge,
  slugifyTopic,
} from './jarvisMemory.ts';

function makeTempMemoryRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cloud-memory-'));
}

test('Cloud knowledge persistence writes timestamped Markdown + JSON index and safely searches/deletes', () => {
  const root = makeTempMemoryRoot();
  try {
    const fixedDate = new Date('2026-12-06T03:15:30.000Z');
    const entry = saveCloudKnowledge(
      {
        topic: 'Multi-tenant SaaS Arxitekturasi',
        summary: 'Row-level security va tenant izolyatsiyasi asosiy tamoyillari.',
        contentMarkdown: '### Asosiy tamoyillar\n- Tenant ID har bir jadvalda\n- Connection pool izolyatsiyasi',
        tags: ['SaaS', 'PostgreSQL', 'Security'],
        sources: [
          { title: 'Postgres RLS Docs', url: 'https://www.postgresql.org/docs/current/ddl-rowsecurity.html' },
          { title: 'Invalid JS URL', url: 'javascript:alert(1)' },
        ],
        dialecticNotes: 'Tanqidchi: noisy neighbor muammosi -> Yechim: per-tenant rate limiter.',
        trainedBy: 'ismoilovshohjahon750@gmail.com',
        now: fixedDate,
      },
      root,
    );

    assert.equal(slugifyTopic('Multi-tenant SaaS Arxitekturasi'), 'multi_tenant_saas_arxitekturasi');
    assert.equal(formatTimestampForFilename(fixedDate), '2026-12-06_03-15-30');
    assert.equal(entry.filename, 'multi_tenant_saas_arxitekturasi_2026-12-06_03-15-30.md');
    // javascript: URL must be stripped by sanitizer
    assert.equal(entry.sources.length, 1);
    assert.equal(entry.sources[0].url, 'https://www.postgresql.org/docs/current/ddl-rowsecurity.html');

    const mdFile = path.join(root, 'knowledge', entry.filename);
    assert.equal(fs.existsSync(mdFile), true);
    const mdText = fs.readFileSync(mdFile, 'utf8');
    assert.ok(mdText.includes('# Multi-tenant SaaS Arxitekturasi'));
    assert.ok(mdText.includes('SaaS'.toLowerCase()));
    assert.ok(mdText.includes('AI-to-AI Sokratik dialektika xulosalari'));

    const all = listCloudKnowledge(20, root);
    assert.equal(all.length, 1);

    const hit = searchCloudKnowledge('SaaS arxitektura va postgresql rls', undefined, 3, root);
    assert.equal(hit.entries.length, 1);
    assert.equal(hit.entries[0].id, entry.id);

    const ragMatched = buildRagContextBlock('Multi-tenant SaaS haqida ayt', root);
    assert.equal(ragMatched.matchedEntries.length, 1);
    assert.ok(ragMatched.promptBlock.includes('AVVAL SHU BILIMLARGA TAYAN'));

    const ragMissed = buildRagContextBlock('Kvant kriptografiya algoritmlari', root);
    assert.equal(ragMissed.matchedEntries.length, 0);
    assert.ok(ragMissed.promptBlock.includes('self_train'));

    const deleted = deleteCloudKnowledge(entry.id, root);
    assert.equal(deleted, true);
    assert.equal(fs.existsSync(mdFile), false);
    assert.equal(listCloudKnowledge(20, root).length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Behavioral & psychological adaptation updates style, mood, fatigue, interests, and AI hypotheses', () => {
  const root = makeTempMemoryRoot();
  try {
    const email = 'ismoilovshohjahon750@gmail.com';
    // Late night message (22:00 UTC => 03:00 UTC+5), hesitant + technical + fatigued
    const lateUtc = new Date('2026-12-06T22:15:00.000Z');
    const p1 = recordUserBehaviorSignal(
      email,
      'Charchadim, bilmayman qaysi biri to‘g‘ri: SaaS backend API uchun PostgreSQL yoki Firebase ishlataymi? Ikkilanyapman',
      lateUtc,
      root,
    );

    assert.equal(p1.interactionCount, 1);
    assert.equal(p1.technicalDepth, 'advanced');
    assert.equal(p1.fatigueLevel, 'high');
    assert.equal(p1.detectedMood, 'hesitant');
    assert.equal(p1.hesitationSignals, 1);
    assert.ok(p1.workRhythm.includes('Tungi'));
    assert.ok(p1.interests.includes('SaaS/PaaS arxitektura'));

    const p2 = applyAiPsychUpdate(
      email,
      {
        hiddenIntentNote: 'Tez ishga tushirish va keyinchalik scale qilish o‘rtasida tanlov qilmoqda',
        proactiveNextStep: 'Tenant izolyatsiyasi va auth narxini solishtirish',
        adaptationNote: 'Kechki soatlarda aniq 2 variantli qaror jadvali berish',
      },
      root,
    );

    assert.equal(p2.hiddenIntentHypotheses.length, 1);
    assert.equal(p2.proactivePredictions.length, 1);

    const persisted = getPsychProfile(email, root);
    assert.equal(persisted.hesitationSignals, 1);

    const ctx = getBehavioralProfilePromptContext(email, root);
    assert.ok(ctx.includes('Yashirin maqsad gipotezasi'));
    assert.ok(ctx.includes('MAXSUS PSIXOLOGIK YO‘RIQ'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('4-stage Autonomous Self-Training executes web scan, AI-to-AI dialectic, synthesis, and Cloud Storage upload', async () => {
  const root = makeTempMemoryRoot();
  try {
    const searchQueries: string[] = [];
    const criticPrompts: boolean[] = [];
    const stageEvents: number[] = [];

    const result = await runAutonomousSelfTraining({
      topic: 'WebSockets Scaling & Backpressure',
      depth: 'deep',
      ownerEmail: 'ismoilovshohjahon750@gmail.com',
      memoryRoot: root,
      onProgress: (ev) => stageEvents.push(ev.stage),
      deps: {
        webSearch: async (query, focus) => {
          searchQueries.push(`${query}|${focus || ''}`);
          return {
            query,
            summary: `Found official benchmarks and tuning docs for ${focus}`,
            sources: [
              { title: 'WS RFC 6455', url: 'https://datatracker.ietf.org/doc/html/rfc6455' },
            ],
            provider: 'gemini_search',
          };
        },
        generateText: async (sys, _prompt, preferCritic) => {
          criticPrompts.push(Boolean(preferCritic));
          if (preferCritic) {
            return 'Tanqidchi savol: bufferedAmount oshib ketganda xotira portlamasligi uchun qanday backpressure qo‘llanadi?';
          }
          if (sys.includes('bilim muhandisisan')) {
            return JSON.stringify({
              summary: 'WebSockets tizimida bufferedAmount nazorati va Redis Pub/Sub sharding hal qiluvchi ahamiyatga ega.',
              tags: ['websocket', 'scaling', 'backpressure'],
              contentMarkdown: '### Tamoyillar\n- Har bir soketda maxBufferedBytes cheklovi\n- Heartbeat ping/pong timeout',
            });
          }
          return 'Me‘mor javobi: shouldSendToWsClient bufferedAmount chegarasi bilan sekin klientlarni uzish yoki drop qilish zarur.';
        },
      },
    });

    assert.deepEqual(stageEvents, [1, 2, 3, 4]);
    assert.equal(searchQueries.length, 2);
    assert.equal(result.dialecticRounds, 2);
    // 2 deep dialectic rounds = 4 calls (critic+architect twice) + 1 synthesis = 5 calls
    assert.equal(criticPrompts.length, 5);
    assert.equal(criticPrompts.filter(Boolean).length, 2);
    assert.equal(result.webSourcesCount, 1);
    assert.ok(result.entry.filename.startsWith('websockets_scaling_backpressure_'));
    assert.ok(fs.existsSync(path.join(root, 'knowledge', result.entry.filename)));
    assert.equal(listCloudKnowledge(10, root).length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
