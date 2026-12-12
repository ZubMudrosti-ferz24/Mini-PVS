import { Type } from '@google/genai';
import type { AiCitationCheckItem, AiClaimVerdict, VerifiedCitationRef } from '../src/types/legal';

export const CITATION_CHECK_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          norm: { type: Type.STRING, description: 'Название акта и номер статьи/пункта.' },
          claim: { type: Type.STRING, description: 'Утверждение из аналитического ответа со ссылкой на эту норму.' },
          verdict: {
            type: Type.STRING,
            description: 'Строго одно из значений: confirmed, not_confirmed, contradicts.',
          },
          comment: { type: Type.STRING, description: 'Краткое пояснение (1-2 предложения) по тексту статьи.' },
        },
        required: ['norm', 'claim', 'verdict', 'comment'],
      },
    },
  },
  required: ['items'],
};

export function buildCitationVerificationPrompt(
  answerText: string,
  citedRefs: VerifiedCitationRef[],
): string {
  const articlesWithText = citedRefs.filter((r) => r.found && r.matchedContent);

  const articlesBlock = articlesWithText
    .slice(0, 30)
    .map((ref) => {
      const snippet = (ref.matchedContent || '').slice(0, 7000);
      const statusWarning = ref.status === 'repealed'
        ? 'ВНИМАНИЕ: НОРМА ПОМЕЧЕНА В БАЗЕ КАК УТРАТИВШАЯ СИЛУ. Не считай её действующим правовым основанием.'
        : '';
      return `--- ${ref.matchedActTitle || ref.matchedShortCode || 'НПА'} · ${ref.matchedArticleLabel || ref.articleNumber} ---\n${statusWarning}\n${snippet}`;
    })
    .join('\n\n');

  return `Ты — независимый контролёр ссылок на нормы права штата San Andreas (Orlando).
Сверь КАЖДОЕ утверждение со ссылкой на норму в тексте ответа с приведёнными ниже подлинными текстами процитированных статей.
Вся остальная база намеренно не передаётся. Не придумывай нормы.

Проверяй не только наличие нормы, но и условия: не пропущены ли исключения, примечания, сроки и оговорки статьи; не приписано ли норме то, чего в ней нет. Если рядом с текстом статьи есть предупреждение об утрате силы, обязательно укажи, что ссылаться на неё как на действующую норму нельзя.
Для каждой проверяемой ссылки верни объект JSON с обязательным массивом в поле "items": {"items":[{"norm":"...","claim":"...","verdict":"confirmed|not_confirmed|contradicts","comment":"..."}]}.
- "norm": строка (например, "ст. 14 ПК SA")
- "claim": краткая суть утверждения из ответа, опирающегося на эту норму
- "verdict": строго одно из:
  - "confirmed" (подтверждается текстом статьи)
  - "not_confirmed" (не подтверждается / в статье об этом нет)
  - "contradicts" (статья говорит иное)
- "comment": короткое пояснение (1-2 предложения) без воды

Верни ТОЛЬКО валидный JSON-объект формата {"items":[...]}, без markdown-обёрток. Не возвращай массив на верхнем уровне.

=== ТЕКСТЫ ПРОЦИТИРОВАННЫХ СТАТЕЙ ИЗ БАЗЫ ===
${articlesBlock}

=== ОТВЕТ ДЛЯ ПРОВЕРКИ ===
${answerText.slice(0, 24_000)}`;
}

function normalizeVerdict(raw: unknown): AiClaimVerdict {
  const s = String(raw || '').toLowerCase().trim();
  if (s === 'confirmed' || s.includes('подтверждается текстом')) return 'confirmed';
  if (s === 'contradicts' || s.includes('говорит иное') || s.includes('противоречит')) {
    return 'contradicts';
  }
  return 'not_confirmed';
}

export function parseAiVerificationJson(rawText: string): AiCitationCheckItem[] {
  if (!rawText || !rawText.trim()) return [];

  let candidate = rawText.trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(candidate);
  if (fenceMatch) {
    candidate = fenceMatch[1].trim();
  }

  let parsed: unknown;
  try {
    // Prefer the complete JSON value so object envelopes such as { "items": [...] }
    // are preserved instead of being reduced to an arbitrary nested array.
    parsed = JSON.parse(candidate);
  } catch {
    // Backward compatibility: extract a top-level array if prose surrounds it.
    if (!candidate.startsWith('[')) {
      const startIdx = candidate.indexOf('[');
      const endIdx = candidate.lastIndexOf(']');
      if (startIdx >= 0 && endIdx > startIdx) {
        try {
          parsed = JSON.parse(candidate.slice(startIdx, endIdx + 1));
        } catch {
          return [];
        }
      } else {
        return [];
      }
    } else {
      return [];
    }
  }

  const arrayKeys = ['items', 'results', 'checks', 'verdicts', 'data'] as const;
  let rows: unknown[] = [];
  if (Array.isArray(parsed)) {
    rows = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;
    let selectedArray = false;
    for (const key of arrayKeys) {
      if (Array.isArray(record[key])) {
        rows = record[key] as unknown[];
        selectedArray = true;
        break;
      }
    }
    if (!selectedArray) {
      const arrayValues = Object.values(record).filter(Array.isArray) as unknown[][];
      if (arrayValues.length === 1) rows = arrayValues[0];
    }
  }

  const items: AiCitationCheckItem[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const rec = row as Record<string, unknown>;
    const norm = String(rec.norm || '').trim();
    const claim = String(rec.claim || '').trim();
    const comment = String(rec.comment || '').trim();
    if (!norm && !claim) continue;
    items.push({
      norm: norm || 'Норма',
      claim: claim || 'Утверждение со ссылкой на норму',
      verdict: normalizeVerdict(rec.verdict),
      comment: comment || 'Без дополнительного комментария.',
    });
  }

  return items;
}
