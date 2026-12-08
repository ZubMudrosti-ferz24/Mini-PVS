export type EditionStatus = 'active' | 'archived' | 'unverified';

export type HierarchyLevel = 1 | 2 | 3 | 4 | 5;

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
  1: '1. Конституция штата',
  2: '2. Кодексы и конституционные законы',
  3: '3. Законы штата',
  4: '4. Постановления и прецеденты ВС',
  5: '5. Подзаконные акты и регламенты',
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
