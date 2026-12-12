import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLegislationDetailed, parseLegislationText } from './legalParser';

test('ссылка «статьи 5 настоящего Кодекса» в начале строки не создаёт ложную статью', () => {
  const text = [
    'Статья 1. Основания задержания',
    'Задержание допускается только в случаях,',
    'Статья 5 настоящего Кодекса применяется к лицам,',
    'совершившим правонарушение.',
    'Статья 2. Права задержанного',
    'Задержанный вправе молчать.',
  ].join('\n');
  const segs = parseLegislationText(text);
  assert.deepEqual(
    segs.map((s) => s.articleNumber),
    ['Ст. 1', 'Ст. 2'],
  );
  assert.match(segs[0].content, /совершившим правонарушение/);
});

test('«Статья 12 УК SA предусмотрено…» и ссылка с запятой не считаются заголовками', () => {
  const text = [
    'Статья 1. Общие положения',
    'Текст.',
    'Статья 12 УК SA предусмотрено наказание,',
    'в виде штрафа.',
    'Статья 2. Следующая',
    'Текст.',
  ].join('\n');
  const segs = parseLegislationText(text);
  assert.deepEqual(segs.map((s) => s.articleNumber), ['Ст. 1', 'Ст. 2']);
});

test('поддерживаются номера 12.1, 12-1, «Ст. 7а» и римские главы', () => {
  const text = [
    'Глава II. Преступления',
    'Статья 12.1. Убийство',
    'Текст 12.1',
    'Ст. 12-2 Кража',
    'Текст 12-2',
    'Статья 7а. Особый случай',
    'Текст 7а',
  ].join('\n');
  const segs = parseLegislationText(text);
  assert.deepEqual(segs.map((s) => s.articleNumber), ['Ст. 12.1', 'Ст. 12-2', 'Ст. 7а']);
  assert.equal(segs[0].chapter, 'Глава II. Преступления');
  assert.equal(segs[1].chapter, 'Глава II. Преступления');
  assert.equal(segs[1].heading, 'Кража');
});

test('преамбула выделяется отдельным сегментом и не приклеивается к первой статье', () => {
  const text = [
    'Настоящий кодекс определяет порядок.',
    'Определения: задержание — это кратковременное ограничение свободы.',
    'Статья 1. Первая статья',
    'Текст первой статьи.',
  ].join('\n');
  const { segments } = parseLegislationDetailed(text);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].isPreamble, true);
  assert.equal(segments[0].articleNumber, 'Преамбула');
  assert.match(segments[0].content, /Определения/);
  assert.equal(segments[1].articleNumber, 'Ст. 1');
  assert.doesNotMatch(segments[1].content, /Определения/);
});

test('строка «Глава» не попадает в тело предыдущей статьи, а идёт в начало следующей и в метаданные', () => {
  const text = [
    'Глава I. Общие положения',
    'Статья 1. Основные начала',
    'Правосудие осуществляется только судом.',
    'Глава II. Процедуры',
    'Статья 2. Порядок',
    'Сотрудник обязан разъяснить права.',
  ].join('\n');
  const segs = parseLegislationText(text);
  assert.equal(segs.length, 2);
  assert.doesNotMatch(segs[0].content, /Глава II/);
  assert.match(segs[1].content, /^Глава II\. Процедуры/);
  assert.equal(segs[0].chapter, 'Глава I. Общие положения');
  assert.equal(segs[1].chapter, 'Глава II. Процедуры');
});

test('статьи «Утратила силу» помечаются repealed, а обычные нет', () => {
  const text = [
    'Статья 1. Действующая норма',
    'Нельзя применять исключено ли это, не определено. Текст достаточно длинный, чтобы не считаться короткой отменой статьи, и описывает порядок действий сотрудника при задержании, включая все обязательные процедуры подробно и без сокращений в рамках настоящего акта.',
    'Статья 2. Утратила силу',
    'Статья 3. Старая норма',
    'Исключена.',
  ].join('\n');
  const segs = parseLegislationText(text);
  assert.equal(segs[0].repealed, undefined);
  assert.equal(segs[1].repealed, true);
  assert.equal(segs[2].repealed, true);
});

test('части и пункты размечаются и сохраняют продолжения строк', () => {
  const text = [
    'Статья 14. Задержание',
    '1. Сотрудник обязан представиться.',
    '2. Сотрудник обязан разъяснить:',
    '1) основание задержания;',
    '2) право на адвоката,',
    'и право хранить молчание;',
    'а) исключение для патруля',
    '2.1. Дополнительное правило.',
  ].join('\n');
  const [art] = parseLegislationText(text);
  assert.ok(art.parts);
  const numbers = art.parts!.map((p) => p.number);
  assert.deepEqual(numbers, ['1', '2', '2.1']);
  const part2 = art.parts![1];
  assert.deepEqual(part2.points.map((p) => p.label), ['1', '2', 'а']);
  assert.match(part2.points[1].text, /право хранить молчание/);
});

test('числовые пункты с точкой после номера и длинным текстом распознаются', () => {
  const text = [
    '1.1. Во время чрезвычайного положения вводится комендантский час на территории всего штата.',
    'Текст первой нормы.',
    '1.2. На период действия режима вводятся дополнительные ограничения.',
    'Текст второй нормы.',
    '1.3. Решение принимается уполномоченным органом.',
    'Текст третьей нормы.',
  ].join('\\n');
  const parsed = parseLegislationDetailed(text);
  assert.equal(parsed.scheme, 'numeric');
  assert.deepEqual(parsed.segments.map((s) => s.articleNumber), ['Ст. 1.1', 'Ст. 1.2', 'Ст. 1.3']);
});

test('статья без частей не получает parts', () => {
  const [art] = parseLegislationText('Статья 1. Просто\nОдин абзац без нумерации.');
  assert.equal(art.parts, undefined);
});

test('нумерация без слова «Статья» (1. Название) распознаётся как numeric', () => {
  const text = [
    '1. Общие положения',
    'Текст раздела один.',
    '2. Права и обязанности',
    'Текст раздела два.',
    '3. Ответственность',
    'Текст раздела три.',
  ].join('\n');
  const parsed = parseLegislationDetailed(text);
  assert.equal(parsed.scheme, 'numeric');
  assert.deepEqual(parsed.segments.map((s) => s.articleNumber), ['Ст. 1', 'Ст. 2', 'Ст. 3']);
});

test('текст без заголовков: короткий остаётся одним куском (none), длинный нарезается (chunked)', () => {
  const short = parseLegislationDetailed('Просто абзац без структуры.');
  assert.equal(short.scheme, 'none');
  assert.equal(short.segments[0].articleNumber, 'Фрагмент 1');

  const long = parseLegislationDetailed(('Длинный абзац без статей. '.repeat(40) + '\n\n').repeat(8));
  assert.equal(long.scheme, 'chunked');
  assert.ok(long.segments.length > 1);
  assert.match(long.segments[0].articleNumber, /^Раздел 1$/);
});

test('пустой текст даёт пустой результат', () => {
  assert.deepEqual(parseLegislationText('   \n  '), []);
});

test('нумерация «глава.пункт» без слова «Статья» разбирается на отдельные нормы', () => {
  const text = [
    'Закон "О чрезвычайном положении"',
    '',
    'Глава I. Общее положение​',
    '1.1 Во время ЧП вводится комендантский час с 23:00 до 06:00.',
    'Разрешен обыск граждан.',
    '1.2 Все операции согласуются с Генералом.',
    'osr9x61.png',
    'Глава II. Чрезвычайное положение',
    '2.9 Запрещаются любые собрания.',
    '2.9.1 При сопротивлении разрешено задержание.',
    '2.10 Приоритет EMS на силовых структурах.',
  ].join('\n');
  const r = parseLegislationDetailed(text);
  assert.equal(r.scheme, 'numeric');
  const nums = r.segments.map((s) => s.articleNumber);
  assert.deepEqual(nums, ['Преамбула', 'Ст. 1.1', 'Ст. 1.2', 'Ст. 2.9', 'Ст. 2.9.1', 'Ст. 2.10']);
  assert.ok(!r.segments.some((s) => s.content.includes('osr9x61')));
  assert.ok(r.segments[1].content.includes('Разрешен обыск'));
  assert.equal(r.segments[3].chapter, 'Глава II. Чрезвычайное положение');
});
