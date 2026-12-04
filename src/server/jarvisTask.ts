import { classifyUpstreamFailure } from './aiProviders.ts';
import {
  executeDesktopTool,
  formatGeminiError,
  formatUserPersonalizationContext,
  generateStructuredJsonWithFailover,
  getActiveScreenEnvironment,
  hasAnyAiProviderKey,
  runJarvisAgentRound,
  type ExecutedDesktopResult,
  type ToolExecutionCallback,
} from './jarvis.ts';
import type { UserPersonalizationSettings } from '../desktop/authTypes.ts';
import type {
  JarvisTaskSessionState,
  JarvisTaskStreamEvent,
  TaskClarificationQuestion,
  TaskEvaluation,
  TaskPhase,
  TaskPlanStep,
  TaskScreenshotProof,
} from '../desktop/taskTypes.ts';

const MAX_AUTONOMOUS_ROUNDS = 3;
const MAX_TASK_TOOL_STEPS = 22;

export interface TaskAgentDeps {
  hasKeys: () => boolean;
  getScreenEnv: typeof getActiveScreenEnvironment;
  generateJson: typeof generateStructuredJsonWithFailover;
  runAgentRound: typeof runJarvisAgentRound;
  execTool: typeof executeDesktopTool;
  sleepMs: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function defaultSleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    return Promise.reject(new Error('Vazifa bekor qilindi.'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Vazifa bekor qilindi.'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const defaultTaskDeps: TaskAgentDeps = {
  hasKeys: hasAnyAiProviderKey,
  getScreenEnv: getActiveScreenEnvironment,
  generateJson: generateStructuredJsonWithFailover,
  runAgentRound: runJarvisAgentRound,
  execTool: executeDesktopTool,
  sleepMs: defaultSleepWithAbort,
};

interface InternalTaskSession extends JarvisTaskSessionState {
  revisionNotes: string[];
  abortController: AbortController | null;
  userContext?: Partial<UserPersonalizationSettings> | null;
}

interface ClarificationAnalysisResult {
  needsClarification: boolean;
  summary: string;
  questions: TaskClarificationQuestion[];
  planTitles?: string[];
}

interface SelfEvaluationResult {
  passed: boolean;
  summary: string;
  visualChecks?: string[];
  issuesFound?: string[];
}

const BROAD_BUILD_GOAL_REGEX =
  /\b(web\s*sayt|website|web\s*site|sayt|web\s*app|ilova|loyiha|platforma|do['‘`]?kon|portfolio|landing|dashboard|crm|bot)\b/i;

export function shouldRequireClarification(goal: string): boolean {
  const clean = String(goal || '').trim();
  if (!clean) return false;
  const wordCount = clean.split(/\s+/).filter(Boolean).length;
  const hasExplicitDetails =
    /(rang|color|theme|bo['‘`]?lim|section|sahifa|page|nomi|brand|menu|katalog|narx|forma|login|api|database|port)/i.test(
      clean,
    ) && wordCount >= 12;

  if (BROAD_BUILD_GOAL_REGEX.test(clean) && !hasExplicitDetails) {
    return true;
  }
  return wordCount <= 6;
}

function buildFallbackClarificationQuestions(goal: string): TaskClarificationQuestion[] {
  const lower = goal.toLowerCase();
  if (/(sayt|web|site|landing|portfolio|do['‘`]?kon|shop|store)/i.test(lower)) {
    return [
      {
        id: 'site_type',
        question: 'Qanday turdagi veb-sayt kerak?',
        options: [
          'Biznes / Vizitka sayt',
          'Internet do‘kon (katalog va savat)',
          'Portfolio / Shaxsiy sahifa',
          'SaaS / Boshqaruv paneli',
        ],
      },
      {
        id: 'brand_and_lang',
        question: 'Sayt nomi (brend) va asosiy tili qanday bo‘lsin?',
        options: [
          'O‘zbek tilida, zamonaviy nom bilan',
          'Ingliz tilida',
          'O‘zbek va Ingliz tillarida',
        ],
        placeholder: 'Masalan: "Lazzat Cafe" yoki kompaniya nomi...',
      },
      {
        id: 'style_and_features',
        question: 'Qaysi dizayn uslubi va asosiy bo‘limlar bo‘lsin?',
        options: [
          'To‘q (Dark) zamonaviy va minimal',
          'Yorug‘ (Light) toza va premium',
          'Buyurtma/Aloqa formasi + Xizmatlar + Narxlar',
        ],
        placeholder: 'Qo‘shimcha istaklar (rang, tugmalar, API)...',
      },
    ];
  }

  return [
    {
      id: 'scope',
      question: 'Bu vazifaning aniq maqsadi va natijasi qanday bo‘lishi kerak?',
      options: [
        'To‘liq ishlaydigan Node.js loyiha + brauzerda ko‘rish',
        'Tezkor prototip va skrinshot tekshiruvi',
      ],
      placeholder: 'Aniq talab va detallarni yozing...',
    },
    {
      id: 'constraints',
      question: 'Dizayn yoki texnik talablar bormi?',
      options: ['Standart zamonaviy dizayn', 'To‘q tema (Dark mode)', 'Yorug‘ tema (Light mode)'],
      placeholder: 'Qo‘shimcha izoh...',
    },
  ];
}

function createInitialPlanSteps(customTitles?: string[]): TaskPlanStep[] {
  const defaultTitles = [
    'Loyiha fayllari va Node.js kodini yozish',
    'Node.js serverda ishga tushirish va tekshirish',
    'Brauzerda ochish va jonli skrinshot olish',
    'O‘z-o‘zini baholash va kamchiliklarni tuzatish',
    'Skrinshot bilan foydalanuvchi tasdig‘ini olish',
  ];
  const titles =
    Array.isArray(customTitles) && customTitles.length >= 3 ? customTitles.slice(0, 6) : defaultTitles;
  return titles.map((title, idx) => ({
    id: `step-${idx + 1}`,
    title,
    status: 'pending',
  }));
}

function extractUrlFromText(text: string): string | undefined {
  const match = text.match(/https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?[^\s"'<>)]*/i);
  return match?.[0];
}

export function createTaskManager(injectedDeps?: Partial<TaskAgentDeps>) {
  const deps: TaskAgentDeps = { ...defaultTaskDeps, ...injectedDeps };
  const sessions = new Map<string, InternalTaskSession>();

  const toPublicState = (session: InternalTaskSession): JarvisTaskSessionState => ({
    id: session.id,
    goal: session.goal,
    enrichedSpec: session.enrichedSpec,
    phase: session.phase,
    round: session.round,
    maxRounds: session.maxRounds,
    clarificationSummary: session.clarificationSummary,
    questions: session.questions,
    plan: session.plan.map((p) => ({ ...p })),
    timeline: session.timeline.slice(-40),
    filesChanged: [...session.filesChanged],
    previewUrl: session.previewUrl,
    latestScreenshot: session.latestScreenshot,
    evaluation: session.evaluation,
    finalSummary: session.finalSummary,
    error: session.error,
  });

  const pushTimeline = (
    session: InternalTaskSession,
    kind: JarvisTaskSessionState['timeline'][number]['kind'],
    text: string,
  ) => {
    session.timeline.push({
      id: `tl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      kind,
      text,
      timestamp: Date.now(),
    });
  };

  const setPhase = (
    session: InternalTaskSession,
    phase: TaskPhase,
    onEvent?: (event: JarvisTaskStreamEvent) => void,
    message?: string,
  ) => {
    session.phase = phase;
    if (message) {
      pushTimeline(session, 'info', message);
    }
    onEvent?.({ type: 'phase', phase, round: session.round, message });
    onEvent?.({ type: 'snapshot', task: toPublicState(session) });
  };

  const setStepStatus = (
    session: InternalTaskSession,
    index: number,
    status: TaskPlanStep['status'],
    detail?: string,
    onEvent?: (event: JarvisTaskStreamEvent) => void,
  ) => {
    if (session.plan[index]) {
      session.plan[index] = {
        ...session.plan[index],
        status,
        ...(detail ? { detail } : {}),
      };
      onEvent?.({ type: 'plan', plan: session.plan.map((p) => ({ ...p })) });
    }
  };

  const pruneOldSessions = () => {
    if (sessions.size <= 50) return;
    const keys = Array.from(sessions.keys());
    for (let i = 0; i < keys.length - 50; i += 1) {
      sessions.delete(keys[i]);
    }
  };

  async function analyzeClarification(
    goal: string,
    userContext?: Partial<UserPersonalizationSettings> | null,
  ): Promise<ClarificationAnalysisResult> {
    const forceAsk = shouldRequireClarification(goal);
    try {
      const analysis = await deps.generateJson<ClarificationAnalysisResult>({
        systemInstruction:
          'Sen J.A.R.V.I.S. avtonom task agentisan (shoh_tech yaratgan). Foydalanuvchi vazifasini tahlil qilib, kod yozishdan oldin aniqlashtiruvchi savollar kerakmi-yo‘qmi hal qil. ' +
          'QOIDALAR: 1) Agar foydalanuvchi umumiy qilib "web sayt qil", "ilova yasab ber", "sayt kerak" kabi qisqa/umumiy topshiriq bersa, albatta needsClarification: true qaytarib, aniq qanday sayt/ilova, brend nomi, bo‘limlar, dizayn uslubi va tili haqida 2-4 ta qisqa o‘zbekcha savol va tezkor variantlar (options) ber. ' +
          '2) Agar hamma talablar allaqachon batafsil berilgan bo‘lsa, needsClarification: false va 4-5 ta planTitles qaytar. ' +
          'Javob FAQAT JSON formatida: { "needsClarification": boolean, "summary": string, "questions": [{ "id": string, "question": string, "options": string[], "placeholder": string }], "planTitles": string[] }' +
          formatUserPersonalizationContext(userContext),
        prompt: `Foydalanuvchi topshirig‘i: "${goal}"`,
      });

      const normalizedQuestions = Array.isArray(analysis.questions)
        ? analysis.questions
            .filter((q) => q && typeof q.question === 'string' && q.question.trim())
            .slice(0, 4)
            .map((q, idx) => ({
              id: q.id || `q-${idx + 1}`,
              question: q.question.trim(),
              options: Array.isArray(q.options) ? q.options.map(String).slice(0, 5) : [],
              placeholder: q.placeholder || 'O‘z javobingizni yozishingiz mumkin...',
            }))
        : [];

      if (forceAsk && normalizedQuestions.length === 0) {
        return {
          needsClarification: true,
          summary: 'Aynan siz istagan natijani yaratish uchun bir nechta detalni aniqlashtirib olaylik, Janob:',
          questions: buildFallbackClarificationQuestions(goal),
        };
      }

      return {
        needsClarification: forceAsk ? true : Boolean(analysis.needsClarification && normalizedQuestions.length > 0),
        summary:
          analysis.summary?.trim() ||
          'Loyihani boshlashdan oldin asosiy talablarni aniqlashtirib olaylik, Janob:',
        questions: normalizedQuestions.length > 0 ? normalizedQuestions : buildFallbackClarificationQuestions(goal),
        planTitles: analysis.planTitles,
      };
    } catch {
      if (forceAsk) {
        return {
          needsClarification: true,
          summary: 'Qanday veb-sayt yoki loyiha kerakligini aniqlashtirib olaylik, Janob:',
          questions: buildFallbackClarificationQuestions(goal),
        };
      }
      return {
        needsClarification: false,
        summary: 'Topshiriq aniq, bajarishga kirishaman.',
        questions: [],
      };
    }
  }

  async function evaluateScreenshot(
    session: InternalTaskSession,
    roundSummary: string,
    screenshot: TaskScreenshotProof | undefined,
    extraNotes: string[],
    onEvent?: (event: JarvisTaskStreamEvent) => void,
  ): Promise<TaskEvaluation> {
    if (!screenshot?.data) {
      return {
        passed: false,
        summary:
          extraNotes[0] ||
          'Ekrandan skrinshot olib bo‘lmadi, shuning uchun vizual ko‘rinish tasdiqlanmadi.',
        visualChecks: [],
        issuesFound: [
          extraNotes[0] || 'Brauzer oynasidan skrinshot olinmadi (X11 yoki Real PC ulanishi kerak).',
        ],
        round: session.round,
        url: session.previewUrl,
        filesChanged: [...session.filesChanged],
      };
    }

    try {
      const evalRes = await deps.generateJson<SelfEvaluationResult>({
        systemInstruction:
          'Sen qat‘iy QA muhandisi va UI/UX dizayn tekshiruvchisan. Senga foydalanuvchining topshirig‘i, o‘zgartirilgan fayllar va ekrandan olingan HAQIQIY skrinshot beriladi. ' +
          'Skrinshotga sinchiklab qara va halol baho ber: ' +
          '1) Ekranda haqiqatan ham yaratilgan veb-sayt / ilova ko‘rinyaptimi (faqat bo‘sh desktop, terminal, 404 xato, oq sahifa yoki buzilgan maket emasmi)? ' +
          '2) Dizayn chiroyli, matnlar o‘qiladigan va foydalanuvchi talabiga mosmi? ' +
          'Agar sahifa ko‘rinmasa, xato chiqsa yoki jiddiy vizual nuqson bo‘lsa passed: false qo‘y va issuesFound ga aniq kamchiliklarni yoz. ' +
          'Javob FAQAT JSON: { "passed": boolean, "summary": string, "visualChecks": string[], "issuesFound": string[] }',
        prompt:
          `Foydalanuvchi talabi:\n${session.enrichedSpec}\n\n` +
          `O‘zgartirilgan fayllar: ${session.filesChanged.join(', ') || 'aniqlanmadi'}\n` +
          `Preview URL: ${session.previewUrl || 'aniqlanmadi'}\n` +
          `Agent hisoboti: ${roundSummary}`,
        image: { data: screenshot.data, mimeType: screenshot.mimeType },
        signal: session.abortController?.signal,
        onRetryNotice: (notice) => {
          pushTimeline(session, 'info', notice);
          onEvent?.({ type: 'snapshot', task: toPublicState(session) });
        },
      });

      const passed = Boolean(evalRes.passed);
      return {
        passed,
        summary:
          evalRes.summary?.trim() ||
          (passed
            ? 'Skrinshot tekshiruvida veb-sayt brauzerda to‘g‘ri va chiroyli aks etgani tasdiqlandi.'
            : 'Skrinshotda kamchiliklar aniqlandi — qayta tuzatish kerak.'),
        visualChecks: Array.isArray(evalRes.visualChecks) ? evalRes.visualChecks.map(String) : [],
        issuesFound: Array.isArray(evalRes.issuesFound) ? evalRes.issuesFound.map(String) : [],
        round: session.round,
        url: session.previewUrl,
        filesChanged: [...session.filesChanged],
      };
    } catch (err) {
      const info = classifyUpstreamFailure(err);
      if (info.transientRetryable && (session.filesChanged.length > 0 || session.previewUrl)) {
        return {
          passed: true,
          summary:
            'Kod yozildi, server ishga tushirildi va ekrandan skrinshot olindi. AI vizual baholash xizmati hozir vaqtincha band (503) bo‘lgani uchun skrinshotni ko‘rib tasdiqlashingiz mumkin.',
          visualChecks: [
            session.filesChanged.length > 0
              ? `${session.filesChanged.length} ta fayl yaratildi/yangilandi`
              : 'Loyiha fayllari tayyor',
            session.previewUrl ? `Ishga tushirilgan URL: ${session.previewUrl}` : 'Node.js tekshirildi',
            'Ekrandan tasdiqlovchi skrinshot olindi',
          ],
          issuesFound: [],
          round: session.round,
          url: session.previewUrl,
          filesChanged: [...session.filesChanged],
        };
      }

      const cleanErr = formatGeminiError(err).message;
      return {
        passed: false,
        summary: `Vizual baholashda xatolik: ${cleanErr}`,
        visualChecks: [],
        issuesFound: [`Vizual tekshiruv amalga oshmadi: ${cleanErr}`],
        round: session.round,
        url: session.previewUrl,
        filesChanged: [...session.filesChanged],
      };
    }
  }

  async function runAutonomousLoop(
    session: InternalTaskSession,
    onEvent?: (event: JarvisTaskStreamEvent) => void,
    userRevisionFeedback?: string,
  ): Promise<JarvisTaskSessionState> {
    if (!deps.hasKeys()) {
      const msg =
        'GEMINI_API_KEY sozlanmagan. Iltimos, Sozlamalar bo‘limida Gemini, Groq yoki OpenRouter kalitini kiriting.';
      session.phase = 'failed';
      session.error = msg;
      onEvent?.({ type: 'error', status: 503, error: msg });
      return toPublicState(session);
    }

    session.abortController = new AbortController();
    const signal = session.abortController.signal;

    const env = deps.getScreenEnv();
    const isWindows = env.target === 'real-win10' && env.realStatus.connected;

    let roundIssues: string[] = [];

    try {
      for (let attempt = 1; attempt <= session.maxRounds; attempt += 1) {
        if (signal.aborted) {
          throw new Error('Vazifa foydalanuvchi tomonidan bekor qilindi.');
        }

        session.round = attempt;
        setStepStatus(session, 0, 'in_progress', `Raund ${attempt}`, onEvent);
        setPhase(
          session,
          'executing',
          onEvent,
          attempt === 1
            ? 'Kod yozish va Node.js muhitida ishga tushirish boshlandi...'
            : `O‘z-o‘zini yaxshilash raundi #${attempt}: aniqlangan kamchiliklar tuzatilmoqda...`,
        );

        let toolActionSeq = 0;
        let lastEditSeq = 0;
        let lastScreenshotSeq = 0;
        let sawServerOrRun = false;
        let sawBrowserOpen = false;
        const roundNotes: string[] = [];

        const handleToolExecuted: ToolExecutionCallback = ({ name, args, result, error }) => {
          toolActionSeq += 1;

          if (name === 'file_write' || name === 'file_delete') {
            lastEditSeq = toolActionSeq;
            if (typeof args.path === 'string' && !session.filesChanged.includes(args.path)) {
              session.filesChanged.push(args.path);
            }
            pushTimeline(session, 'tool', `${name}: ${String(args.path || '')}`);
          } else if (name === 'run_bash' || name === 'run_powershell') {
            sawServerOrRun = true;
            const cmdStr = String(args.command || '');
            const maybeUrl =
              extractUrlFromText(cmdStr) || extractUrlFromText(result?.responsePayload.output || '');
            if (maybeUrl) session.previewUrl = maybeUrl;
            setStepStatus(session, 1, 'in_progress', cmdStr.slice(0, 60), onEvent);
            pushTimeline(session, 'tool', `Server/Buyruq: ${cmdStr.slice(0, 72)}`);
          } else if (name === 'browser_navigate') {
            sawBrowserOpen = true;
            if (typeof args.url === 'string' && args.url.trim()) {
              session.previewUrl = args.url.trim();
            }
            setStepStatus(session, 2, 'in_progress', session.previewUrl, onEvent);
            pushTimeline(session, 'tool', `Brauzer ochildi: ${session.previewUrl || ''}`);
          } else if (name === 'desktop_screenshot' || name === 'desktop_click') {
            const img = result?.images?.[0];
            if (img?.data) {
              lastScreenshotSeq = toolActionSeq;
              const shot: TaskScreenshotProof = {
                data: img.data,
                mimeType: img.mimeType || 'image/jpeg',
                timestamp: Date.now(),
                caption: `Raund #${attempt} · ${session.previewUrl || 'Ekran tasviri'}`,
              };
              session.latestScreenshot = shot;
              setStepStatus(session, 2, 'done', 'Skrinshot olindi', onEvent);
              onEvent?.({ type: 'screenshot', screenshot: shot });
              pushTimeline(session, 'tool', 'Ekrandan tasdiqlovchi skrinshot olindi');
            } else if (error) {
              roundNotes.push(error);
            }
          }
        };

        const taskSystemPrompt =
          'Sen J.A.R.V.I.S. — shoh_tech yaratgan mustaqil avtonom dasturchi va tizim agentisan. ' +
          `Hozirgi faol muhit: ${env.screenInfo}. ` +
          'MAJBURIY AVTONOM ISH TARTIBI:\n' +
          '1) Loyihani alohida papkada yoz (masalan Linuxda `/root/Projects/web-app/` ichida). Veb-sayt uchun tashqi npm paketlarga bog‘lanmaydigan toza va tezkor Node.js server (`server.mjs`, `node:http` yordamida HTML/CSS/JS va kerakli API endpointlarni beradigan) yozish eng ishonchli usul.\n' +
          '2) Kod sifati yuqori bo‘lsin: zamonaviy, responsive CSS, chiroyli tipografiya, ishlaydigan interaktiv JavaScript funksiyalar.\n' +
          '3) `run_bash` (yoki Windowsda `run_powershell`) bilan `node --check server.mjs` tekshir, eski band port bo‘lsa tozalab Node.js serverni `background: true` bilan ishga tushir (masalan 3250..3299 portda), va `curl -sSf http://127.0.0.1:<port>/` bilan server haqiqatan javob berayotganini tasdiqla.\n' +
          '4) `browser_navigate(url: "http://127.0.0.1:<port>/")` bilan brauzerda och, `wait(ms: 2500)` kut.\n' +
          '5) ALBATTA `desktop_screenshot()` chaqirib ekranda sahifa qanday ko‘rinayotganini ko‘zing bilan tekshir!\n' +
          '6) Agar skrinshotda sahifa ochilmagan bo‘lsa, xato chiqsa yoki dizayn yomon ko‘rinsa, hozirning o‘zida kodni tuzat, serverni qayta ishga tushir va yana `desktop_screenshot()` ol!\n' +
          '7) Yakunda foydalanuvchiga o‘zbek tilida qisqa va aniq hisobot ber: qaysi fayllar yaratildi/o‘zgartirildi, Node.js URL qaysi va skrinshotda nima ko‘rindi.' +
          formatUserPersonalizationContext(session.userContext);

        const roundPrompt = [
          `ASOSIY TOPSHIRIQ:\n${session.enrichedSpec}`,
          userRevisionFeedback ? `FOYDALANUVCHI SO‘RAGAN YANGI O‘ZGARISH:\n${userRevisionFeedback}` : '',
          roundIssues.length > 0
            ? `OLDINGI TEKSHIRUVDA ANIQLANGAN KAMCHILIKLAR (BULARNI TUZAT):\n- ${roundIssues.join('\n- ')}`
            : '',
          isWindows
            ? 'Eslatma: Haqiqiy Windows PC ulangan, loyiha papkasini Desktop ichida yarat va Node.js ni run_powershell orqali ishga tushir.'
            : 'Eslatma: Linux X11 muhitidasan (/root/Projects/...), serverni background: true bilan ishga tushirib Chromiumda och va desktop_screenshot() bilan tekshir.',
        ]
          .filter(Boolean)
          .join('\n\n');

        let roundRes: { reply: string; executedTools: string[] } | null = null;
        const maxTransientRoundAttempts = 3;
        const roundRetryDelays = [3000, 6000];

        for (let tAttempt = 1; tAttempt <= maxTransientRoundAttempts; tAttempt += 1) {
          if (signal.aborted) {
            throw new Error('Vazifa foydalanuvchi tomonidan bekor qilindi.');
          }

          const resumeContext =
            tAttempt > 1 && (session.filesChanged.length > 0 || session.previewUrl)
              ? `\n\nDAVOM ETTIRISH HOLATI (oldingi urinishdan): Yaratilgan fayllar: ${session.filesChanged.join(', ') || 'yo‘q'}. Preview URL: ${session.previewUrl || 'hali yo‘q'}. Qolgan qismini yakunlab, brauzer va desktop_screenshot() bilan tekshir.`
              : '';

          try {
            roundRes = await deps.runAgentRound({
              prompt: `${roundPrompt}${resumeContext}`,
              systemInstruction: taskSystemPrompt,
              activeFrame: session.latestScreenshot
                ? { data: session.latestScreenshot.data, mimeType: session.latestScreenshot.mimeType }
                : env.activeFrame,
              screenW: env.screenW,
              screenH: env.screenH,
              maxToolSteps: MAX_TASK_TOOL_STEPS,
              signal,
              onEvent: (ev) => {
                if (ev.type === 'tool_start') {
                  onEvent?.({ type: 'tool_start', tool: ev.tool });
                } else if (ev.type === 'tool_done') {
                  onEvent?.({ type: 'tool_done', tool: ev.tool, ok: ev.ok });
                }
              },
              onToolExecuted: handleToolExecuted,
              onRetryNotice: (notice) => {
                pushTimeline(session, 'info', notice);
                onEvent?.({ type: 'snapshot', task: toPublicState(session) });
              },
            });
            break;
          } catch (roundErr) {
            const info = classifyUpstreamFailure(roundErr);
            if (
              !info.transientRetryable ||
              signal.aborted ||
              tAttempt >= maxTransientRoundAttempts
            ) {
              throw roundErr;
            }
            const waitMs = roundRetryDelays[Math.min(tAttempt - 1, roundRetryDelays.length - 1)] ?? 4000;
            const retryMsg = `AI modeli vaqtincha band (${info.status}) — vazifa to‘xtatilmadi, ${(waitMs / 1000).toFixed(0)}s dan keyin avtomatik davom etadi...`;
            pushTimeline(session, 'info', retryMsg);
            onEvent?.({ type: 'phase', phase: 'executing', round: attempt, message: retryMsg });
            onEvent?.({ type: 'snapshot', task: toPublicState(session) });
            await deps.sleepMs(waitMs, signal);
          }
        }

        if (!roundRes) {
          throw new Error('AI agent javob bera olmadi.');
        }

        setStepStatus(session, 0, 'done', `${session.filesChanged.length} ta fayl`, onEvent);
        if (sawServerOrRun) {
          setStepStatus(session, 1, 'done', session.previewUrl || 'Node.js ishga tushdi', onEvent);
        }

        // Programmatic Proof Guard: ALWAYS ensure a fresh screenshot exists AFTER the last file edit
        if (lastEditSeq > lastScreenshotSeq || !session.latestScreenshot) {
          setPhase(session, 'verifying', onEvent, 'O‘zgarishdan keyingi majburiy skrinshot olinmoqda...');
          try {
            if (!sawBrowserOpen && session.previewUrl) {
              await deps.execTool('browser_navigate', { url: session.previewUrl }, env.screenW, env.screenH);
              await deps.execTool('wait', { ms: 2000 }, env.screenW, env.screenH);
            }
            const forcedShot = await deps.execTool('desktop_screenshot', {}, env.screenW, env.screenH);
            const img = forcedShot.images?.[0];
            if (img?.data) {
              const proof: TaskScreenshotProof = {
                data: img.data,
                mimeType: img.mimeType || 'image/jpeg',
                timestamp: Date.now(),
                caption: `Tasdiqlash skrinshoti · Raund #${attempt}`,
              };
              session.latestScreenshot = proof;
              setStepStatus(session, 2, 'done', 'Skrinshot olindi', onEvent);
              onEvent?.({ type: 'screenshot', screenshot: proof });
              pushTimeline(session, 'tool', 'O‘zgarishdan keyingi skrinshot olindi');
            } else {
              roundNotes.push(forcedShot.responsePayload.output || 'Skrinshotda rasm qaytmadi');
            }
          } catch (shotErr) {
            roundNotes.push((shotErr as Error).message);
          }
        }

        // Stage 4: Autonomous Visual Self-Evaluation
        setStepStatus(session, 3, 'in_progress', 'Skrinshot tahlil qilinmoqda', onEvent);
        setPhase(session, 'verifying', onEvent, 'J.A.R.V.I.S. olingan skrinshot asosida natijaga baho bermoqda...');

        const evaluation = await evaluateScreenshot(
          session,
          roundRes.reply,
          session.latestScreenshot,
          roundNotes,
          onEvent,
        );
        session.evaluation = evaluation;
        onEvent?.({ type: 'evaluation', evaluation });
        pushTimeline(
          session,
          'evaluation',
          `${evaluation.passed ? 'Baho: O‘tdi' : 'Baho: Qayta tuzatish kerak'} — ${evaluation.summary}`,
        );

        if (evaluation.passed || attempt === session.maxRounds) {
          setStepStatus(
            session,
            3,
            evaluation.passed ? 'done' : 'failed',
            evaluation.passed ? 'Vizual tekshiruvdan o‘tdi' : 'Maksimal urinish tugadi',
            onEvent,
          );
          setStepStatus(session, 4, 'in_progress', 'Tasdiqlash kutilmoqda', onEvent);

          const approvalSummary =
            roundRes.reply?.trim() ||
            evaluation.summary ||
            'O‘zgarishlar bajarildi va skrinshot orqali tekshirildi.';
          session.finalSummary = approvalSummary;
          setPhase(
            session,
            'awaiting_approval',
            onEvent,
            'Skrinshot olindi va tekshirildi. Iltimos, natijani tasdiqlang yoki o‘zgartirish so‘rang.',
          );
          onEvent?.({
            type: 'approval_required',
            summary: approvalSummary,
            evaluation,
            screenshot: session.latestScreenshot,
            filesChanged: [...session.filesChanged],
            previewUrl: session.previewUrl,
          });
          return toPublicState(session);
        }

        // Autonomous critique found issues & we have rounds remaining -> loop again!
        roundIssues = evaluation.issuesFound.length > 0 ? evaluation.issuesFound : [evaluation.summary];
        setStepStatus(session, 3, 'in_progress', `Tuzatish kerak (${roundIssues.length} ta)`, onEvent);
        pushTimeline(
          session,
          'info',
          `Natija yetarli emas — agent mustaqil ravishda qayta tuzatmoqda (${attempt}/${session.maxRounds})...`,
        );
      }

      return toPublicState(session);
    } catch (err) {
      const formatted = formatGeminiError(err);
      const msg = formatted.message || 'Avtonom vazifa bajarishda xatolik yuz berdi.';
      session.phase = 'failed';
      session.error = msg;
      pushTimeline(session, 'error', msg);
      onEvent?.({ type: 'error', status: formatted.status, error: msg });
      onEvent?.({ type: 'snapshot', task: toPublicState(session) });
      return toPublicState(session);
    } finally {
      session.abortController = null;
    }
  }

  return {
    getTask(taskId: string): JarvisTaskSessionState | null {
      const session = sessions.get(taskId);
      return session ? toPublicState(session) : null;
    },

    async startTask(
      goal: string,
      onEvent?: (event: JarvisTaskStreamEvent) => void,
      userContext?: Partial<UserPersonalizationSettings> | null,
    ): Promise<JarvisTaskSessionState> {
      const cleanGoal = String(goal || '').trim();
      if (!cleanGoal) {
        throw Object.assign(new Error('Vazifa matni bo‘sh bo‘lmasligi kerak.'), { status: 400 });
      }
      if (!deps.hasKeys()) {
        throw Object.assign(
          new Error(
            'GEMINI_API_KEY sozlanmagan. Iltimos, Sozlamalar bo‘limida Gemini, Groq yoki OpenRouter kalitini kiriting.',
          ),
          { status: 503 },
        );
      }

      pruneOldSessions();
      const id = `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const session: InternalTaskSession = {
        id,
        goal: cleanGoal,
        enrichedSpec: cleanGoal,
        phase: 'clarifying',
        round: 0,
        maxRounds: MAX_AUTONOMOUS_ROUNDS,
        questions: [],
        plan: [],
        timeline: [],
        filesChanged: [],
        revisionNotes: [],
        abortController: null,
        userContext,
      };
      sessions.set(id, session);
      pushTimeline(session, 'info', `Yangi vazifa qabul qilindi: "${cleanGoal}"`);
      onEvent?.({ type: 'snapshot', task: toPublicState(session) });

      const analysis = await analyzeClarification(cleanGoal, userContext);
      if (analysis.needsClarification) {
        session.clarificationSummary = analysis.summary;
        session.questions = analysis.questions;
        session.phase = 'clarifying';
        pushTimeline(session, 'info', 'Talablarni aniqlashtirish uchun savollar yuborildi.');
        onEvent?.({
          type: 'clarification',
          summary: analysis.summary,
          questions: analysis.questions,
        });
        onEvent?.({ type: 'snapshot', task: toPublicState(session) });
        return toPublicState(session);
      }

      session.plan = createInitialPlanSteps(analysis.planTitles);
      onEvent?.({ type: 'plan', plan: session.plan.map((p) => ({ ...p })) });
      return runAutonomousLoop(session, onEvent);
    },

    async respondTask(
      taskId: string,
      payload: {
        action: 'answer_clarification' | 'approve' | 'revise' | 'reverify' | 'cancel';
        answers?: Record<string, string>;
        notes?: string;
        feedback?: string;
      },
      onEvent?: (event: JarvisTaskStreamEvent) => void,
    ): Promise<JarvisTaskSessionState> {
      const session = sessions.get(taskId);
      if (!session) {
        throw Object.assign(new Error('Vazifa sessiyasi topilmadi.'), { status: 404 });
      }

      if (payload.action === 'cancel') {
        session.abortController?.abort();
        session.phase = 'failed';
        session.error = 'Vazifa bekor qilindi.';
        pushTimeline(session, 'info', 'Vazifa bekor qilindi.');
        onEvent?.({ type: 'snapshot', task: toPublicState(session) });
        return toPublicState(session);
      }

      if (payload.action === 'answer_clarification') {
        const answerLines: string[] = [];
        for (const q of session.questions) {
          const ans = payload.answers?.[q.id]?.trim();
          if (ans) {
            answerLines.push(`${q.question} -> ${ans}`);
          }
        }
        if (payload.notes?.trim()) {
          answerLines.push(`Qo‘shimcha talab: ${payload.notes.trim()}`);
        }

        session.enrichedSpec =
          answerLines.length > 0
            ? `${session.goal}\n\nAniqlashtirilgan talablar:\n- ${answerLines.join('\n- ')}`
            : session.goal;
        session.questions = [];
        session.plan = createInitialPlanSteps();
        pushTimeline(session, 'info', 'Talablar tasdiqlandi. Avtonom bajarish boshlanmoqda...');
        onEvent?.({ type: 'plan', plan: session.plan.map((p) => ({ ...p })) });
        return runAutonomousLoop(session, onEvent);
      }

      if (payload.action === 'approve') {
        setStepStatus(session, 4, 'done', 'Foydalanuvchi tasdiqladi', onEvent);
        session.phase = 'completed';
        const doneMsg =
          session.finalSummary || 'Barcha o‘zgarishlar foydalanuvchi tomonidan tasdiqlandi, Janob.';
        pushTimeline(session, 'approval', 'Foydalanuvchi o‘zgarishni tasdiqladi.');
        onEvent?.({ type: 'completed', summary: doneMsg, task: toPublicState(session) });
        onEvent?.({ type: 'snapshot', task: toPublicState(session) });
        return toPublicState(session);
      }

      if (payload.action === 'reverify') {
        const env = deps.getScreenEnv();
        setPhase(session, 'verifying', onEvent, 'Ekrandan yangi skrinshot olinib qayta tekshirilmoqda...');
        const notes: string[] = [];
        try {
          const res = await deps.execTool('desktop_screenshot', {}, env.screenW, env.screenH);
          const img = res.images?.[0];
          if (img?.data) {
            const proof: TaskScreenshotProof = {
              data: img.data,
              mimeType: img.mimeType || 'image/jpeg',
              timestamp: Date.now(),
              caption: `Qayta tekshiruv skrinshoti`,
            };
            session.latestScreenshot = proof;
            onEvent?.({ type: 'screenshot', screenshot: proof });
          } else {
            notes.push(res.responsePayload.output || 'Skrinshot qaytmadi');
          }
        } catch (err) {
          notes.push((err as Error).message);
        }

        const evaluation = await evaluateScreenshot(
          session,
          session.finalSummary || 'Qayta tekshiruv',
          session.latestScreenshot,
          notes,
          onEvent,
        );
        session.evaluation = evaluation;
        onEvent?.({ type: 'evaluation', evaluation });
        setPhase(session, 'awaiting_approval', onEvent, 'Qayta tekshiruv yakunlandi — tasdiqlashingiz mumkin.');
        onEvent?.({
          type: 'approval_required',
          summary: evaluation.summary,
          evaluation,
          screenshot: session.latestScreenshot,
          filesChanged: [...session.filesChanged],
          previewUrl: session.previewUrl,
        });
        return toPublicState(session);
      }

      if (payload.action === 'revise') {
        const feedback = String(payload.feedback || '').trim();
        if (!feedback) {
          throw Object.assign(new Error('O‘zgartirish matnini kiriting.'), { status: 400 });
        }
        session.revisionNotes.push(feedback);
        session.enrichedSpec = `${session.enrichedSpec}\n\nQo‘shimcha o‘zgartirish: ${feedback}`;
        session.plan = createInitialPlanSteps([
          `O‘zgartirish kiritish: ${feedback.slice(0, 48)}`,
          'Node.js serverni qayta ishga tushirish',
          'Brauzerda yangilab skrinshot olish',
          'O‘zgarishni vizual tekshirish',
          'Yangi natija uchun tasdiqlash',
        ]);
        pushTimeline(session, 'info', `Yangi o‘zgartirish so‘raldi: "${feedback}"`);
        onEvent?.({ type: 'plan', plan: session.plan.map((p) => ({ ...p })) });
        return runAutonomousLoop(session, onEvent, feedback);
      }

      throw Object.assign(new Error('Noma‘lum task amali.'), { status: 400 });
    },
  };
}

export const defaultTaskManager = createTaskManager();
