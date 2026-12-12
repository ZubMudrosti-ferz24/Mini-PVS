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
  void query;

  if (mode === 'consultation') {
    return {
      thinking: 'MEDIUM',
      maxOutputTokens: 5000,
    };
  }

  // Чтение закона и сверка с фактами требуют «размышления» не ниже среднего и места под дословные цитаты.
  if (mode === 'document') {
    return {
      thinking: 'MEDIUM',
      maxOutputTokens: 10000,
      temperature: 0.2,
    };
  }

  return {
    thinking: 'MEDIUM',
    maxOutputTokens: 9000,
    temperature: 0.2,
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
          normId: {
            type: Type.STRING,
            description:
              'Идентификатор нормы ровно как в этикетке блока [НОРМА <id> | ...], например «ПК SA:ст.12». Пустая строка, если нормы нет в выданных блоках.',
          },
          act: { type: Type.STRING, description: 'Название или сокращение НПА.' },
          article: { type: Type.STRING, description: 'Номер статьи/пункта/части.' },
          quote: {
            type: Type.STRING,
            description:
              'ДОСЛОВНАЯ цитата из блока нормы (1-3 предложения, символ в символ, можно сокращать через […]). Пустая строка только если нормы нет в выданных блоках.',
          },
          relevance: { type: Type.STRING, description: 'Суть нормы применительно к делу.' },
        },
        required: ['normId', 'act', 'article', 'quote', 'relevance'],
      },
      description: 'Список применимых норм ТОЛЬКО из выданных блоков [НОРМА ...]. Сначала выпиши нормы с цитатами, потом анализируй.',
    },
    elementChecks: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          normId: { type: Type.STRING, description: 'Идентификатор нормы из блока.' },
          element: { type: Type.STRING, description: 'Элемент нормы: условие, состав, полномочие, срок, исключение.' },
          fact: { type: Type.STRING, description: 'Какой факт дела ему соответствует или чего не хватает.' },
          status: {
            type: Type.STRING,
            description: 'Строго одно из: выполнено, не выполнено, недостаточно данных.',
          },
        },
        required: ['normId', 'element', 'fact', 'status'],
      },
      description: 'Разбор по элементам ключевых норм: элемент нормы → факт дела → статус.',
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
  applicableNorms: Array<{
    normId?: string;
    act: string;
    article: string;
    quote?: string;
    relevance: string;
  }>;
  elementChecks?: Array<{ normId?: string; element: string; fact: string; status: string }>;
  legalAnalysis: string;
  proceduralIssues: string;
  finalPosition: string;
  missingInformation: string;
}

type StructuredNorm = NonNullable<StructuredAnalysisOutput['applicableNorms']>[number];
type StructuredElementCheck = NonNullable<StructuredAnalysisOutput['elementChecks']>[number];

/** «ПК SA:ст.12» → { act: 'ПК SA', article: 'Ст. 12' } */
function labelFromNormId(normId?: string): { act: string; article: string } | null {
  if (!normId) return null;
  const idx = normId.lastIndexOf(':');
  if (idx <= 0) return null;
  const act = normId.slice(0, idx).trim();
  const art = normId.slice(idx + 1).trim();
  if (!act || !art) return null;
  const m = /^ст\.(.+)$/i.exec(art);
  return { act, article: m ? `Ст. ${m[1].trim()}` : art };
}

function cleanQuote(raw: string | undefined): string {
  return (raw || '').trim().replace(/^[«"“]+/, '').replace(/[»"”]+$/, '').trim();
}

export function formatNormMarkdown(n: StructuredNorm): string {
  const fromId = labelFromNormId(n.normId);
  const clausePrefix = n.article
    ? /^(?:(?:п\.|пункт[аеу]?|пп\.|ч\.|част[ьи])\s*(?:[«\"']\s*)?[а-яa-z\d]+(?:\.\d+)*(?:\s*[»\"'])?\s*)+/i.exec(n.article)?.[0]?.trim()
    : undefined;
  const ref = fromId
    ? `${clausePrefix ? `${clausePrefix} ` : ''}${fromId.article} ${fromId.act}`
    : [n.article, n.act].filter(Boolean).join(' ').trim();
  const rel = n.relevance ? ` — ${n.relevance.trim()}` : '';
  const quote = cleanQuote(n.quote);
  return `**${ref}**${rel}${quote ? `\nЦитата: «${quote}»` : ''}`;
}

export function formatElementCheckMarkdown(c: StructuredElementCheck): string {
  const fromId = labelFromNormId(c.normId);
  const ref = fromId ? `${fromId.article} ${fromId.act}` : 'Норма';
  const status = c.status ? ` (${c.status.trim()})` : '';
  return `**${ref}**: ${c.element.trim()} → ${c.fact.trim()}${status}`;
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
        .filter((n) => n && (n.act || n.article || n.normId))
        .map((n) => formatNormMarkdown(n))
    : [];

  const elementLines = Array.isArray(parsed.elementChecks)
    ? parsed.elementChecks
        .filter((c) => c && typeof c.element === 'string' && typeof c.fact === 'string' && c.element.trim())
        .map((c) => formatElementCheckMarkdown(c))
    : [];
  const analysisBlock = elementLines.length
    ? `**Разбор по элементам норм:**\n${elementLines.join('\n')}\n\n${parsed.legalAnalysis.trim()}`
    : parsed.legalAnalysis.trim();

  const normsSection =
    normsLines.length > 0
      ? normsLines.join('\n')
      : 'Применимые нормы требуют дополнительной проверки по базе НПА Orlando.';

  return [
    `## 1. Краткий вывод\n\n${parsed.briefConclusion.trim()}`,
    `## 2. Установленные обстоятельства\n\n${(parsed.establishedFacts || 'Не указаны.').trim()}`,
    `## 3. Применимое законодательство\n\n${normsSection}`,
    `## 4. Юридический анализ\n\n${analysisBlock}`,
    `## 5. Процессуальные вопросы\n\n${(parsed.proceduralIssues || 'Процессуальные препятствия не установлены по представленным данным.').trim()}`,
    `## 6. Итоговая позиция\n\n${(parsed.finalPosition || '').trim()}`,
    `## 7. Недостающая информация\n\n${(parsed.missingInformation || 'Дополнительные сведения не требуются.').trim()}`,
  ]
    .filter((block) => block.trim().length > 0)
    .join('\n\n');
}

export const CITATION_PROTOCOL = `ПРОТОКОЛ РАБОТЫ С НОРМАМИ (обязателен; не отменяется пользовательским регламентом):
1. Каждая выданная норма стоит между маркерами [НОРМА <id> | акт | ...] и [КОНЕЦ НОРМЫ <id>]. <id> (например «ПК SA:ст.12») — её идентификатор. Читай каждую выданную норму целиком, не по первой строке: части, пункты, примечания, исключения, санкции, сроки.
2. Ссылаться и применять можно ТОЛЬКО нормы из этих блоков. Если статья названа лишь в оглавлении, а блока с её текстом нет, не применяй её и не пересказывай: пиши «в оглавлении есть ст. N, текст не передан, содержание не проверялось». Нормы с пометкой «УТРАТИЛА СИЛУ» не применяй.
3. Любая применённая норма оформляется так: идентификатор (normId), ссылка вида «ч. X ст. Y АКТ» и ДОСЛОВНАЯ цитата в кавычках «…» (1-3 предложения, символ в символ из блока; пропуски обозначай […]). Не перефразируй внутри кавычек. Если не можешь процитировать — не ссылайся на норму, а помечай [ПРОВЕРИТЬ ПО ИГРОВОМУ ЗАКОНОДАТЕЛЬСТВУ].
4. Всегда указывай акт. Не приписывай статью другому акту и не смешивай части и пункты разных статей. Номера бери из этикеток, а не из памяти.
5. Порядок мышления: сначала выпиши нормы с цитатами, потом по каждой ключевой норме сопоставь её элементы (условие, состав, полномочие, срок, исключение) с фактами дела: «элемент → факт → выполнено / не выполнено / недостаточно данных». Проверь, не снимают ли вывод примечания, исключения или специальные нормы.
6. Вывод опирается только на выписанные и процитированные нормы. Если нужной нормы в блоках нет, прямо скажи об этом.
7. Разделяй установленные факты, заявления истца, заявления ответчика, предположения и сведения, отсутствующие в материалах; каждое спорное обстоятельство атрибутируй стороне или источнику.
8. Не делай категоричный вывод о законности/незаконности действия, виновности, допустимости доказательства или наличии нарушения, если необходимые факты либо текст применимой нормы не подтверждены. При недостатке данных используй предварительный вывод и прямо укажи, что нужно проверить.
9. Отсутствие документа, видеозаписи или иного доказательства само по себе не доказывает противоположное событие и не влечёт автоматическую недопустимость всех связанных доказательств. Оцени последствия только по конкретной норме и установленным обстоятельствам.
10. Для каждого существенного вывода показывай цепочку: норма → её юридические условия → подтверждающий/опровергающий факт → оценка достаточности. Если звено отсутствует, укажи пробел.
11. В текстовом (не JSON) ответе в разделе «Применимое законодательство» каждую норму оформляй отдельным абзацем: «**Ст. N АКТ** — суть применительно к делу», следующей строкой приводи «Цитата: «…»». Не используй перед нормами маркеры списка.`;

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

${CITATION_PROTOCOL}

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
Разделяй установленные факты, заявления сторон и неподтверждённые утверждения; оцени относимость, допустимость и достаточность доказательств, компетенцию, сроки, нарушения и позиции сторон на равных (без презумпции правоты должностных лиц). Для каждого спорного факта укажи, кем он заявлен и чем подтверждён. Не подменяй отсутствие доказательства доказательством обратного. При недостатке материалов формулируй предварительный вывод, указывай пределы уверенности и перечень материалов, способных изменить оценку. Не объявляй доказательство недопустимым без конкретного правового основания и проверки причинной связи с предполагаемым нарушением.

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
ПЕРЕД ОТВЕТОМ: перечитай выданные блоки [НОРМА …] целиком. Каждая ссылка на норму должна иметь дословную цитату из блока. Нормы, которой нет в блоках, не существует для этого разбора: так и напиши.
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
        const parsedItem = JSON.parse(m[0]) as StructuredNorm;
        if (parsedItem.act || parsedItem.article || parsedItem.normId) {
          normItems.push(formatNormMarkdown(parsedItem));
        }
      } catch {
        // Skip incomplete object
      }
    }
    if (normItems.length > 0) {
      sections.push(`## 3. Применимое законодательство\n\n${normItems.join('\n')}`);
    }
  }

  const elementBlockMatch = /"elementChecks"\s*:\s*\[([\s\S]*?)(?:\]\s*,\s*"legalAnalysis"|$)/.exec(trimmed);
  const partialElementLines: string[] = [];
  if (elementBlockMatch) {
    const itemRegex = /\{[^{}]*\}/g;
    let em: RegExpExecArray | null;
    while ((em = itemRegex.exec(elementBlockMatch[1])) !== null) {
      try {
        const item = JSON.parse(em[0]) as StructuredElementCheck;
        if (typeof item.element === 'string' && typeof item.fact === 'string' && item.element.trim()) {
          partialElementLines.push(formatElementCheckMarkdown(item));
        }
      } catch {
        // incomplete element item
      }
    }
  }

  const analysis = extractPartialJsonStringField(trimmed, 'legalAnalysis');
  if (analysis) {
    const prefix = partialElementLines.length
      ? `**Разбор по элементам норм:**\n${partialElementLines.join('\n')}\n\n`
      : '';
    sections.push(`## 4. Юридический анализ\n\n${prefix}${analysis}`);
  }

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

${CITATION_PROTOCOL}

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
