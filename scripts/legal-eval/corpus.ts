import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HierarchyLevel, LawAct } from '../../src/types/legal';
import { parseLegislationText } from '../../src/utils/legalParser';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BUILTIN_CORPUS_DIR = path.join(HERE, 'corpus');

const BUILTIN_META: Record<string, { title: string; shortCode: string; level: HierarchyLevel }> = {
  'pk.txt': { title: 'Процессуальный кодекс (учебная база)', shortCode: 'ПК', level: 3 },
  'uk.txt': { title: 'Уголовный кодекс (учебная база)', shortCode: 'УК', level: 3 },
  'zchp.txt': { title: 'Закон "О чрезвычайном положении" (учебная база)', shortCode: 'ЗоЧП', level: 4 },
};

function makeAct(
  fileName: string,
  fullText: string,
  meta: { title: string; shortCode: string; level: HierarchyLevel },
): LawAct {
  const articles = parseLegislationText(fullText);
  const now = 0;
  return {
    id: `eval_${meta.shortCode}`,
    chamberId: 'eval',
    title: meta.title,
    shortCode: meta.shortCode,
    hierarchyLevel: meta.level,
    editionDate: 'учебная',
    editionStatus: 'active',
    articleCount: articles.length,
    charCount: fullText.length,
    chunkCount: 1,
    fullText,
    articles,
    authorId: 'eval',
    createdAtMs: now,
    updatedAtMs: now,
  };
}

/**
 * Загружает акты из каталога. Для встроенного каталога мета-данные известны;
 * для чужого каталога (--laws-dir) код акта = имя файла без расширения, уровень 3.
 */
export function loadCorpus(dir: string = BUILTIN_CORPUS_DIR, only?: string[]): LawAct[] {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).sort();
  const acts: LawAct[] = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    const meta =
      dir === BUILTIN_CORPUS_DIR && BUILTIN_META[file]
        ? BUILTIN_META[file]
        : {
            title: text.split('\n')[0].trim().slice(0, 140) || file,
            shortCode: file.replace(/\.txt$/, ''),
            level: 3 as HierarchyLevel,
          };
    if (only && only.length > 0 && !only.includes(meta.shortCode)) continue;
    acts.push(makeAct(file, text, meta));
  }
  return acts;
}
