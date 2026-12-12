export interface LegalTextIntegrityFingerprint {
  citations: string[];
  quotedText: string[];
}
const LEGAL_REFERENCE_REGEX = /(?:ст\.?|стать(?:я|и|е|ю|ях|ям)|ч\.?|част(?:ь|и)|п\.?|пункт(?:а|е|у)?|подпункт(?:а|е|у)?)\s*№?\s*\d+(?:[.\-]\d+)*[а-яa-z]?/giu;
const QUOTED_TEXT_REGEX = /«[^»]{1,1200}»|“[^”]{1,1200}”|"[^"]{1,1200}"/gu;
export function getLegalTextIntegrityFingerprint(text: string): LegalTextIntegrityFingerprint {
  return {
    citations: Array.from(text.matchAll(LEGAL_REFERENCE_REGEX), (match) =>
      match[0].replace(/\s+/g, ' ').trim().toLowerCase(),
    ),
    quotedText: Array.from(text.matchAll(QUOTED_TEXT_REGEX), (match) => match[0]),
  };
}
export function hasSameLegalTextIntegrity(before: string, after: string): boolean {
  return JSON.stringify(getLegalTextIntegrityFingerprint(before)) ===
    JSON.stringify(getLegalTextIntegrityFingerprint(after));
}
