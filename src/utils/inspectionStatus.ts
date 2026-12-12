import type {
  AiVerificationResult,
  LlmResponseMeta,
  LlmUsageMeta,
  VerifiedCitationRef,
} from '../types/legal';
import type { StyleAuditResult } from './antiAiStyle';

export type InspectionHealthTone = 'red' | 'yellow' | 'green';

export interface InspectionHealthStatus {
  tone: InspectionHealthTone;
  label: string;
  summaryText: string;
}

export interface ComputeInspectionHealthInput {
  hasOutput: boolean;
  verifiedCitations: VerifiedCitationRef[];
  aiVerification: AiVerificationResult | null;
  verifyingCitations: boolean;
  styleAudit: StyleAuditResult | null;
  styleNotice?: string;
  llmMeta?: LlmResponseMeta | null;
  contextWarnings?: string[];
  llmUsage?: LlmUsageMeta | null;
  matchedRefsCount?: number;
}

const AI_FAILURE_MESSAGE_PATTERN =
  /не удалось|недоступ|ошибк|превышен|таймаут|ограничен|лимит/i;

export function computeInspectionHealthStatus(
  input: ComputeInspectionHealthInput,
): InspectionHealthStatus | null {
  const hasAnyMetadata =
    input.verifiedCitations.length > 0 ||
    input.verifyingCitations ||
    Boolean(input.aiVerification) ||
    Boolean(input.styleAudit) ||
    Boolean(input.styleNotice) ||
    Boolean(input.llmUsage) ||
    (input.matchedRefsCount ?? 0) > 0;

  if (!input.hasOutput && !hasAnyMetadata) {
    return null;
  }

  const problemStatuses = new Set(['quote_mismatch', 'not_in_prompt', 'part_missing', 'repealed', 'ambiguous', 'missing']);
  const problematicCitations = input.verifiedCitations.filter((c) =>
    c.status ? problemStatuses.has(c.status) : !c.found,
  );
  const missingNormsCount = problematicCitations.length;
  const badClaimsCount =
    input.aiVerification?.items.filter(
      (item) => item.verdict === 'contradicts' || item.verdict === 'not_confirmed',
    ).length ?? 0;
  const verificationFailed = Boolean(
    !input.verifyingCitations &&
      input.aiVerification &&
      input.aiVerification.items.length === 0 &&
      input.aiVerification.message &&
      AI_FAILURE_MESSAGE_PATTERN.test(input.aiVerification.message),
  );

  if (missingNormsCount > 0 || badClaimsCount > 0 || verificationFailed) {
    const reasons: string[] = [];
    if (missingNormsCount > 0) {
      reasons.push(`не найдено норм в базе: ${missingNormsCount}`);
    }
    if (badClaimsCount > 0) {
      reasons.push(`расхождений или неподтверждённых утверждений: ${badClaimsCount}`);
    }
    if (verificationFailed && input.aiVerification?.message) {
      reasons.push(input.aiVerification.message);
    }
    return {
      tone: 'red',
      label: 'Есть ненайденные нормы или расхождения',
      summaryText: `Требуется проверка: ${reasons.join('; ')}`,
    };
  }

  if (input.verifyingCitations) {
    return {
      tone: 'yellow',
      label: 'Идёт перепроверка норм',
      summaryText: 'Выполняется независимая перепроверка ссылок на нормы...',
    };
  }

  const hasAiMarkers = Boolean(input.styleAudit && !input.styleAudit.clean);
  const hasModelOrContextWarnings = Boolean(
    input.llmMeta?.externalUsed ||
      input.llmMeta?.warning ||
      (input.contextWarnings && input.contextWarnings.length > 0),
  );
  const hasNeutralEmptyVerificationNotice = Boolean(
    input.aiVerification &&
      input.aiVerification.items.length === 0 &&
      input.aiVerification.message,
  );
  const noChecksExecutedYet =
    input.verifiedCitations.length === 0 &&
    !input.aiVerification &&
    !input.styleAudit &&
    !input.styleNotice;

  if (
    hasAiMarkers ||
    hasModelOrContextWarnings ||
    hasNeutralEmptyVerificationNotice ||
    noChecksExecutedYet
  ) {
    const reasons: string[] = [];
    if (hasAiMarkers && input.styleAudit) {
      reasons.push(
        input.styleAudit.foundCliches.length > 0
          ? `обнаружены маркеры ИИ (${input.styleAudit.foundCliches.join(', ')})`
          : 'обнаружены маркеры ИИ (избыток тире)',
      );
    }
    if (input.llmMeta?.externalUsed) {
      reasons.push('ответ получен от внешней модели');
    }
    if (input.llmMeta?.warning) {
      reasons.push(input.llmMeta.warning);
    }
    if (input.contextWarnings && input.contextWarnings.length > 0) {
      reasons.push(`предупреждений базы: ${input.contextWarnings.length}`);
    }
    if (hasNeutralEmptyVerificationNotice && input.aiVerification?.message) {
      reasons.push(input.aiVerification.message);
    }
    if (noChecksExecutedYet && reasons.length === 0) {
      reasons.push('проверка норм и стиля ещё не запускалась');
    }

    return {
      tone: 'yellow',
      label: hasAiMarkers ? 'Обнаружены признаки стиля ИИ' : 'Есть предупреждения проверки',
      summaryText: reasons.join('; '),
    };
  }

  return {
    tone: 'green',
    label: 'Все проверки пройдены',
    summaryText: 'Все найденные нормы подтверждены, признаки ИИ не обнаружены.',
  };
}
