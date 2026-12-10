import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  TextRun,
} from 'docx';
import pdfMake from 'pdfmake/build/pdfmake';
import pdfFonts from 'pdfmake/build/vfs_fonts';
import type { AnalysisMode } from '../types/legal';
import { stripDebateMarkers } from './debateFormat';

let pdfFontsRegistered = false;

function ensurePdfFonts(): void {
  if (pdfFontsRegistered) return;
  const fontsObj =
    (pdfFonts as unknown as { default?: Record<string, string> }).default ||
    (pdfFonts as unknown as Record<string, string>);
  const maker = pdfMake as unknown as {
    addVirtualFileSystem?: (vfs: Record<string, string>) => void;
    vfs?: Record<string, string>;
  };
  if (typeof maker.addVirtualFileSystem === 'function') {
    maker.addVirtualFileSystem(fontsObj);
  } else {
    maker.vfs = fontsObj;
  }
  pdfFontsRegistered = true;
}

export interface InlineRun {
  text: string;
  bold: boolean;
}

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3; runs: InlineRun[] }
  | { type: 'bullet'; runs: InlineRun[] }
  | { type: 'paragraph'; runs: InlineRun[] };

export interface ExportDocumentInput {
  title?: string;
  mode: AnalysisMode;
  documentType?: string;
  content: string;
  date?: Date;
}

export interface ExportHeaderData {
  courtHeader: string;
  documentTitle: string;
  dateLabel: string;
  disclaimer: string;
  fileStem: string;
}

export const ROLEPLAY_DISCLAIMER_TEXT =
  'Вымышленный документ для ролевой игры (Majestic RP · Orlando)';

export function parseInlineBoldRuns(line: string): InlineRun[] {
  const runs: InlineRun[] = [];
  const regex = /\*\*(.+?)\*\*/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      runs.push({ text: line.slice(lastIndex, match.index), bold: false });
    }
    runs.push({ text: match[1], bold: true });
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < line.length) {
    runs.push({ text: line.slice(lastIndex), bold: false });
  }

  return runs.length > 0 ? runs : [{ text: line, bold: false }];
}

export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = stripDebateMarkers(markdown).split('\n');
  const blocks: MarkdownBlock[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('### ')) {
      blocks.push({
        type: 'heading',
        level: 3,
        runs: parseInlineBoldRuns(trimmed.slice(4).trim()),
      });
    } else if (trimmed.startsWith('## ')) {
      blocks.push({
        type: 'heading',
        level: 2,
        runs: parseInlineBoldRuns(trimmed.slice(3).trim()),
      });
    } else if (trimmed.startsWith('# ')) {
      blocks.push({
        type: 'heading',
        level: 1,
        runs: parseInlineBoldRuns(trimmed.slice(2).trim()),
      });
    } else if (/^[-*•]\s+/.test(trimmed)) {
      blocks.push({
        type: 'bullet',
        runs: parseInlineBoldRuns(trimmed.replace(/^[-*•]\s+/, '').trim()),
      });
    } else {
      blocks.push({
        type: 'paragraph',
        runs: parseInlineBoldRuns(trimmed),
      });
    }
  }

  return blocks;
}

export function buildExportHeaderData(input: ExportDocumentInput): ExportHeaderData {
  const dateObj = input.date || new Date();
  const dateLabel = dateObj.toLocaleDateString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

  const fallbackTitle =
    input.mode === 'document'
      ? input.documentType && !input.documentType.startsWith('Автоопределение')
        ? input.documentType
        : 'Проект судебного документа'
      : input.mode === 'consultation'
      ? 'Юридическая консультация'
      : 'Правовое заключение';

  const documentTitle = (input.title || '').trim() || fallbackTitle;
  const safeStem = documentTitle
    .toLowerCase()
    .replace(/[^\wа-яА-ЯёЁ-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'zaklyuchenie-orlando';

  return {
    courtHeader: 'ВЕРХОВНЫЙ СУД ШТАТА SAN ANDREAS · СЕРВЕР ORLANDO',
    documentTitle,
    dateLabel,
    disclaimer: ROLEPLAY_DISCLAIMER_TEXT,
    fileStem: safeStem,
  };
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportAnalysisToDocx(input: ExportDocumentInput): Promise<void> {
  const header = buildExportHeaderData(input);
  const blocks = parseMarkdownBlocks(input.content);

  const docParagraphs: Paragraph[] = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 80 },
      children: [
        new TextRun({
          text: header.courtHeader,
          bold: true,
          size: 20,
          font: 'Times New Roman',
          color: '475569',
        }),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 100 },
      children: [
        new TextRun({
          text: header.documentTitle,
          bold: true,
          size: 30,
          font: 'Times New Roman',
          color: '0F172A',
        }),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 120 },
      children: [
        new TextRun({
          text: `Дата составления: ${header.dateLabel}`,
          size: 20,
          font: 'Times New Roman',
          color: '334155',
        }),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 280 },
      border: {
        top: { style: BorderStyle.SINGLE, size: 6, color: 'CBD5E1' },
        bottom: { style: BorderStyle.SINGLE, size: 12, color: 'D9165E' },
      },
      children: [
        new TextRun({
          text: header.disclaimer,
          italics: true,
          bold: true,
          size: 20,
          font: 'Times New Roman',
          color: '9F1239',
        }),
      ],
    }),
  ];

  for (const block of blocks) {
    const runs = block.runs.map(
      (r) =>
        new TextRun({
          text: r.text,
          bold: r.bold || block.type === 'heading',
          size:
            block.type === 'heading'
              ? block.level === 1
                ? 28
                : block.level === 2
                ? 24
                : 22
              : 22,
          font: 'Times New Roman',
        }),
    );

    if (block.type === 'heading') {
      docParagraphs.push(
        new Paragraph({
          heading:
            block.level === 1
              ? HeadingLevel.HEADING_1
              : block.level === 2
              ? HeadingLevel.HEADING_2
              : HeadingLevel.HEADING_3,
          spacing: { before: 220, after: 100 },
          children: runs,
        }),
      );
    } else if (block.type === 'bullet') {
      docParagraphs.push(
        new Paragraph({
          bullet: { level: 0 },
          spacing: { after: 80 },
          children: runs,
        }),
      );
    } else {
      docParagraphs.push(
        new Paragraph({
          spacing: { after: 120, line: 276 },
          children: runs,
        }),
      );
    }
  }

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            margin: { top: 1134, right: 850, bottom: 1134, left: 1417 },
          },
        },
        children: docParagraphs,
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  triggerBlobDownload(blob, `${header.fileStem}.docx`);
}

export async function exportAnalysisToPdf(input: ExportDocumentInput): Promise<void> {
  ensurePdfFonts();
  const header = buildExportHeaderData(input);
  const blocks = parseMarkdownBlocks(input.content);

  const bodyNodes: Array<Record<string, unknown>> = [];
  for (const block of blocks) {
    const formattedRuns = block.runs.map((r) => ({
      text: r.text,
      bold: r.bold || block.type === 'heading',
    }));

    if (block.type === 'heading') {
      bodyNodes.push({
        text: formattedRuns,
        fontSize: block.level === 1 ? 14 : block.level === 2 ? 12.5 : 11.5,
        bold: true,
        color: '#0F172A',
        margin: [0, 10, 0, 4],
      });
    } else if (block.type === 'bullet') {
      bodyNodes.push({
        text: [{ text: '• ', bold: true }, ...formattedRuns],
        fontSize: 10.5,
        lineHeight: 1.35,
        margin: [10, 0, 0, 4],
      });
    } else {
      bodyNodes.push({
        text: formattedRuns,
        fontSize: 10.5,
        lineHeight: 1.4,
        margin: [0, 0, 0, 6],
      });
    }
  }

  const docDefinition = {
    pageSize: 'A4',
    pageMargins: [48, 44, 42, 44],
    defaultStyle: {
      font: 'Roboto',
      fontSize: 10.5,
      color: '#1E293B',
    },
    content: [
      {
        text: header.courtHeader,
        alignment: 'center',
        fontSize: 9,
        bold: true,
        color: '#475569',
        margin: [0, 0, 0, 4],
      },
      {
        text: header.documentTitle,
        alignment: 'center',
        fontSize: 15,
        bold: true,
        color: '#0F172A',
        margin: [0, 0, 0, 4],
      },
      {
        text: `Дата составления: ${header.dateLabel}`,
        alignment: 'center',
        fontSize: 9.5,
        color: '#475569',
        margin: [0, 0, 0, 8],
      },
      {
        table: {
          widths: ['*'],
          body: [
            [
              {
                text: header.disclaimer,
                alignment: 'center',
                italics: true,
                bold: true,
                fontSize: 9.5,
                color: '#9F1239',
                fillColor: '#FFF1F2',
                margin: [6, 5, 6, 5],
              },
            ],
          ],
        },
        layout: {
          hLineColor: () => '#D9165E',
          vLineColor: () => '#D9165E',
        },
        margin: [0, 0, 0, 14],
      },
      ...bodyNodes,
    ],
  };

  const created = pdfMake.createPdf(docDefinition as unknown as Parameters<typeof pdfMake.createPdf>[0]);
  const blob = await created.getBlob();
  triggerBlobDownload(blob, `${header.fileStem}.pdf`);
}
