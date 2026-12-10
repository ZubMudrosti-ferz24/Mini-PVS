import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEBATE_ROUNDS_HEADING,
  DEBATE_ROUNDS_MARKER,
  splitDebateOutput,
  stripDebateMarkers,
} from './debateFormat';

test('splitDebateOutput returns whole content as mainContent when no debate marker is present', () => {
  const input = '# Позиция прокурора\n\nТекст\n\n---\n\n# Итоговая оценка судьи\n\nВывод';
  const result = splitDebateOutput(input);
  assert.equal(result.mainContent, input);
  assert.equal(result.roundsContent, null);
});

test('splitDebateOutput separates main conclusion from intermediate rounds via marker', () => {
  const input = [
    '# Финальная позиция прокурора\n\nОбвинение финал',
    '# Итоговая оценка судьи\n\nРешение судьи',
    `${DEBATE_ROUNDS_MARKER}\n\n${DEBATE_ROUNDS_HEADING}\n\nРаунд 1 текст`,
  ].join('\n\n---\n\n');

  const result = splitDebateOutput(input);
  assert.equal(
    result.mainContent,
    '# Финальная позиция прокурора\n\nОбвинение финал\n\n---\n\n# Итоговая оценка судьи\n\nРешение судьи',
  );
  assert.ok(result.roundsContent?.startsWith(DEBATE_ROUNDS_HEADING));
  assert.ok(result.roundsContent?.includes('Раунд 1 текст'));
});

test('splitDebateOutput falls back to heading split after stripDebateMarkers', () => {
  const raw = [
    '# Финальная позиция прокурора\n\nФинал',
    `${DEBATE_ROUNDS_MARKER}\n\n${DEBATE_ROUNDS_HEADING}\n\nРаунд 1`,
  ].join('\n\n---\n\n');
  const stripped = stripDebateMarkers(raw);
  assert.equal(stripped.includes(DEBATE_ROUNDS_MARKER), false);

  const result = splitDebateOutput(stripped);
  assert.equal(result.mainContent, '# Финальная позиция прокурора\n\nФинал');
  assert.ok(result.roundsContent?.startsWith(DEBATE_ROUNDS_HEADING));
});
