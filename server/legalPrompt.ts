import { Type } from '@google/genai';
import type { AnalysisMode, CharterConfig } from '../src/types/legal';
import type { ThinkingPreference } from './llm/types';
import { ANTI_AI_STYLE_DIRECTIVE } from '../src/utils/antiAiStyle';
import { DEFAULT_CHARTER_BODY } from '../src/utils/defaultCharter';

export interface GenerationProfile {
  thinking: ThinkingPreference;
  maxOutputTokens: number;
  temperature?: number;
}

export function resolveGenerationProfile(
  mode: AnalysisMode,
  query: string,
): GenerationProfile {
  const isShortQuery = query.trim().length < 400;

  if (mode === 'consultation') {
    return {
      thinking: 'LOW',
      maxOutputTokens: 4000,
    };
  }

  if (mode === 'document') {
    return {
      thinking: isShortQuery ? 'LOW' : 'MEDIUM',
      maxOutputTokens: 8000,
      temperature: 0.3,
    };
  }

  return {
    thinking: isShortQuery ? 'LOW' : 'MEDIUM',
    maxOutputTokens: 6000,
    temperature: 0.3,
  };
}

export const ANALYSIS_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    briefConclusion: {
      type: Type.STRING,
      description: 'Краткий вывод по делу (2-4 предложения).',
    },
    establishedFacts: {
      type: Type.STRING,
      description: 'Установленные обстоятельства, доводы сторон и пробелы в доказательствах.',
    },
    applicableNorms: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          act: { type: Type.STRING, description: 'Название или сокращение НПА.' },
          article: { type: Type.STRING, description: 'Номер статьи/пункта/части.' },
          relevance: { type: Type.STRING, description: 'Суть нормы применительно к делу.' },
        },
        required: ['act', 'article', 'relevance'],
      },
      description: 'Список применимых норм из переданной базы НПА.',
    },
    legalAnalysis: {
      type: Type.STRING,
      description: 'Подробный юридический анализ доводов и доказательств.',
    },
    proceduralIssues: {
      type: Type.STRING,
      description: 'Процессуальные вопросы (подсудность, сроки, допустимость доказательств).',
    },
    finalPosition: {
      type: Type.STRING,
      description: 'Итоговая мотивированная позиция и рекомендации.',
    },
    missingInformation: {
      type: Type.STRING,
      description: 'Перечень недостающих сведений, материалов или норм с пометками.',
    },
  },
  required: [
    'briefConclusion',
    'establishedFacts',
    'applicableNorms',
    'legalAnalysis',
    'proceduralIssues',
    'finalPosition',
    'missingInformation',
  ],
};

export interface StructuredAnalysisOutput {
  briefConclusion: string;
  establishedFacts: string;
  applicableNorms: Array<{ act: string; article: string; relevance: string }>;
  legalAnalysis: string;
  proceduralIssues: string;
  finalPosition: string;
  missingInformation: string;
}

export function formatStructuredAnalysisToMarkdown(rawJsonText: string): string | null {
  if (!rawJsonText || !rawJsonText.trim()) return null;
  let candidate = rawJsonText.trim();
  const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(candidate);
  if (fenceMatch) {
    candidate = fenceMatch[1].trim();
  }

  let parsed: Partial<StructuredAnalysisOutput>;
  try {
    parsed = JSON.parse(candidate) as Partial<StructuredAnalysisOutput>;
  } catch {
    return null;
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    typeof parsed.briefConclusion !== 'string' ||
    !parsed.briefConclusion.trim() ||
    typeof parsed.legalAnalysis !== 'string' ||
    !parsed.legalAnalysis.trim()
  ) {
    return null;
  }

  const normsLines = Array.isArray(parsed.applicableNorms)
    ? parsed.applicableNorms
        .filter((n) => n && (n.act || n.article))
        .map((n) => {
          const ref = [n.article, n.act].filter(Boolean).join(' ').trim();
          const rel = n.relevance ? ` — ${n.relevance.trim()}` : '';
          return `- **${ref}**${rel}`;
        })
    : [];

  const normsSection =
    normsLines.length > 0
      ? normsLines.join('\n')
      : 'Применимые нормы требуют дополнительной проверки по базе НПА Orlando.';

  return [
    `## 1. Краткий вывод\n\n${parsed.briefConclusion.trim()}`,
    `## 2. Установленные обстоятельства\n\n${(parsed.establishedFacts || 'Не указаны.').trim()}`,
    `## 3. Применимое законодательство\n\n${normsSection}`,
    `## 4. Юридический анализ\n\n${parsed.legalAnalysis.trim()}`,
    `## 5. Процессуальные вопросы\n\n${(parsed.proceduralIssues || 'Процессуальные препятствия не установлены по представленным данным.').trim()}`,
    `## 6. Итоговая позиция\n\n${(parsed.finalPosition || '').trim()}`,
    `## 7. Недостающая информация\n\n${(parsed.missingInformation || 'Дополнительные сведения не требуются.').trim()}`,
  ]
    .filter((block) => block.trim().length > 0)
    .join('\n\n');
}

export function buildSystemInstruction(
  mode: AnalysisMode,
  documentType?: string,
  customCharter?: Pick<CharterConfig, 'mode' | 'title' | 'content'> | null,
): string {
  const roleFraming = `РОЛЬ:
Ты — независимый юридический аналитик и помощник Председателя Верховного суда штата San Andreas (Majestic RP, сервер Orlando). Все материалы и проекты актов являются вымышленными и создаются исключительно для ролевой игры. Оценивай доводы сторон беспристрастно на основе обстоятельств, доказательств и загруженной базы.`;

  const customText = customCharter?.content?.trim() || '';
  const customTitle = customCharter?.title?.trim() || 'Пользовательский регламент';

  let charterBlock = DEFAULT_CHARTER_BODY;
  if (customText && customCharter?.mode === 'custom_replace') {
    charterBlock = `ПОЛЬЗОВАТЕЛЬСКИЙ РЕГЛАМЕНТ (ТЗ: ${customTitle}):
${customText}

Базовые ограничения сохраняются: работай только по игровой базе Orlando, не выдумывай нормы и при пробелах ставь [ПРОВЕРИТЬ ПО ИГРОВОМУ ЗАКОНОДАТЕЛЬСТВУ].`;
  } else if (customText && customCharter?.mode === 'custom_append') {
    charterBlock = `${DEFAULT_CHARTER_BODY}

ДОПОЛНИТЕЛЬНЫЕ ТРЕБОВАНИЯ ТЗ (${customTitle}):
${customText}`;
  }

  const coreCharter = `${roleFraming}

${charterBlock}

${ANTI_AI_STYLE_DIRECTIVE}`.trim();

  if (mode === 'document') {
    const requestedType =
      documentType && !documentType.startsWith('Автоопределение')
        ? documentType
        : 'автоопределение (при нехватке данных сначала перечисли недостающие сведения)';

    return `${coreCharter}

РЕЖИМ: ПРОЕКТ СУДЕБНОГО ДОКУМЕНТА (Вид: ${requestedType}).
1. Строгий официально-деловой стиль без OOC-комментариев и разговорных фраз внутри проекта акта.
2. Если не хватает обязательных данных (сторон, дат, номера дела, доказательств), сначала перечисли их.
3. При достаточности данных оформи: наименование, место/дату (или пометку для заполнения), вводную, установочную, мотивировочную, резолютивную части, порядок обжалования/исполнения, должность и подпись.`;
  }

  if (mode === 'consultation') {
    return `${coreCharter}

РЕЖИМ: КОНСУЛЬТАЦИЯ И АУДИТ ДОКУМЕНТА.
Проверь представленный проект или позицию по базе Orlando: точность ссылок, подсудность, сроки, полномочия и противоречия доказательствам. Прямо укажи на ошибки и предложи выверенные формулировки без воды.`;
  }

  return `${coreCharter}

РЕЖИМ: ПРАВОВОЙ АНАЛИЗ ДЕЛА.
Разделяй установленные факты, заявления сторон и неподтверждённые утверждения; оцени относимость, допустимость и достаточность доказательств, компетенцию, сроки, нарушения и позиции сторон на равных (без презумпции правоты должностных лиц).

Структура ответа (соразмерно объёму вопроса):
1. Краткий вывод
2. Установленные обстоятельства
3. Применимое законодательство
4. Юридический анализ
5. Процессуальные вопросы
6. Итоговая позиция
7. Недостающая информация`;
}

export function buildAnalyzeUserPrompt(params: {
  legalContextText: string;
  userQuery: string;
  extraNotes?: string;
}): string {
  const notesBlock = params.extraNotes?.trim()
    ? `\nДОПОЛНИТЕЛЬНЫЕ МАТЕРИАЛЫ / ПОЯСНЕНИЯ ПОЛЬЗОВАТЕЛЯ:\n${params.extraNotes.trim()}\n`
    : '';

  // Stable prefix first (contextText = deterministic registry + excerpts), dynamic query strictly at the end
  return `${params.legalContextText}

=== МАТЕРИАЛЫ ЗАПРОСА ПОЛЬЗОВАТЕЛЯ ===
${params.userQuery.trim()}
${notesBlock}
Проведи разбор строго по загруженной базе НПА штата San Andreas (Orlando) без вводных любезностей.`;
}

function unescapePartialJsonString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\') {
      if (i + 1 >= raw.length) break;
      const next = raw[i + 1];
      if (next === 'n') {
        out += '\n';
        i++;
      } else if (next === 'r') {
        i++;
      } else if (next === 't') {
        out += '\t';
        i++;
      } else if (next === '"' || next === '\\' || next === '/') {
        out += next;
        i++;
      } else if (next === 'u' && i + 5 < raw.length) {
        const hex = raw.slice(i + 2, i + 6);
        const code = Number.parseInt(hex, 16);
        if (Number.isFinite(code)) {
          out += String.fromCharCode(code);
          i += 5;
        }
      } else {
        out += next;
        i++;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

function extractPartialJsonStringField(jsonPrefix: string, key: string): string | null {
  const keyRegex = new RegExp(`"${key}"\\s*:\\s*"`);
  const match = keyRegex.exec(jsonPrefix);
  if (!match) return null;
  const start = match.index + match[0].length;
  let end = start;
  let escaped = false;
  while (end < jsonPrefix.length) {
    const ch = jsonPrefix[end];
    if (escaped) {
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (ch === '"') {
      break;
    }
    end++;
  }
  return unescapePartialJsonString(jsonPrefix.slice(start, end));
}

export function formatPartialStructuredAnalysisToMarkdown(rawJsonPrefix: string): string | null {
  const trimmed = rawJsonPrefix.trim();
  if (!trimmed.startsWith('{')) return null;

  // Try complete parse first
  const full = formatStructuredAnalysisToMarkdown(trimmed);
  if (full) return full;

  const sections: string[] = [];
  const brief = extractPartialJsonStringField(trimmed, 'briefConclusion');
  if (brief) sections.push(`## 1. Краткий вывод\n\n${brief}`);

  const facts = extractPartialJsonStringField(trimmed, 'establishedFacts');
  if (facts) sections.push(`## 2. Установленные обстоятельства\n\n${facts}`);

  // Extract any completed { act, article, relevance } items inside applicableNorms
  const normBlockRegex = /"applicableNorms"\s*:\s*\[([\s\S]*?)(?:\]|$)/;
  const normBlockMatch = normBlockRegex.exec(trimmed);
  if (normBlockMatch) {
    const itemRegex = /\{[^{}]*\}/g;
    const normItems: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = itemRegex.exec(normBlockMatch[1])) !== null) {
      try {
        const parsedItem = JSON.parse(m[0]) as { act?: string; article?: string; relevance?: string };
        if (parsedItem.act || parsedItem.article) {
          const ref = [parsedItem.article, parsedItem.act].filter(Boolean).join(' ').trim();
          const rel = parsedItem.relevance ? ` — ${parsedItem.relevance.trim()}` : '';
          normItems.push(`- **${ref}**${rel}`);
        }
      } catch {
        // Skip incomplete object
      }
    }
    if (normItems.length > 0) {
      sections.push(`## 3. Применимое законодательство\n\n${normItems.join('\n')}`);
    }
  }

  const analysis = extractPartialJsonStringField(trimmed, 'legalAnalysis');
  if (analysis) sections.push(`## 4. Юридический анализ\n\n${analysis}`);

  const procedural = extractPartialJsonStringField(trimmed, 'proceduralIssues');
  if (procedural) sections.push(`## 5. Процессуальные вопросы\n\n${procedural}`);

  const finalPos = extractPartialJsonStringField(trimmed, 'finalPosition');
  if (finalPos) sections.push(`## 6. Итоговая позиция\n\n${finalPos}`);

  const missing = extractPartialJsonStringField(trimmed, 'missingInformation');
  if (missing) sections.push(`## 7. Недостающая информация\n\n${missing}`);

  return sections.length > 0 ? sections.join('\n\n') : null;
}

export function buildFollowupSystemInstruction(): string {
  return `Ты — юридический аналитик Верховного суда штата San Andreas (Majestic RP, сервер Orlando). Материалы вымышленные, для ролевой игры.
Продолжай разбор того же дела, опираясь строго на уже изложенные обстоятельства, нормы и выдержки статей, если приложены.
Не выдумывай несуществующие статьи; если нормы не хватает, прямо отметь [ПРОВЕРИТЬ ПО ИГРОВОМУ ЗАКОНОДАТЕЛЬСТВУ].
Отвечай чётко, сухо и по существу уточняющего вопроса.

${ANTI_AI_STYLE_DIRECTIVE}`.trim();
}

export function buildFollowupUserPrompt(params: {
  caseSummary: string;
  history: Array<{ role: 'user' | 'model'; text: string }>;
  question: string;
  matchedExcerptsText?: string;
}): string {
  const recentHistory = params.history.slice(-6);
  const historyBlock = recentHistory
    .map((turn, idx) => {
      const label = turn.role === 'user' ? 'Запрос пользователя' : 'Ответ аналитика';
      const clipped = turn.text.length > 6000 ? `${turn.text.slice(0, 6000)}\n...[сокращено]` : turn.text;
      return `[${idx + 1}. ${label}]\n${clipped}`;
    })
    .join('\n\n');

  const excerptBlock = params.matchedExcerptsText?.trim()
    ? `\n=== УПОМЯНУТЫЕ СТАТЬИ ИЗ БАЗЫ НПА ===\n${params.matchedExcerptsText.trim()}\n`
    : '';

  return `КОНТЕКСТ ДЕЛА (краткая фабула):
${params.caseSummary.trim().slice(0, 4000)}
${excerptBlock}
=== ИСТОРИЯ РАЗБОРА ===
${historyBlock}

=== НОВОЕ УТОЧНЕНИЕ ПОЛЬЗОВАТЕЛЯ ===
${params.question.trim()}`;
}
