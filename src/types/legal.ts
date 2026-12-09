export type EditionStatus = 'active' | 'archived' | 'unverified';

export type HierarchyLevel = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export const HIERARCHY_LEVELS: HierarchyLevel[] = [1, 2, 3, 4, 5, 6, 7, 8];

export type AnalysisMode = 'analysis' | 'document' | 'consultation';

export type ChamberRole = 'owner' | 'editor' | 'analyst';

export type ThemeMode = 'dark' | 'light';

export type CharterMode = 'default' | 'custom_replace' | 'custom_append';

export type AccessStatus = 'pending' | 'approved' | 'rejected';

export interface UserPermissions {
  fullOwner: boolean;
  analyze: boolean;
  viewLaws: boolean;
  editLaws: boolean;
  viewArchive: boolean;
  editArchive: boolean;
  viewCharter: boolean;
  editCharter: boolean;
  manageAccess: boolean;
}

export interface AccessRequestRecord {
  uid: string;
  email: string;
  displayName: string;
  status: AccessStatus;
  chamberId: string;
  permissions: UserPermissions;
  reviewedBy?: string;
  requestedAtMs: number;
  updatedAtMs: number;
}

export interface CharterConfig {
  mode: CharterMode;
  title: string;
  content: string;
  updatedAtMs: number;
}

export const HIERARCHY_LABELS: Record<HierarchyLevel, string> = {
  1: 'а) Конституция штата Сан-Андреас',
  2: 'б) Конституционные законы',
  3: 'в) Кодексы и законы',
  4: 'г) Постановления Сената',
  5: 'д) Нормативные акты Губернатора и Вице-Губернатора штата Сан-Андреас',
  6: 'е) Нормативные акты Глав департаментов и их заместителей',
  7: 'ё) Нормативные акты государственных органов',
  8: 'ж) Локальные нормативные акты государственных органов (уставы)',
};

export const EDITION_STATUS_LABELS: Record<EditionStatus, string> = {
  active: 'Действующая редакция',
  archived: 'Устаревшая редакция',
  unverified: 'Актуальность не подтверждена',
};

export const DOCUMENT_TYPES = [
  'Автоопределение (при достаточности данных)',
  'Определение Верховного суда',
  'Постановление Верховного суда',
  'Решение Верховного суда',
  'Приговор Верховного суда',
  'Судебный запрос / Предписание',
  'Юридическое заключение (справка)',
] as const;

export interface ArticleSegment {
  id: string;
  articleNumber: string;
  heading: string;
  content: string;
  charCount: number;
}

export interface LawAct {
  id: string;
  chamberId: string;
  title: string;
  shortCode: string;
  hierarchyLevel: HierarchyLevel;
  editionDate: string;
  editionStatus: EditionStatus;
  articleCount: number;
  charCount: number;
  chunkCount: number;
  fullText: string;
  articles: ArticleSegment[];
  authorId: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface MatchedArticleRef {
  actTitle: string;
  shortCode: string;
  articleNumber: string;
  heading: string;
  score: number;
}

export interface LegalCaseRecord {
  id: string;
  chamberId: string;
  title: string;
  mode: AnalysisMode;
  documentType: string;
  inputFacts: string;
  outputMarkdown: string;
  citedActs: string[];
  matchedRefs?: MatchedArticleRef[];
  authorId: string;
  authorName: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ChamberMember {
  uid: string;
  displayName: string;
  role: ChamberRole;
  addedBy: string;
  createdAtMs: number;
}

export interface ChamberInvite {
  id: string;
  chamberId: string;
  invitedEmail: string;
  role: 'editor' | 'analyst';
  active: boolean;
  createdAtMs: number;
}

export interface LlmResponseMeta {
  provider: string;
  providerType: 'gemini' | 'gemini-backup' | 'openai-compatible';
  model: string;
  fallbackUsed: boolean;
  externalUsed: boolean;
  warning?: string;
}

export interface ChamberLlmSettings {
  allowExternalAi: boolean;
  updatedAtMs: number;
}

export interface LlmSlotPublicInfo {
  slot: 1 | 2 | 3;
  name: string;
  model: string;
  role: 'writer' | 'checker' | 'both';
  maxInputTokens: number;
  configured: boolean;
  baseHost?: string;
}

export interface LlmOverviewResponse {
  modelMain: string;
  modelFallback: string;
  modelCheck: string;
  hasPrimaryKey: boolean;
  hasBackupKey: boolean;
  slots: LlmSlotPublicInfo[];
}

export interface LlmSlotTestResult {
  slot: 1 | 2 | 3;
  name: string;
  model: string;
  configured: boolean;
  ok: boolean;
  message: string;
  modelFound?: boolean;
  availableModelsCount?: number;
  suggestedModels?: string[];
}
