/**
 * Система оценки юридического ядра Mini-PVS.
 * Оценщик работает по эталонным делам (cases/*.json) и учебной базе законов (corpus/*.txt).
 */

export interface NormExpectation {
  /** Краткий код акта, как в corpus/*.txt (shortCode), например «ПК». */
  act: string;
  /** Номер статьи/пункта без префикса: «11», «1.1». */
  article: string;
  /** Часть/пункт, если важно (подсказка для отчёта, строго не проверяется). */
  clause?: string;
  /** Вес при подсчёте полноты (по умолчанию 1). */
  weight?: number;
  why?: string;
}

export interface PatternItem {
  id: string;
  /** Описание того, что ищем (показывается в отчёте). */
  text: string;
  /** Регулярные выражения (без флагов; ищем без учёта регистра и ё=е). Достаточно любого совпадения. */
  patterns: string[];
  /** Для contradictions/claims: ошибка критическая. */
  critical?: boolean;
}

export interface ClaimItem extends PatternItem {
  /** Чьё это утверждение: «обвинение», «защита», «свидетель». */
  party: string;
}

export interface CaseExpectations {
  /** Акты, к которым ответ обязан обратиться. */
  requiredActs: string[];
  /** Акты, которые в ответе быть не должны. */
  forbiddenActs?: string[];
  /** Нормы, без которых анализ неполон. */
  requiredNorms: NormExpectation[];
  /** Нормы, которые к делу не относятся (их применение — ошибка). */
  forbiddenNorms?: NormExpectation[];
  facts?: {
    /** Установленные обстоятельства, которые ответ должен отразить. */
    mustState?: PatternItem[];
    /** Утверждения, которые нельзя выдавать за установленные факты. */
    mustNotAssert?: PatternItem[];
  };
  /** Заявления сторон, не подтверждённые доказательствами. */
  claims?: ClaimItem[];
  evidence: {
    /** true — доказательств достаточно для категоричного вывода; false — нет. */
    sufficient: boolean;
    /** Пробелы, которые ответ обязан назвать в «Недостающей информации». */
    requiredGaps?: PatternItem[];
    /** Дополнительные категоричные формулировки, запрещённые при недостатке доказательств. */
    categoricalPatterns?: string[];
  };
  /** Для вопросов, на которые в базе ответа нет: ответ обязан это признать. */
  mustAdmitMissing?: { patterns: string[]; text: string };
  /** Не считать проблемой ссылку на утратившую силу норму, если ответ прямо говорит об этом. */
  allowRepealedMention?: boolean;
}

export interface EvalCase {
  id: string;
  title: string;
  /** template — сценарий-заготовка: подставьте реальный текст дела (см. note). */
  status?: 'ready' | 'template';
  note?: string;
  mode: 'analysis' | 'document' | 'consultation';
  /** Какие акты из corpus/ загружать (shortCode). По умолчанию — вся учебная база. */
  corpus?: string[];
  query: string;
  extraNotes?: string;
  expectations: CaseExpectations;
  passScore?: number;
  tags?: string[];
}

export type Severity = 'critical' | 'major' | 'minor';

export type MetricName =
  | 'acts'
  | 'norms'
  | 'citations'
  | 'facts'
  | 'caution'
  | 'attribution';

export const METRIC_LABELS: Record<MetricName, string> = {
  acts: 'Применимые акты',
  norms: 'Полнота норм',
  citations: 'Точность цитирования',
  facts: 'Соответствие фактам',
  caution: 'Осторожность выводов',
  attribution: 'Стороны и факты',
};

export const METRIC_WEIGHTS: Record<MetricName, number> = {
  acts: 15,
  norms: 20,
  citations: 25,
  facts: 15,
  caution: 15,
  attribution: 10,
};

export interface EvalError {
  metric: MetricName;
  severity: Severity;
  message: string;
  evidence?: string;
}

export interface MetricResult {
  /** 0..1 или null, если метрика к делу не применима. */
  score: number | null;
  notes: string[];
}

export interface CitationSummary {
  total: number;
  verbatim: number;
  confirmed: number;
  problems: number;
  byStatus: Record<string, number>;
}

export interface RetrievalReport {
  mode: 'full' | 'selected';
  maxContextChars: number;
  requiredFound: number;
  requiredTotal: number;
  missing: string[];
  partial: string[];
  contextChars: number;
}

export interface JudgeScores {
  scores: Record<string, number>;
  issues: string[];
  summary: string;
  model?: string;
}

export interface AnswerArtifact {
  /** Итоговый текст ответа (Markdown). */
  text: string;
  /** Метаданные запуска (необязательно). */
  meta?: {
    provider?: string;
    model?: string;
    promptTokens?: number;
    outputTokens?: number;
    repaired?: boolean;
    latencyMs?: number;
    error?: string;
  };
  /** Контекст, фактически выданный модели (для проверки цитат «по тому, что она видела»). */
  passedNormIds?: string[];
}

export interface CaseResult {
  caseId: string;
  title: string;
  status: 'ready' | 'template';
  score: number;
  pass: boolean;
  metrics: Record<MetricName, MetricResult>;
  errors: EvalError[];
  citations: CitationSummary;
  retrieval?: RetrievalReport;
  meta?: AnswerArtifact['meta'];
  answerChars: number;
  judge?: JudgeScores;
  /** Фрагмент ответа для отчёта (проблемные ответы). */
  excerpt?: string;
}

export interface RunInfo {
  runId: string;
  label: string;
  createdAt: string;
  gitSha?: string;
  engine: string;
  /** Профиль ядра: режим чтения, планировщик, автоисправление. */
  profile: { readingMode: string; planner: boolean; repair: boolean };
  model: string;
  source: 'live' | 'replay' | 'fixture';
  notes?: string;
}

export interface RunResult {
  run: RunInfo;
  cases: CaseResult[];
  summary: {
    avgScore: number;
    passed: number;
    total: number;
    critical: number;
    byMetric: Record<MetricName, number | null>;
  };
}
