import test from 'node:test';
import assert from 'node:assert/strict';
import { computeInspectionHealthStatus } from './inspectionStatus';

test('computeInspectionHealthStatus returns null when no output and no metadata exist', () => {
  const status = computeInspectionHealthStatus({
    hasOutput: false,
    verifiedCitations: [],
    aiVerification: null,
    verifyingCitations: false,
    styleAudit: null,
  });
  assert.equal(status, null);
});

test('computeInspectionHealthStatus returns red when any citation is not found, overriding AI markers', () => {
  const status = computeInspectionHealthStatus({
    hasOutput: true,
    verifiedCitations: [
      { id: '1', rawCitation: 'ст. 1 УК', articleNumber: '1', found: true },
      { id: '2', rawCitation: 'ст. 999 УК', articleNumber: '999', found: false },
    ],
    aiVerification: null,
    verifyingCitations: false,
    styleAudit: {
      clean: false,
      foundCliches: ['важно отметить'],
      emDashCount: 0,
      wordCount: 120,
      emDashPer100Words: 0,
      hasAntithesisTemplate: false,
    },
  });

  assert.equal(status?.tone, 'red');
  assert.match(status?.summaryText ?? '', /не найдено норм в базе: 1/i);
});

test('computeInspectionHealthStatus returns red for found citations with invalid status', () => {
  for (const status of ['quote_mismatch', 'part_missing', 'repealed', 'not_in_prompt', 'ambiguous']) {
    const result = computeInspectionHealthStatus({
      hasOutput: true,
      verifiedCitations: [{ id: status, rawCitation: 'ст. 1 УК', articleNumber: '1', found: true, status: status as never }],
      aiVerification: null,
      verifyingCitations: false,
      styleAudit: null,
    });
    assert.equal(result?.tone, 'red', `status ${status} must not show green`);
  }
});

test('computeInspectionHealthStatus returns red when AI verification reports contradiction or failure', () => {
  const contradicted = computeInspectionHealthStatus({
    hasOutput: true,
    verifiedCitations: [{ id: '1', rawCitation: 'ст. 1 УК', articleNumber: '1', found: true }],
    aiVerification: {
      items: [
        {
          norm: 'ст. 1 УК',
          claim: 'Утверждение',
          verdict: 'contradicts',
          comment: 'Текст иной',
        },
      ],
    },
    verifyingCitations: false,
    styleAudit: {
      clean: true,
      foundCliches: [],
      emDashCount: 0,
      wordCount: 80,
      emDashPer100Words: 0,
      hasAntithesisTemplate: false,
    },
  });
  assert.equal(contradicted?.tone, 'red');

  const failed = computeInspectionHealthStatus({
    hasOutput: true,
    verifiedCitations: [{ id: '1', rawCitation: 'ст. 1 УК', articleNumber: '1', found: true }],
    aiVerification: {
      items: [],
      message: 'Не удалось получить ответ ни от основной, ни от резервных моделей.',
    },
    verifyingCitations: false,
    styleAudit: {
      clean: true,
      foundCliches: [],
      emDashCount: 0,
      wordCount: 80,
      emDashPer100Words: 0,
      hasAntithesisTemplate: false,
    },
  });
  assert.equal(failed?.tone, 'red');
});

test('computeInspectionHealthStatus returns yellow when AI style markers or warnings are present and norms are ok', () => {
  const status = computeInspectionHealthStatus({
    hasOutput: true,
    verifiedCitations: [{ id: '1', rawCitation: 'ст. 1 УК', articleNumber: '1', found: true }],
    aiVerification: {
      items: [
        {
          norm: 'ст. 1 УК',
          claim: 'Утверждение',
          verdict: 'confirmed',
          comment: 'Подтверждено',
        },
      ],
    },
    verifyingCitations: false,
    styleAudit: {
      clean: false,
      foundCliches: ['таким образом'],
      emDashCount: 0,
      wordCount: 150,
      emDashPer100Words: 0,
      hasAntithesisTemplate: false,
    },
  });

  assert.equal(status?.tone, 'yellow');
  assert.match(status?.summaryText ?? '', /таким образом/i);
});

test('computeInspectionHealthStatus returns yellow while verification is in progress or not yet run', () => {
  const pending = computeInspectionHealthStatus({
    hasOutput: true,
    verifiedCitations: [],
    aiVerification: null,
    verifyingCitations: true,
    styleAudit: {
      clean: true,
      foundCliches: [],
      emDashCount: 0,
      wordCount: 50,
      emDashPer100Words: 0,
      hasAntithesisTemplate: false,
    },
  });
  assert.equal(pending?.tone, 'yellow');

  const unverifiedArchive = computeInspectionHealthStatus({
    hasOutput: true,
    verifiedCitations: [],
    aiVerification: null,
    verifyingCitations: false,
    styleAudit: null,
  });
  assert.equal(unverifiedArchive?.tone, 'yellow');
});

test('computeInspectionHealthStatus returns green when all checks pass cleanly', () => {
  const status = computeInspectionHealthStatus({
    hasOutput: true,
    verifiedCitations: [{ id: '1', rawCitation: 'ст. 1 УК', articleNumber: '1', found: true }],
    aiVerification: {
      items: [
        {
          norm: 'ст. 1 УК',
          claim: 'Верно',
          verdict: 'confirmed',
          comment: 'Совпадает',
        },
      ],
    },
    verifyingCitations: false,
    styleAudit: {
      clean: true,
      foundCliches: [],
      emDashCount: 1,
      wordCount: 240,
      emDashPer100Words: 0.4,
      hasAntithesisTemplate: false,
    },
  });

  assert.equal(status?.tone, 'green');
});
