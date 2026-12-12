export type EditionStatus = 'active' | 'archived' | 'unverified';

export type HierarchyLevel = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export const HIERARCHY_LEVELS: HierarchyLevel[] = [1, 2, 3, 4, 5, 6, 7, 8];

export type AnalysisMode = 'analysis' | 'document' | 'consultation';

export type ChamberRole = 'owner' | 'editor' | 'analyst';

export type ThemeMode = 'dark' | 'light' | 'ocean' | 'violet';

export type CharterMode = 'default' | 'custom_replace' | 'custom_append';

export type AccessStatus = 'pending' | 'approved' | 'rejected' | 'blocked';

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

export interface ArticlePoint {
  /** Метка пункта как в тексте: «3», «а», «2.1». */
  label: string;
  text: string;
}

export interface ArticlePart {
  /** Номер части как в тексте («1», «2», «5.1»); пустая строка, если нумерованных частей нет. */
  number: string;
  text: string;
  points: ArticlePoint[];
}

export interface ArticleSegment {
  id: string;
  articleNumber: string;
  heading: string;
  content: string;
  charCount: number;
  /** Глава/раздел, в которой стоит статья (метаданные, не часть текста). */
  chapter?: string;
  /** Статья помечена как утратившая силу / исключённая. */
  repealed?: boolean;
  /** Сегмент — преамбула (текст до первой статьи). */
  isPreamble?: boolean;
  /** Размеченные части и пункты статьи (если распознаны). */
  parts?: ArticlePart[];
}

export interface LawAct {
  id: string;
  chamberId: string;
  title: string;
  shortCode: string;
  hierarchyLevel: HierarchyLevel;
  editionDate: string;
  /** Подтверждённая дата вступления этой редакции в силу (ISO YYYY-MM-DD). */
  effectiveFrom?: string;
  /** Последний день действия редакции включительно (ISO YYYY-MM-DD); пусто — без установленной даты окончания. */
  effectiveTo?: string;
  /** Указание на источник, подтверждающий даты действия редакции. */
  effectiveSource?: string;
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
  /** Дата юридически значимого события, для которого выбиралась редакция НПА. */
  incidentDate?: string;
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

export interface LlmUsageMeta {
  promptTokens: number;
  candidatesTokens: number;
  cachedTokens: number;
  totalTokens: number;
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

/**
 * Итог детерминированной проверки ссылки кодом (без ИИ).
 * - verbatim: норма выдана модели, цитата найдена в тексте статьи дословно;
 * - confirmed: статья найдена среди выданных модели, цитаты для проверки не было;
 * - quote_mismatch: статья найдена, но цитаты в ней нет (перефразирование/выдумка);
 * - not_in_prompt: такая статья есть в базе, но текст модели не передавался (ссылка «по памяти»);
 * - part_missing: статья найдена, но указанных части/пункта в ней нет;
 * - repealed: статья найдена, но помечена как утратившая силу;
 * - ambiguous: номер без акта, подходящих статей несколько;
 * - missing: такой статьи нет в базе.
 */
export type CitationStatus =
  | 'verbatim'
  | 'confirmed'
  | 'quote_mismatch'
  | 'not_in_prompt'
  | 'part_missing'
  | 'repealed'
  | 'ambiguous'
  | 'missing';

export interface VerifiedCitationRef {
  id: string;
  rawCitation: string;
  articleNumber: string;
  clauseHint?: string;
  actHint?: string;
  found: boolean;
  matchedActId?: string;
  matchedActTitle?: string;
  matchedShortCode?: string;
  matchedArticleLabel?: string;
  matchedHeading?: string;
  matchedContent?: string;
  /** Подробный статус проверки (новое поле; старые ответы из архива его не содержат). */
  status?: CitationStatus;
  /** Цитата, которую привела модель для этой нормы. */
  quote?: string;
  /** Пояснение к статусу по-русски. */
  statusNote?: string;
}

export type AiClaimVerdict = 'confirmed' | 'not_confirmed' | 'contradicts';

export interface AiCitationCheckItem {
  norm: string;
  claim: string;
  verdict: AiClaimVerdict;
  comment: string;
}

export interface AiVerificationResult {
  items: AiCitationCheckItem[];
  meta?: LlmResponseMeta | null;
  usage?: LlmUsageMeta | null;
  message?: string;
}

export interface FollowupTurn {
  id: string;
  question: string;
  answer: string;
  meta?: LlmResponseMeta | null;
  usage?: LlmUsageMeta | null;
  verifiedCitations?: VerifiedCitationRef[];
}

export interface AuditLogEntry {
  id: string;
  chamberId: string;
  uid: string;
  userEmail: string;
  userName?: string;
  mode: string;
  provider: string;
  providerType: string;
  model: string;
  fallbackUsed: boolean;
  externalUsed: boolean;
  promptTokens: number;
  cachedTokens: number;
  candidatesTokens: number;
  totalTokens: number;
  createdAtMs: number;
}

export interface AuditLogsResponse {
  entries: AuditLogEntry[];
  persistent: boolean;
}

export type UsageStatusLevel = 'ok' | 'caution' | 'high' | 'stop';

export interface UsageModelBreakdown {
  model: string;
  provider: string;
  requests: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

export interface UsageTopRequest {
  id: string;
  timestampMs: number;
  userEmail: string;
  mode: string;
  model: string;
  provider: string;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

export interface UsageSummaryResponse {
  dateKey: string;
  spentTokens: number;
  budgetTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  spentRequests: number;
  budgetRequests: number;
  percent: number;
  lastRequestTokens: number;
  contextPercent: number;
  quotaHit: boolean;
  resetsAt: string;
  persistent: boolean;
  byModel: UsageModelBreakdown[];
  topExpensiveRequests?: UsageTopRequest[];
}
