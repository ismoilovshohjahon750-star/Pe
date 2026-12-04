export type OperatorRole = 'owner' | 'operator';

export interface AuthenticatedOperator {
  email: string;
  fullName: string;
  role: OperatorRole;
  authMethod: 'password' | 'firebase_google';
  firebaseUid?: string;
}

export type ThemeAccent = 'cyan' | 'emerald' | 'violet';
export type JarvisResponseTone = 'jarvis' | 'concise' | 'technical';
export type PreferredLanguage = 'uz' | 'en' | 'ru';

export interface UserPersonalizationSettings {
  email: string;
  fullName: string;
  preferredTarget: 'linux' | 'real-win10';
  language: PreferredLanguage;
  assistantGreeting: string;
  responseTone: JarvisResponseTone;
  themeAccent: ThemeAccent;
  autoOpenJarvis: boolean;
  quickPrompts: string[];
  updatedAt: string;
}

export interface WorkspaceNoteItem {
  id: string;
  title: string;
  content: string;
  category: 'task' | 'command' | 'note';
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}
