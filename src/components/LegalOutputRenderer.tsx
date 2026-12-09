import React from 'react';

interface LegalOutputRendererProps {
  content: string;
  headingPrefix?: string;
}

const CHECK_MARKER = '[ПРОВЕРИТЬ ПО ИГРОВОМУ ЗАКОНОДАТЕЛЬСТВУ]';

function renderTextWithBoldAndCode(text: string, keyPrefix: string): React.ReactNode[] {
  const cleaned = text.replace(/`(\[ПРОВЕРИТЬ ПО ИГРОВОМУ ЗАКОНОДАТЕЛЬСТВУ\])`/g, '$1');
  const boldParts = cleaned.split(/(\*\*[^*]+\*\*)/g);
  const nodes: React.ReactNode[] = [];

  boldParts.forEach((bp, idx) => {
    if (bp.startsWith('**') && bp.endsWith('**') && bp.length > 4) {
      nodes.push(
        <strong key={`${keyPrefix}_b_${idx}`} className="font-semibold text-slate-900 dark:text-white">
          {renderMarkersOnly(bp.slice(2, -2), `${keyPrefix}_bm_${idx}`)}
        </strong>,
      );
    } else if (bp) {
      nodes.push(...renderMarkersOnly(bp, `${keyPrefix}_t_${idx}`));
    }
  });

  return nodes;
}

function renderMarkersOnly(text: string, keyPrefix: string): React.ReactNode[] {
  const parts = text.split(CHECK_MARKER);
  const nodes: React.ReactNode[] = [];

  parts.forEach((segment, idx) => {
    if (segment) {
      nodes.push(<React.Fragment key={`${keyPrefix}_s_${idx}`}>{segment}</React.Fragment>);
    }
    if (idx < parts.length - 1) {
      nodes.push(
        <span
          key={`${keyPrefix}_m_${idx}`}
          className="inline-block font-mono-tabular text-xs font-medium text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700/60 px-1.5 py-0.5 rounded mx-0.5"
        >
          {CHECK_MARKER}
        </span>,
      );
    }
  });

  return nodes;
}

export const LegalOutputRenderer: React.FC<LegalOutputRendererProps> = ({ content, headingPrefix }) => {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const elements: React.ReactNode[] = [];
  let ulItems: string[] = [];
  let olItems: string[] = [];

  const flushLists = (keyBase: number) => {
    if (ulItems.length > 0) {
      elements.push(
        <ul
          key={`ul_${keyBase}`}
          className="my-3 space-y-1.5 pl-5 list-disc text-[15px] leading-relaxed text-slate-800 dark:text-[#E4E4E7]"
        >
          {ulItems.map((item, i) => (
            <li key={`li_${keyBase}_${i}`}>
              {renderTextWithBoldAndCode(item, `ul_${keyBase}_${i}`)}
            </li>
          ))}
        </ul>,
      );
      ulItems = [];
    }
    if (olItems.length > 0) {
      elements.push(
        <ol
          key={`ol_${keyBase}`}
          className="my-3 space-y-1.5 pl-5 list-decimal text-[15px] leading-relaxed text-slate-800 dark:text-[#E4E4E7]"
        >
          {olItems.map((item, i) => (
            <li key={`oli_${keyBase}_${i}`}>
              {renderTextWithBoldAndCode(item, `ol_${keyBase}_${i}`)}
            </li>
          ))}
        </ol>,
      );
      olItems = [];
    }
  };

  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();

    if (!line) {
      flushLists(index);
      return;
    }

    if (line.startsWith('### ')) {
      flushLists(index);
      elements.push(
        <h3
          key={`h3_${index}`}
          id={headingPrefix ? `${headingPrefix}-heading-${index}` : undefined}
          data-toc-id={headingPrefix ? `${headingPrefix}-heading-${index}` : undefined}
          className="font-display text-lg font-bold text-slate-900 dark:text-white mt-5 mb-2 first:mt-0"
        >
          {renderTextWithBoldAndCode(line.slice(4), `h3_${index}`)}
        </h3>,
      );
      return;
    }

    if (line.startsWith('## ')) {
      flushLists(index);
      elements.push(
        <h2
          key={`h2_${index}`}
          id={headingPrefix ? `${headingPrefix}-heading-${index}` : undefined}
          data-toc-id={headingPrefix ? `${headingPrefix}-heading-${index}` : undefined}
          className="font-display text-xl font-bold text-slate-900 dark:text-white mt-6 mb-2.5 pb-1.5 border-b border-slate-200 dark:border-[#2A2A33] first:mt-0"
        >
          {renderTextWithBoldAndCode(line.slice(3), `h2_${index}`)}
        </h2>,
      );
      return;
    }

    if (line.startsWith('# ')) {
      flushLists(index);
      elements.push(
        <h1
          key={`h1_${index}`}
          id={headingPrefix ? `${headingPrefix}-heading-${index}` : undefined}
          data-toc-id={headingPrefix ? `${headingPrefix}-heading-${index}` : undefined}
          className="font-display text-2xl font-bold text-slate-900 dark:text-white mb-3"
        >
          {renderTextWithBoldAndCode(line.slice(2), `h1_${index}`)}
        </h1>,
      );
      return;
    }

    if (line.startsWith('* ') || line.startsWith('- ') || line.startsWith('— ')) {
      if (olItems.length > 0) flushLists(index);
      ulItems.push(line.slice(2).trim());
      return;
    }

    const olMatch = line.match(/^\d+\.\s+(.*)$/);
    if (olMatch) {
      if (ulItems.length > 0) flushLists(index);
      olItems.push(olMatch[1].trim());
      return;
    }

    flushLists(index);
    elements.push(
      <p key={`p_${index}`} className="text-[15px] leading-relaxed text-slate-800 dark:text-[#E4E4E7] my-2.5">
        {renderTextWithBoldAndCode(line, `p_${index}`)}
      </p>,
    );
  });

  flushLists(lines.length);

  return <div className="max-w-none">{elements}</div>;
};
