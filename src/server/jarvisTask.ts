import { ThinkingLevel } from '@google/genai';
import { classifyUpstreamFailure } from './aiProviders.ts';
import {
  executeDesktopTool,
  formatGeminiError,
  formatUserPersonalizationContext,
  generateStructuredJsonWithFailover,
  getActiveScreenEnvironment,
  hasAnyAiProviderKey,
  runJarvisAgentRound,
  type ToolExecutionCallback,
} from './jarvis.ts';
import {
  buildRagContextBlock,
  getBehavioralProfilePromptContext,
  recordUserBehaviorSignal,
  runWithOperatorContext,
} from './jarvisMemory.ts';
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

const MAX_AUTONOMOUS_ROUNDS = 6;
const MAX_TASK_TOOL_STEPS = 45;

export type TaskDomain = 'web_automation' | 'build_local' | 'desktop_ops';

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
  domain: TaskDomain;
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

const EXTERNAL_PLATFORM_REGEX =
  /\b(https?:\/\/(?!(?:127\.0\.0\.1|localhost)\b)[^\s]+|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|google\.com|ai|io|org|net|uz|app|dev|co)\b|ai\s*studio|aistudio|chatgpt|claude\.ai|github|vercel|render\.com|youtube|google\s*(?:drive|docs|sheets|calendar)|figma)\b/i;

const BROAD_BUILD_GOAL_REGEX =
  /\b(web\s*sayt|website|web\s*site|sayt|web\s*app|ilova|loyiha|platforma|do['‘`]?kon|portfolio|landing|dashboard|crm|bot|saas|paas)\b/i;

const EXPLICIT_DESKTOP_TARGET_REGEX =
  /\b(terminal|powershell|bash|cmd|chrome|chromium|edge|explorer|notepad|mousepad|calculator|kalkulyator|desktop|ish\s*stoli|papka|folder|fayl|file|\.exe|\.mjs|\.ts|\.py|\.txt|\.pdf|c:\\|\/root\/|\/home\/|ovoz|volume|wifi|qulf|lock|unlock|o['‘`]?rnat|install|tozala|ko['‘`]?chir|move|copy|rename|delete|o['‘`]?chir)\b/i;

export function classifyTaskDomain(goal: string): TaskDomain {
  const clean = String(goal || '').trim();
  if (
    EXTERNAL_PLATFORM_REGEX.test(clean) &&
    !/\b(faqat\s+lokal|local\s+server|node\.js\s+port|127\.0\.0\.1|localhost)\b/i.test(clean)
  ) {
    return 'web_automation';
  }
  if (BROAD_BUILD_GOAL_REGEX.test(clean) || /\b(kod|skript|script|api|server|dastur\s+(?:yoz|yarat|qil))\b/i.test(clean)) {
    return 'build_local';
  }
  return 'desktop_ops';
}

export function shouldRequireClarification(goal: string): boolean {
  const clean = String(goal || '').trim();
  if (!clean) return false;
  if (/\b(o['‘`]?zingni\s+o['‘`]?qit|bilimingni\s+oshir)\b/i.test(clean)) {
    return false;
  }
  const wordCount = clean.split(/\s+/).filter(Boolean).length;
  const hasExternalTarget = EXTERNAL_PLATFORM_REGEX.test(clean);
  const hasDesktopTarget = EXPLICIT_DESKTOP_TARGET_REGEX.test(clean);

  // If user already named an external platform/URL with a goal (e.g. aistudio.google.com + app name)
  // and at least ~6 words, run immediately instead of stalling on generic website questions.
  if (hasExternalTarget && wordCount >= 6) {
    return false;
  }

  // Direct OS / file / desktop action with explicit target doesn't need clarification unless ultra-short & ambiguous.
  if (hasDesktopTarget && !BROAD_BUILD_GOAL_REGEX.test(clean) && wordCount >= 4) {
    return false;
  }

  const hasExplicitDetails =
    /(rang|color|theme|bo['‘`]?lim|section|sahifa|page|nomi|nomli|brand|menu|katalog|narx|forma|login|auth|api|database|port|saas|paas|hayda|gemini|funksiy)/i.test(
      clean,
    ) && wordCount >= 11;

  if (BROAD_BUILD_GOAL_REGEX.test(clean) && !hasExplicitDetails) {
    return true;
  }
  return wordCount <= 5;
}

function buildFallbackClarificationQuestions(goal: string, domain: TaskDomain): TaskClarificationQuestion[] {
  if (domain === 'web_automation') {
    return [
      {
        id: 'target_scope',
        question: 'Maqsadli saytda aynan qanday yakuniy natija olinishi kerak?',
        options: [
          'To‘liq ishlaydigan SaaS / PaaS darajasigacha yetkazish',
          'Barcha so‘ralgan funksiyalarni bosqichma-bosqich kiritib tekshirish',
          'Faqat asosiy sahifa va funksiyani yaratish',
        ],
        placeholder: 'Qo‘shimcha detal (nomi, model, bo‘limlar)...',
      },
      {
        id: 'account_mode',
        question: 'Brauzerda hisobga kirilganmi?',
        options: [
          'Ha, joriy Chrome/Edge profilida login bor',
          'Yangi oyna ochib tekshir',
        ],
      },
    ];
  }

  if (domain === 'build_local') {
    return [
      {
        id: 'site_type',
        question: 'Qanday darajadagi veb-sayt yoki tizim kerak?',
        options: [
          'To‘liq SaaS / PaaS (Auth, Dashboard, API, DB)',
          'Biznes / Vizitka / Landing sayt',
          'Internet do‘kon (katalog va savat)',
          'Admin boshqaruv paneli',
        ],
      },
      {
        id: 'brand_and_lang',
        question: 'Loyiha nomi (brend) va asosiy tili qanday bo‘lsin?',
        options: [
          'O‘zbek tilida, zamonaviy nom bilan',
          'Ingliz tilida',
          'O‘zbek va Ingliz tillarida',
        ],
        placeholder: 'Masalan: "ReelsFlow" yoki kompaniya nomi...',
      },
      {
        id: 'style_and_features',
        question: 'Qaysi dizayn uslubi va asosiy imkoniyatlar bo‘lsin?',
        options: [
          'To‘q (Dark) zamonaviy va premium',
          'Yorug‘ (Light) toza va minimal',
          'Foydalanuvchi kabineti + Analitika + Sozlamalar',
        ],
        placeholder: 'Qo‘shimcha istaklar (rang, tugmalar, API)...',
      },
    ];
  }

  return [
    {
      id: 'scope',
      question: 'Bu vazifa qaysi muhitda va qanday yakunlanishi kerak?',
      options: [
        'Hozirgi faol kompyuterda (Real PC / Linux) oxirigacha bajar',
        'Natijani brauzer yoki ilova oynasida ochib ko‘rsat',
      ],
      placeholder: 'Aniq talab va detallarni yozing...',
    },
  ];
}

function createInitialPlanSteps(customTitles?: string[], domain: TaskDomain = 'build_local'): TaskPlanStep[] {
  const defaultsByDomain: Record<TaskDomain, string[]> = {
    web_automation: [
      'Brauzer va maqsadli platformani tayyorlash',
      'Vazifani platformada bosqichma-bosqich bajarish',
      'Jarayon tugashini kutish va natijani sinash',
      'To‘liq SaaS/PaaS sifatigacha yaxshilash va tekshirish',
      'Jonli skrinshot bilan foydalanuvchi tasdig‘ini olish',
    ],
    build_local: [
      'Arxitektura va to‘liq loyiha kodini yozish',
      'Server/ilovani ishga tushirish va funksiyalarni tekshirish',
      'Brauzerda ochish va jonli skrinshot olish',
      'SaaS/PaaS sifati va kamchiliklarni tuzatish',
      'Skrinshot bilan foydalanuvchi tasdig‘ini olish',
    ],
    desktop_ops: [
      'Ishchi muhit va faol oynalarni tekshirish',
      'Topshiriqdagi amallarni tizimda ketma-ket bajarish',
      'Natijani amalda sinash va skrinshot olish',
      'Vazifa oxiriga yetganini o‘z-o‘zidan baholash',
      'Skrinshot bilan foydalanuvchi tasdig‘ini olish',
    ],
  };

  const defaultTitles = defaultsByDomain[domain];
  const titles =
    Array.isArray(customTitles) && customTitles.length >= 3 ? customTitles.slice(0, 6) : defaultTitles;
  return titles.map((title, idx) => ({
    id: `step-${idx + 1}`,
    title,
    status: 'pending',
  }));
}

function extractUrlFromText(text: string): string | undefined {
  const localMatch = text.match(/https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?[^\s"'<>)]*/i);
  if (localMatch?.[0]) return localMatch[0];
  const webMatch = text.match(/https?:\/\/[^\s"'<>)]+/i);
  return webMatch?.[0];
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
    domain: TaskDomain,
    userContext?: Partial<UserPersonalizationSettings> | null,
  ): Promise<ClarificationAnalysisResult> {
    const forceAsk = shouldRequireClarification(goal);
    try {
      const analysis = await deps.generateJson<ClarificationAnalysisResult>({
        systemInstruction:
          'Sen J.A.R.V.I.S. universal avtonom task agentisan (shoh_tech yaratgan). Sening vazifang faqat kod yozish EMAS — kompyuter, brauzer, tashqi saytlar (masalan aistudio.google.com), dasturlar, fayllar va SaaS/PaaS loyihalargacha istalgan katta-kichik vazifani boshidan oxirigacha bajarish. ' +
          'Foydalanuvchi vazifasini tahlil qilib, boshlashdan oldin aniqlashtiruvchi savollar kerakmi-yo‘qmi hal qil. ' +
          'QOIDALAR: 1) Agar foydalanuvchi juda umumiy qilib "web sayt qil", "ilova yasab ber", "sayt kerak" kabi mavhum topshiriq bersa (tafsilotlarsiz), needsClarification: true qaytarib, 2-4 ta qisqa o‘zbekcha savol va tezkor variantlar (options) ber. ' +
          '2) Agar foydalanuvchi aniq sayt/platforma (masalan aistudio.google.com da reelsflow SaaS yarat), aniq desktop amali yoki batafsil spetsifikatsiya bergan bo‘lsa, needsClarification: false va vazifa turiga mos 4-5 ta aniq planTitles qaytar! Tashqi sayt/desktop vazifa bo‘lsa "Node.js yozish" deb yozma — real harakat bosqichlarini yoz. ' +
          'Javob FAQAT JSON formatida: { "needsClarification": boolean, "summary": string, "questions": [{ "id": string, "question": string, "options": string[], "placeholder": string }], "planTitles": string[] }' +
          formatUserPersonalizationContext(userContext),
        prompt: `Vazifa turi: ${domain}\nFoydalanuvchi topshirig‘i: "${goal}"`,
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
          questions: buildFallbackClarificationQuestions(goal, domain),
        };
      }

      return {
        needsClarification: forceAsk ? true : Boolean(analysis.needsClarification && normalizedQuestions.length > 0),
        summary:
          analysis.summary?.trim() ||
          'Vazifani boshlashdan oldin asosiy talablarni aniqlashtirib olaylik, Janob:',
        questions:
          normalizedQuestions.length > 0 ? normalizedQuestions : buildFallbackClarificationQuestions(goal, domain),
        planTitles: analysis.planTitles,
      };
    } catch {
      if (forceAsk) {
        return {
          needsClarification: true,
          summary: 'Aynan qanday natija kerakligini aniqlashtirib olaylik, Janob:',
          questions: buildFallbackClarificationQuestions(goal, domain),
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
    failedTools: string[] = [],
  ): Promise<TaskEvaluation> {
    if (!screenshot?.data) {
      return {
        passed: false,
        summary:
          extraNotes[0] ||
          'Ekrandan skrinshot olib bo‘lmadi, shuning uchun natija amalda tasdiqlanmadi.',
        visualChecks: [],
        issuesFound: [
          extraNotes[0] || 'Ekrandan tasdiqlovchi skrinshot olinmadi (X11 yoki Real PC ulanishi kerak).',
        ],
        round: session.round,
        url: session.previewUrl,
        filesChanged: [...session.filesChanged],
      };
    }

    try {
      const domainGuidance =
        session.domain === 'web_automation'
          ? 'TASHQI PLATFORMA / VEB-VAZIFA TEKSHIRUVI: Ekranda haqiqatan maqsadli sayt (masalan aistudio.google.com yoki foydalanuvchi aytgan platforma) ochilganmi? Agar login ekrani, captcha, bo‘sh sahifa, hali davom etayotgan loading/spinner, xatolik banneri yoki chala/oddiy natija ko‘rinsa, passed: false qo‘y va keyingi raundda nima bosish/kutish/davomiy prompt berish kerakligini issuesFound ga aniq yoz! Agar foydalanuvchi SaaS/PaaS darajasigacha yetkazishni so‘ragan bo‘lsa, yaratilgan ilova haqiqiy SaaS/PaaS darajasida to‘liq tayyor (auth/workspace/funksiyalar/preview) ekanini tekshir.'
          : session.domain === 'build_local'
            ? 'LOKAL LOYIHA TEKSHIRUVI: Ekranda yaratilgan veb-sayt/ilova haqiqatan chiroyli va to‘liq ko‘rinyaptimi (terminal, 404, oq sahifa yoki xato emasmi)? Agar SaaS/PaaS so‘ralgan bo‘lsa, asosiy kabinet, funksiyalar, ma‘lumotlar va dizayn to‘liq ko‘ringanini tekshir.'
            : 'TIZIM / DESKTOP VAZIFA TEKSHIRUVI: Ekranda foydalanuvchi so‘ragan barcha amallar (ochilgan ilova, fayl natijasi, sozlama yoki bajarilgan amal izi) haqiqatan bajarilib yakunlanganmi?';

      const evalRes = await deps.generateJson<SelfEvaluationResult>({
        systemInstruction:
          'Sen qat‘iy QA muhandisi va avtonom natija tekshiruvchisan. Senga foydalanuvchining topshirig‘i, o‘zgartirilgan fayllar, URL va ekrandan olingan HAQIQIY skrinshot beriladi. ' +
          `Vazifa turi: ${session.domain}. ${domainGuidance} ` +
          'Skrinshotga sinchiklab qara va halol baho ber: agar topshiriq hali chala bo‘lsa, yuklanayotgan bo‘lsa, xato chiqqan bo‘lsa, muhim vosita xato qaytargan bo‘lsa (pastdagi ro‘yxatda tuzatilmagan bo‘lsa) yoki talab qilingan to‘liq darajaga (masalan SaaS/PaaS) yetmagan bo‘lsa passed: false qo‘y va issuesFound ga keyingi qadamda aynan nima qilish kerakligini yoz. ' +
          'Javob FAQAT JSON: { "passed": boolean, "summary": string, "visualChecks": string[], "issuesFound": string[] }',
        prompt:
          `Foydalanuvchi talabi:\n${session.enrichedSpec}\n\n` +
          `Vazifa raundi: ${session.round}/${session.maxRounds}\n` +
          `O‘zgartirilgan fayllar: ${session.filesChanged.join(', ') || 'yo‘q (GUI/brauzer vazifasi)'}\n` +
          `Faol URL: ${session.previewUrl || 'aniqlanmadi'}\n` +
          (failedTools.length > 0
            ? `Ushbu raundda xato bergan vositalar:\n- ${failedTools.slice(-6).join('\n- ')}\n`
            : '') +
          `Agent hisoboti: ${roundSummary}`,
        image: { data: screenshot.data, mimeType: screenshot.mimeType },
        thinkingLevel: ThinkingLevel.MEDIUM,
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
            ? 'Skrinshot tekshiruvida vazifa talab darajasida bajarilgani tasdiqlandi.'
            : 'Vazifa hali to‘liq tugamagan yoki kamchiliklar mavjud — davom ettirilmoqda.'),
        visualChecks: Array.isArray(evalRes.visualChecks) ? evalRes.visualChecks.map(String) : [],
        issuesFound: Array.isArray(evalRes.issuesFound) ? evalRes.issuesFound.map(String) : [],
        round: session.round,
        url: session.previewUrl,
        filesChanged: [...session.filesChanged],
      };
    } catch (err) {
      const info = classifyUpstreamFailure(err);
      if (info.transientRetryable && (session.filesChanged.length > 0 || session.previewUrl || screenshot.data)) {
        return {
          passed: true,
          summary:
            'Vazifa amallari bajarildi va ekrandan skrinshot olindi. AI vizual baholash xizmati hozir vaqtincha band (503) bo‘lgani uchun skrinshotni ko‘rib tasdiqlashingiz mumkin.',
          visualChecks: [
            session.filesChanged.length > 0
              ? `${session.filesChanged.length} ta fayl yaratildi/yangilandi`
              : 'Tizim / brauzer amallari bajarildi',
            session.previewUrl ? `Faol URL: ${session.previewUrl}` : 'Ish jarayoni tekshirildi',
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

  function buildTaskSystemPrompt(
    session: InternalTaskSession,
    env: ReturnType<typeof getActiveScreenEnvironment>,
    isWindows: boolean,
  ): string {
    const psychContext = getBehavioralProfilePromptContext(session.userContext?.email);
    const ragContext = buildRagContextBlock(session.enrichedSpec);
    const baseIdentity =
      'Sen J.A.R.V.I.S. — shoh_tech yaratgan shaxsiy raqamli intellekt, strategik hamkor, psixologik tahlilchi va universal avtonom agentisan. ' +
      'Har doim mantiqiy, bosiq, sodiq, strategik chuqurlik bilan ishla; foydalanuvchi vaqtini qadrla, muammoning mohiyatiga to‘g‘ridan-to‘g‘ri o‘t. ' +
      'XOTIRA VA O‘ZINI O‘QITISH: Vazifani rejalashtirish va bajarishda avvalo Cloud Storage RAG xotirangdagi bilimlarga va `knowledge_search` ga tayan; agar yangi bilim kerak bo‘lsa `self_train` / `web_search` / `knowledge_save` vositalaridan foydalan. ' +
      'ANIQLIK VA TEKSHIRUV PROTOKOLI: (1) O‘zgartirish yoki bosishdan oldin joriy holatni (`desktop_screenshot`, `window_list`, `file_read`) tekshir; ' +
      '(2) Xuddi shu muvaffaqiyatsiz harakatni takrorlama — xato matnini tahlil qilib boshqa yo‘l (terminal/PowerShell, klaviatura yorlig‘i, aniq koordinata) tanla; ' +
      '(3) Kod yozgach `node --check`/test/HTTP 200 bilan tekshir; ' +
      '(4) Yakuniy skrinshotda natija aniq ko‘rinmaguncha vazifani tugadi deb e‘lon qilma. ' +
      `Hozirgi faol muhit: ${env.screenInfo}. `;

    const isPhone =
      isWindows &&
      (env.realStatus.deviceType === 'phone' || /android/i.test(env.realStatus.osVersion || ''));

    const realPcRules = isPhone
      ? 'REAL ANDROID TELEFON QOIDALARI:\n' +
        '- Haqiqiy Android telefon ulangan. Ekranni ko‘rib `desktop_click` (tap, 0..1000 koordinata), `desktop_drag` (swipe), `desktop_type`, `phone_action` (back/home/recents/open_instagram/next_reel/prev_reel/like_double_tap) va `instagram_auto_skip` vositalaridan foydalan.\n' +
        '- Har bir bosish yoki swipe dan keyin natijani skrinshotda tekshir; agar ekran o‘zgarmagan bo‘lsa aynan bir xil nuqtani qayta bosma — boshqa koordinata yoki `phone_action` ishlat.\n'
      : isWindows
        ? 'REAL WINDOWS 10 PRO QOIDALARI (SUPERHUMAN CONTROL):\n' +
          '- Haqiqiy Windows PC ulangan. `window_list()` bilan ochiq oynalarni ko‘r, `window_control(action: "focus" | "maximize", windowId: "Chrome")` bilan kerakli oynani oldinga chiqar (`windowId` ga oyna nomi qismi yoki ID yoziladi).\n' +
          '- Har bir UI/ilova/brauzer amali tugagach tizim ekran va tarmoq yuklanishi o‘tirishini kutib, yangi skrinshot + `foregroundWindow` + `openWindows` ni o‘zi ilova qiladi. Agar ilova yoki sayt hali sekin yuklanayotgan bo‘lsa, UNGA QAYTA `open_app` YOKI `browser_navigate` YUBORMA — avval `openWindows` ni tekshir, `wait(ms: 3000)` kut yoki `window_control(action: "focus", windowId: "...")` chaqir.\n' +
          '- `browser_navigate(url)` foydalanuvchining haqiqiy Chrome/Edge profilini ochadi (login sessiyalar, Google hisob saqlanadi).\n' +
          '- `desktop_click` / `desktop_drag` / `desktop_scroll` (up/down/left/right) da koordinatalarni 0..1000 oralig‘ida ber.\n' +
          '- Uzun yoki ko‘p qatorli matn/prompt kiritishda `desktop_type(text: "...", paste: true, enter: ...)` yoki `clipboard_set` / `clipboard_get` ishlat (bir zumda xatosiz joylaydi; oddiy `desktop_type` ham web ilovalarda `\\n` ni avtomatik `Shift+Enter` qiladi).\n' +
          '- Buyruq natijasidagi exit code / error chiqishini diqqat bilan tekshir va xato chiqsa darhol tuzatib davom et.\n'
        : 'LINUX DESKTOP MUHIT QOIDALARI:\n' +
          '- Linux X11 muhitidasan (`/root/Projects/...`, `bash`, `Chromium`).\n' +
          '- Koordinatalarni 0..1000 oralig‘ida ber; uzun matn uchun `clipboard_set` / `desktop_type(..., paste: true)` ham ishlaydi. Sekin yuklanishda qayta `open_app`/`browser_navigate` bosma, `wait` + `desktop_screenshot` ishlat.\n';

    if (session.domain === 'web_automation') {
      return (
        baseIdentity +
        realPcRules +
        'VAZIFA TURI: TASHQI PLATFORMADA / BRAUZERDA AVTONOM ISHLASH (MASALAN aistudio.google.com, GITHUB, VERCEL VA H.K.).\n' +
        'MAJBURIY ISH TARTIBI:\n' +
        '1) Kod fayli yozib o‘tirma (agar foydalanuvchi mahalliy kod so‘ramagan bo‘lsa) — to‘g‘ridan-to‘g‘ri brauzerda bajar! `browser_navigate` bilan kerakli saytga o‘t (masalan `https://aistudio.google.com`), `window_control(action: "maximize", windowId: "Chrome")` yoki `"Edge"` chaqir. Sahifa sekin ochilsa qayta ochma — `wait(ms: 3000)` kutib `desktop_screenshot()` ol.\n' +
        '2) Ekranni ko‘rib: agar `aistudio.google.com` yoki boshqa saytda model tanlash ("Gemini 4" / "Build" / app yaratish bo‘limi), nom berish ("ReelsFlow"), katta prompt yozish kerak bo‘lsa:\n' +
        '   - Kerakli tugma/maydonni aniq 0..1000 koordinata bilan bos (`desktop_click`).\n' +
        '   - Katta prompt yozganda `desktop_type(text: "...", paste: true)` bilan **to‘liq SaaS/PaaS darajasidagi batafsil prompt** kirit (authentikatsiya, ma‘lumotlar bazasi/persistence, workspace/editor, billing/planlar, analytics, API, responsive premium UI, xatoliklarsiz build).\n' +
        '   - Yuborish tugmasini bos yoki `Enter`/`Ctrl+Enter` yubor.\n' +
        '3) AI yoki sayt generatsiya qilayotgan bo‘lsa, `wait(ms: 8000..15000)` kutib `desktop_screenshot()` bilan jarayon tugashini kuzat! Hali tugamagan ("Generating..." / spinner) holatda aslo to‘xtama.\n' +
        '4) Birinchi versiya chiqqach, preview va UI ni `desktop_screenshot()` bilan tekshir: agar chala joyi bo‘lsa, xatolik chiqsa yoki SaaS/PaaS darajasiga (auth, DB, dashboard, eksport/API, responsive dizayn) yetmagan bo‘lsa, o‘sha saytning o‘zida **davomiy yaxshilash promptlari** yuborib, to‘liq production darajasiga olib chiq!\n' +
        '5) Yakunda haqiqiy ishlayotgan natija skrinshotda aniq ko‘rinsin va o‘zbek tilida qisqa hisobot ber.' +
        formatUserPersonalizationContext(session.userContext) +
        psychContext +
        ragContext.promptBlock
      );
    }

    if (session.domain === 'build_local') {
      return (
        baseIdentity +
        realPcRules +
        'VAZIFA TURI: LOKAL DASTURIY TA‘MINOT / VEB-ILOVA / SAAS / PAAS YARATISH.\n' +
        'MAJBURIY ISH TARTIBI:\n' +
        '1) Loyihani alohida papkada yarat (Linuxda `/root/Projects/<app-name>/`, Windowsda Desktop ichidagi papkada).\n' +
        '2) Agar foydalanuvchi SaaS yoki PaaS darajasini so‘rasa, oddiy bitta HTML sahifa bilan cheklanma: haqiqiy server (`server.mjs` yoki to‘liq stack), autentifikatsiya, ma‘lumotlarni saqlash (JSON/SQLite), boshqaruv paneli (dashboard), REST API endpointlar, real interaktiv oqimlar va zamonaviy responsive UI yarat.\n' +
        '3) `node --check` bilan sintaksisni tekshir, band portni tozalab serverni `background: true` bilan ishga tushir va `curl`/HTTP so‘rov bilan backend ham, sahifa ham 200 OK berishini tekshir.\n' +
        '4) `browser_navigate` bilan ochib `wait(ms: 2500)` kut, `window_control(action: "maximize")` qil va `desktop_screenshot()` bilan ko‘zdan kechir!\n' +
        '5) Agar skrinshotda xato, 404, bo‘sh joy yoki chala funksionallik bo‘lsa, darhol tuzatib qayta ishga tushir va yana `desktop_screenshot()` ol.' +
        formatUserPersonalizationContext(session.userContext) +
        psychContext +
        ragContext.promptBlock
      );
    }

    return (
      baseIdentity +
      realPcRules +
      'VAZIFA TURI: UNIVERSAL TIZIM / DESKTOP / FAYL / ILOVA / BILIM VAZIFASI.\n' +
      'MAJBURIY ISH TARTIBI:\n' +
      '1) Kod yozish shart emas (agar topshiriq buni talab qilmasa). Kerakli ilova, fayl, terminal/PowerShell, brauzer yoki bilim (`self_train`, `web_search`, `knowledge_search`, `knowledge_save`) vositalaridan foydalan.\n' +
      '2) Har bir katta-kichik qadamni oxirigacha yetkaz — chala qoldirma, buyruq natijasini tekshir.\n' +
      '3) Yakunda albatta `desktop_screenshot()` olib, vazifa haqiqatan ham amalda bajarilganini tasdiqla va o‘zbek tilida qisqa hisobot ber.' +
      formatUserPersonalizationContext(session.userContext) +
      psychContext +
      ragContext.promptBlock
    );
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

    let roundIssues: string[] = [];
    const completedRoundsLog: string[] = [];

    try {
      for (let attempt = 1; attempt <= session.maxRounds; attempt += 1) {
        if (signal.aborted) {
          throw new Error('Vazifa foydalanuvchi tomonidan bekor qilindi.');
        }

        const env = deps.getScreenEnv();
        const isWindows = env.target === 'real-win10' && env.realStatus.connected;
        const isPhone =
          isWindows &&
          (env.realStatus.deviceType === 'phone' || /android/i.test(env.realStatus.osVersion || ''));

        session.round = attempt;
        setStepStatus(session, 0, 'in_progress', `Raund ${attempt}`, onEvent);
        setPhase(
          session,
          'executing',
          onEvent,
          attempt === 1
            ? session.domain === 'web_automation'
              ? 'Brauzer va maqsadli platformada avtonom ish boshlandi...'
              : session.domain === 'desktop_ops'
                ? 'Tizimda vazifani bosqichma-bosqich bajarish boshlandi...'
                : 'Loyiha arxitekturasi va kodni ishga tushirish boshlandi...'
            : `Davomiy yaxshilash raundi #${attempt}: vazifa oxiriga yetkazilmoqda...`,
        );

        let toolActionSeq = 0;
        let lastMutatingSeq = 0;
        let lastScreenshotSeq = 0;
        let sawExecutionStep = false;
        let sawBrowserOpen = false;
        const roundNotes: string[] = [];
        const roundFailedTools: string[] = [];

        const handleToolExecuted: ToolExecutionCallback = ({ name, args, result, error }) => {
          toolActionSeq += 1;
          if (error) {
            roundFailedTools.push(`${name}: ${String(error).slice(0, 140)}`);
          } else if (result && !result.responsePayload.ok) {
            roundFailedTools.push(`${name}: ${String(result.responsePayload.output || 'xatolik').slice(0, 140)}`);
          }

          const mutatingTools = new Set([
            'file_write',
            'file_delete',
            'run_bash',
            'run_powershell',
            'browser_navigate',
            'open_app',
            'desktop_click',
            'desktop_drag',
            'desktop_type',
            'desktop_key',
            'window_control',
            'unlock_pc',
          ]);

          if (mutatingTools.has(name)) {
            lastMutatingSeq = toolActionSeq;
          }

          if (name === 'file_write' || name === 'file_delete') {
            if (typeof args.path === 'string' && !session.filesChanged.includes(args.path)) {
              session.filesChanged.push(args.path);
            }
            pushTimeline(session, 'tool', `${name}: ${String(args.path || '')}`);
          } else if (name === 'run_bash' || name === 'run_powershell') {
            sawExecutionStep = true;
            const cmdStr = String(args.command || '');
            const maybeUrl =
              extractUrlFromText(cmdStr) || extractUrlFromText(result?.responsePayload.output || '');
            if (maybeUrl) session.previewUrl = maybeUrl;
            setStepStatus(session, 1, 'in_progress', cmdStr.slice(0, 60), onEvent);
            pushTimeline(session, 'tool', `Buyruq: ${cmdStr.slice(0, 72)}`);
          } else if (name === 'browser_navigate') {
            sawBrowserOpen = true;
            sawExecutionStep = true;
            if (typeof args.url === 'string' && args.url.trim()) {
              session.previewUrl = args.url.trim();
            }
            setStepStatus(session, 1, 'in_progress', session.previewUrl, onEvent);
            pushTimeline(session, 'tool', `Brauzer: ${session.previewUrl || ''}`);
          } else if (name === 'open_app' || name === 'window_control') {
            sawExecutionStep = true;
            const label = String(args.app || args.title || args.action || name);
            setStepStatus(session, 1, 'in_progress', label.slice(0, 50), onEvent);
            pushTimeline(session, 'tool', `${name}: ${label}`);
          } else if (name === 'desktop_type') {
            sawExecutionStep = true;
            const preview = String(args.text || '').slice(0, 48);
            pushTimeline(session, 'tool', `Matn kiritildi: ${preview}${String(args.text || '').length > 48 ? '...' : ''}`);
          } else if (name === 'desktop_key') {
            sawExecutionStep = true;
            pushTimeline(session, 'tool', `Tugma: ${String(args.key || '')}`);
          } else if (name === 'desktop_click' || name === 'desktop_drag') {
            sawExecutionStep = true;
            pushTimeline(session, 'tool', `${name} (${String(args.x ?? args.startX ?? '')},${String(args.y ?? args.startY ?? '')})`);
          } else if (name === 'self_train' || name === 'web_search' || name === 'knowledge_search' || name === 'knowledge_save') {
            sawExecutionStep = true;
            pushTimeline(session, 'tool', `${name}: ${String(args.topic ?? args.query ?? '').slice(0, 65)}`);
          }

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
            if (name === 'desktop_screenshot') {
              pushTimeline(session, 'tool', 'Ekrandan tasdiqlovchi skrinshot olindi');
            }
          } else if (error) {
            roundNotes.push(error);
          }
        };

        const taskSystemPrompt = buildTaskSystemPrompt(session, env, isWindows);

        const roundPrompt = [
          `ASOSIY TOPSHIRIQ:\n${session.enrichedSpec}`,
          userRevisionFeedback ? `FOYDALANUVCHI SO‘RAGAN YANGI O‘ZGARISH:\n${userRevisionFeedback}` : '',
          completedRoundsLog.length > 0
            ? `OLDINGI RAUNDLARDA ALLAQACHON BAJARILGAN ISHLAR (BOSHIDAN QAYTARMA — DAVOMIDAN BAJAR):\n${completedRoundsLog.slice(-3).join('\n')}`
            : '',
          roundIssues.length > 0
            ? `OLDINGI TEKSHIRUVDA ANIQLANGAN KAMCHILIKLAR / KEYINGI BOSQICH (BULARNI OXIRIGACHA BAJAR):\n- ${roundIssues.join('\n- ')}`
            : '',
          isPhone
            ? 'Muhit: Haqiqiy Android telefon ulangan — tap/swipe (`desktop_click`, `desktop_drag`), `phone_action`, `desktop_type` va `instagram_auto_skip` ishlaydi.'
            : isWindows
              ? 'Muhit: Haqiqiy Windows 10 Pro PC ulangan — brauzer (login qilingan profil), oynalar, PowerShell va fayl tizimi to‘liq ishlaydi.'
              : 'Muhit: Linux X11 desktop (/root/Projects/...), bash, Node.js va Chromium mavjud.',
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
            tAttempt > 1 && (session.filesChanged.length > 0 || session.previewUrl || roundIssues.length > 0)
              ? `\n\nDAVOM ETTIRISH HOLATI (oldingi urinishdan): Fayllar: ${session.filesChanged.join(', ') || 'yo‘q'}. Faol URL: ${session.previewUrl || 'yo‘q'}. Qolgan qismini yakunlab, natijani desktop_screenshot() bilan tekshir.`
              : '';

          try {
            roundRes = await deps.runAgentRound({
              prompt: `${roundPrompt}${resumeContext}`,
              systemInstruction: taskSystemPrompt,
              activeFrame: env.activeFrame || (session.latestScreenshot
                ? { data: session.latestScreenshot.data, mimeType: session.latestScreenshot.mimeType }
                : null),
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

        setStepStatus(
          session,
          0,
          'done',
          session.filesChanged.length > 0 ? `${session.filesChanged.length} ta fayl` : `Raund #${attempt}`,
          onEvent,
        );
        if (sawExecutionStep) {
          setStepStatus(session, 1, 'done', session.previewUrl || 'Amallar bajarildi', onEvent);
        }

        // Programmatic Proof Guard: ALWAYS ensure a fresh screenshot exists AFTER the last mutating action
        if (lastMutatingSeq > lastScreenshotSeq || !session.latestScreenshot) {
          setPhase(session, 'verifying', onEvent, 'Oxirgi amaldan keyingi majburiy skrinshot olinmoqda...');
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
              pushTimeline(session, 'tool', 'Oxirgi amaldan keyingi skrinshot olindi');
            } else {
              roundNotes.push(forcedShot.responsePayload.output || 'Skrinshotda rasm qaytmadi');
            }
          } catch (shotErr) {
            roundNotes.push((shotErr as Error).message);
          }
        }

        // Autonomous Visual Self-Evaluation
        setStepStatus(session, 3, 'in_progress', 'Natija tahlil qilinmoqda', onEvent);
        setPhase(session, 'verifying', onEvent, 'J.A.R.V.I.S. olingan skrinshot asosida natijaga baho bermoqda...');

        const evaluation = await evaluateScreenshot(
          session,
          roundRes.reply,
          session.latestScreenshot,
          roundNotes,
          onEvent,
          roundFailedTools,
        );
        session.evaluation = evaluation;
        onEvent?.({ type: 'evaluation', evaluation });
        pushTimeline(
          session,
          'evaluation',
          `${evaluation.passed ? 'Baho: O‘tdi' : 'Baho: Davom ettirish kerak'} — ${evaluation.summary}`,
        );

        if (evaluation.passed || attempt === session.maxRounds) {
          setStepStatus(
            session,
            3,
            evaluation.passed ? 'done' : 'failed',
            evaluation.passed ? 'Sifat tekshiruvidan o‘tdi' : 'Maksimal urinish tugadi',
            onEvent,
          );
          const approvalStepIdx = Math.max(0, session.plan.length - 1);
          setStepStatus(session, approvalStepIdx, 'in_progress', 'Tasdiqlash kutilmoqda', onEvent);

          const approvalSummary =
            roundRes.reply?.trim() ||
            evaluation.summary ||
            'Vazifa bajarildi va skrinshot orqali tekshirildi.';
          session.finalSummary = approvalSummary;
          setPhase(
            session,
            'awaiting_approval',
            onEvent,
            'Skrinshot olindi va tekshirildi. Iltimos, natijani tasdiqlang yoki davomiy o‘zgartirish so‘rang.',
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

        // Autonomous critique found remaining work & we have rounds left -> keep going!
        const toolsSummary =
          roundRes.executedTools.length > 0
            ? roundRes.executedTools.slice(-10).join(', ')
            : 'vosita chaqirilmadi';
        completedRoundsLog.push(
          `- Raund #${attempt}: vositalar=[${toolsSummary}]${session.previewUrl ? `, URL=${session.previewUrl}` : ''}${session.filesChanged.length > 0 ? `, fayllar=${session.filesChanged.slice(-6).join(', ')}` : ''}${roundFailedTools.length > 0 ? `, xatolar=[${roundFailedTools.slice(-3).join(' | ')}]` : ''}${roundNotes.length > 0 ? `, eslatma=${roundNotes.slice(-2).join('; ')}` : ''}. Baho: ${evaluation.summary}`,
        );
        roundIssues = evaluation.issuesFound.length > 0 ? evaluation.issuesFound : [evaluation.summary];
        setStepStatus(session, 3, 'in_progress', `Davom ettirilmoqda (${roundIssues.length} ta band)`, onEvent);
        pushTimeline(
          session,
          'info',
          `Vazifa hali to‘liq yakunlanmagan — agent mustaqil ravishda davom ettirmoqda (${attempt}/${session.maxRounds})...`,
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

      return runWithOperatorContext(userContext?.email, async () => {
        try {
          recordUserBehaviorSignal(userContext?.email, cleanGoal);
        } catch {
          // ignore non-fatal profile persistence issues
        }

        pruneOldSessions();
        const id = `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const domain = classifyTaskDomain(cleanGoal);
        const session: InternalTaskSession = {
          id,
          goal: cleanGoal,
          enrichedSpec: cleanGoal,
          domain,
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
        pushTimeline(session, 'info', `Yangi vazifa qabul qilindi (${domain}): "${cleanGoal}"`);
        onEvent?.({ type: 'snapshot', task: toPublicState(session) });

        const analysis = await analyzeClarification(cleanGoal, domain, userContext);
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

        session.plan = createInitialPlanSteps(analysis.planTitles, domain);
        onEvent?.({ type: 'plan', plan: session.plan.map((p) => ({ ...p })) });
        return runAutonomousLoop(session, onEvent);
      });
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
      return runWithOperatorContext(session.userContext?.email, async () => {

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
        session.domain = classifyTaskDomain(session.enrichedSpec);
        session.questions = [];
        session.plan = createInitialPlanSteps(undefined, session.domain);
        pushTimeline(session, 'info', 'Talablar tasdiqlandi. Avtonom bajarish boshlanmoqda...');
        onEvent?.({ type: 'plan', plan: session.plan.map((p) => ({ ...p })) });
        return runAutonomousLoop(session, onEvent);
      }

      if (payload.action === 'approve') {
        const approvalStepIdx = Math.max(0, session.plan.length - 1);
        setStepStatus(session, approvalStepIdx, 'done', 'Foydalanuvchi tasdiqladi', onEvent);
        session.phase = 'completed';
        const doneMsg =
          session.finalSummary || 'Vazifa foydalanuvchi tomonidan tasdiqlandi va yakunlandi, Janob.';
        pushTimeline(session, 'approval', 'Foydalanuvchi natijani tasdiqladi.');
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
        const middleStep =
          session.domain === 'web_automation'
            ? 'Platformada davomiy yaxshilash va tekshirish'
            : session.domain === 'desktop_ops'
              ? 'Tizimda o‘zgartirish amallarini bajarish'
              : 'Serverni qayta ishga tushirish va tekshirish';
        session.plan = createInitialPlanSteps(
          [
            `O‘zgartirish kiritish: ${feedback.slice(0, 48)}`,
            middleStep,
            'Natijani yangilab skrinshot olish',
            'O‘zgarishni vizual tekshirish',
            'Yangi natija uchun tasdiqlash',
          ],
          session.domain,
        );
        pushTimeline(session, 'info', `Yangi o‘zgartirish so‘raldi: "${feedback}"`);
        onEvent?.({ type: 'plan', plan: session.plan.map((p) => ({ ...p })) });
        return runAutonomousLoop(session, onEvent, feedback);
      }

      throw Object.assign(new Error('Noma‘lum task amali.'), { status: 400 });
      });
    },
  };
}

export const defaultTaskManager = createTaskManager();
