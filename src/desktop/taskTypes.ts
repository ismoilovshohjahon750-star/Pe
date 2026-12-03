export type JarvisAssistantMode = 'chat' | 'task';

export type TaskPhase =
  | 'idle'
  | 'clarifying'
  | 'executing'
  | 'verifying'
  | 'awaiting_approval'
  | 'completed'
  | 'failed';

export interface TaskClarificationQuestion {
  id: string;
  question: string;
  options: string[];
  placeholder?: string;
}

export interface TaskPlanStep {
  id: string;
  title: string;
  status: 'pending' | 'in_progress' | 'done' | 'failed';
  detail?: string;
}

export interface TaskScreenshotProof {
  data: string;
  mimeType: string;
  timestamp: number;
  caption: string;
}

export interface TaskEvaluation {
  passed: boolean;
  summary: string;
  visualChecks: string[];
  issuesFound: string[];
  round: number;
  url?: string;
  filesChanged: string[];
}

export interface JarvisTaskTimelineEntry {
  id: string;
  kind: 'info' | 'tool' | 'evaluation' | 'approval' | 'error';
  text: string;
  timestamp: number;
}

export interface JarvisTaskSessionState {
  id: string;
  goal: string;
  enrichedSpec: string;
  phase: TaskPhase;
  round: number;
  maxRounds: number;
  clarificationSummary?: string;
  questions: TaskClarificationQuestion[];
  plan: TaskPlanStep[];
  timeline: JarvisTaskTimelineEntry[];
  filesChanged: string[];
  previewUrl?: string;
  latestScreenshot?: TaskScreenshotProof;
  evaluation?: TaskEvaluation;
  finalSummary?: string;
  error?: string;
}

export type JarvisTaskStreamEvent =
  | { type: 'snapshot'; task: JarvisTaskSessionState }
  | { type: 'phase'; phase: TaskPhase; round: number; message?: string }
  | { type: 'clarification'; summary: string; questions: TaskClarificationQuestion[] }
  | { type: 'plan'; plan: TaskPlanStep[] }
  | { type: 'tool_start'; tool: string }
  | { type: 'tool_done'; tool: string; ok: boolean; detail?: string }
  | { type: 'screenshot'; screenshot: TaskScreenshotProof }
  | { type: 'evaluation'; evaluation: TaskEvaluation }
  | {
      type: 'approval_required';
      summary: string;
      evaluation: TaskEvaluation;
      screenshot?: TaskScreenshotProof;
      filesChanged: string[];
      previewUrl?: string;
    }
  | { type: 'completed'; summary: string; task: JarvisTaskSessionState }
  | { type: 'error'; status: number; error: string };
