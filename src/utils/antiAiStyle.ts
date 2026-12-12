export const BANNED_AI_PHRASES: readonly string[] = [
  'стоит отметить',
  'важно подчеркнуть',
  'нельзя не отметить',
  'следует особо выделить',
  'в современном мире',
  'в текущих реалиях',
  'в современных реалиях',
  'в рамках данного вопроса',
  'давайте разберёмся',
  'давайте разберемся',
  'давайте погрузимся',
  'подводя итог',
  'в заключение хочется',
  'играет ключевую роль',
  'является неотъемлемой частью',
  'краеугольный камень',
  'несомненно',
  'безусловно',
  'с точки зрения практики',
  'открывает новые возможности',
  'комплексный подход',
  'настоящим доводим до вашего сведения',
  'надеюсь, это поможет',
  'обращайтесь, если возникнут вопросы',
];

export interface StyleAuditResult {
  clean: boolean;
  foundCliches: string[];
  emDashCount: number;
  wordCount: number;
  emDashPer100Words: number;
  hasAntithesisTemplate: boolean;
}

export function auditAiCliches(text: string): StyleAuditResult {
  const lower = text.toLowerCase();
  const foundCliches = BANNED_AI_PHRASES.filter((phrase) => lower.includes(phrase));
  const emDashCount = (text.match(/—/g) || []).length;
  const words = text.trim().split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const emDashPer100Words = wordCount > 0 ? Math.round((emDashCount / wordCount) * 1000) / 10 : 0;
  const hasAntithesisTemplate = /это не просто\s+[^,.]+,\s*(?:а|это)\s*[—\-]/i.test(text);

  const clean =
    foundCliches.length === 0 &&
    !hasAntithesisTemplate &&
    emDashPer100Words <= 4.5;

  return {
    clean,
    foundCliches,
    emDashCount,
    wordCount,
    emDashPer100Words,
    hasAntithesisTemplate,
  };
}

export interface ProblematicParagraphScan {
  clean: boolean;
  paragraphs: string[];
  problematicIndices: number[];
  audit: StyleAuditResult;
}

export function findProblematicParagraphs(text: string): ProblematicParagraphScan {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  const audit = auditAiCliches(normalized);
  const paragraphs = normalized ? normalized.split(/\n{2,}/) : [];

  if (audit.clean || paragraphs.length === 0) {
    return {
      clean: true,
      paragraphs,
      problematicIndices: [],
      audit,
    };
  }

  const problematicIndices: number[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const pAudit = auditAiCliches(paragraphs[i]);
    const hasExcessiveGlobalDashes =
      audit.emDashPer100Words > 4.5 && pAudit.emDashCount >= 1;
    if (
      pAudit.foundCliches.length > 0 ||
      pAudit.hasAntithesisTemplate ||
      (pAudit.emDashPer100Words > 4.5 && pAudit.emDashCount >= 2) ||
      hasExcessiveGlobalDashes
    ) {
      problematicIndices.push(i);
    }
  }

  // Fallback if global heuristic triggered without a single isolated paragraph
  if (problematicIndices.length === 0 && paragraphs.length > 0) {
    for (let i = 0; i < paragraphs.length; i++) {
      if (paragraphs[i].includes('—')) problematicIndices.push(i);
    }
    if (problematicIndices.length === 0) {
      problematicIndices.push(0);
    }
  }

  return {
    clean: false,
    paragraphs,
    problematicIndices,
    audit,
  };
}

export function extractRewrittenParagraphBlocks(
  rawResponse: string,
  expectedIndices: number[],
): Map<number, string> | null {
  const map = new Map<number, string>();
  const blockRegex = /<<<P_(\d+)>>>\s*([\s\S]*?)\s*<<<END_P_\1>>>/g;
  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(rawResponse)) !== null) {
    const idx = Number(match[1]);
    const content = (match[2] || '').trim();
    if (expectedIndices.includes(idx) && content) {
      map.set(idx, content);
    }
  }
  if (map.size === expectedIndices.length) {
    return map;
  }
  return null;
}

export function reassembleParagraphs(
  originalParagraphs: string[],
  replacements: Map<number, string>,
): string {
  return originalParagraphs
    .map((para, idx) => replacements.get(idx) ?? para)
    .join('\n\n');
}

export const ANTI_AI_STYLE_DIRECTIVE = `СТИЛЬ И ФОРМАТ ИЗЛОЖЕНИЯ:
Пиши как практикующий судья или юрист: сухо, естественно, связно и по существу. Основной формат — полноценные абзацы с логическими переходами, а не перечни.
НЕ используй маркированные списки, кружочки (•), дефисы в начале строк или разбивку каждой мысли на отдельный пункт. Не превращай связный юридический анализ в список. Не ставь отдельный маркер перед каждым предложением.
Используй заголовки разделов и обычные абзацы. Нумерацию допускай только для действительно самостоятельных этапов, требований или вопросов, когда без неё теряется ясность. Исключение — обязательное оформление реквизитов и дословных цитат норм по протоколу ниже; даже там не добавляй декоративные списки.
Избегай канцелярских вводных и штампов ИИ («стоит отметить», «важно подчеркнуть», «несомненно», «безусловно», «подводя итог», «играет ключевую роль», формула «Это не просто X, это — Y»), лишних длинных тире (—), пафосных эпитетов и завершающих вежливых фраз.`.trim();
