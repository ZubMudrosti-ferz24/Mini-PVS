export interface LegalTextIntegrityFingerprint {
  citations: string[];
  quotedText: string[];
  verificationMarkers: string[];
}
const LEGAL_REFERENCE_REGEX = /(?:ст\.?|стать(?:я|и|е|ю|ях|ям)|ч\.?|част(?:ь|и)|п\.?|пункт(?:а|е|у)?|подпункт(?:а|е|у)?)\s*№?\s*\d+(?:[.\-]\d+)*[а-яa-z]?/giu;
const QUOTED_TEXT_REGEX = /«[^»]{1,1200}»|“[^”]{1,1200}”|"[^"]{1,1200}"/gu;
export function getLegalTextIntegrityFingerprint(text: string): LegalTextIntegrityFingerprint {
  return {
    citations: Array.from(text.matchAll(LEGAL_REFERENCE_REGEX), (match) => {
      const value = match[0].replace(/\s+/g, ' ').trim().toLowerCase();
      const parsed = /^([а-яё.]+)\s*№?\s*(\d+(?:[.\-]\d+)*[а-яa-z]?)$/iu.exec(value);
      if (!parsed) return value;
      const rawPrefix = parsed[1].replace(/\./g, '');
      const prefix = rawPrefix.startsWith('ст')
        ? 'ст'
        : rawPrefix.startsWith('част') || rawPrefix.startsWith('ч')
          ? 'ч'
          : rawPrefix.startsWith('подпункт')
            ? 'подпункт'
            : rawPrefix.startsWith('пункт') || rawPrefix.startsWith('п')
              ? 'п'
              : rawPrefix;
      return `${prefix}:${parsed[2]}`;
    }),
    quotedText: Array.from(text.matchAll(QUOTED_TEXT_REGEX), (match) => match[0]),
    verificationMarkers: Array.from(
      text.matchAll(/\[ПРОВЕРИТЬ ПО ИГРОВОМУ ЗАКОНОДАТЕЛЬСТВУ\]/giu),
      (match) => match[0].toLocaleUpperCase('ru-RU'),
    ),
  };
}
export function hasSameLegalTextIntegrity(before: string, after: string): boolean {
  return JSON.stringify(getLegalTextIntegrityFingerprint(before)) ===
    JSON.stringify(getLegalTextIntegrityFingerprint(after));
}
