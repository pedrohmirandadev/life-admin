// Client-side date helpers of the review screen, and the words of its dictionaries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mondayOf, shiftDays, shiftMonth, isDateKey, isMonthKey, isYearKey } from '../app/review/dates.ts';
import { translate } from '../lib/i18n/index.ts';
import { tr } from '../worker/core/i18n.ts';

test('review dates: Monday of a week, month and day shifts across year ends', () => {
  assert.equal(mondayOf('2025-12-07'), '2025-12-01');
  assert.equal(mondayOf('2025-12-08'), '2025-12-08');
  assert.equal(shiftDays('2025-12-29', 7), '2026-01-05');
  assert.equal(shiftDays('2026-03-01', -1), '2026-02-28');
  assert.equal(shiftMonth('2025-12', 1), '2026-01');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.ok(isDateKey('2025-12-01') && !isDateKey('2025-13-01') && !isDateKey(null));
  assert.ok(isMonthKey('2025-12') && !isMonthKey('2025-1'));
  assert.ok(isYearKey('2025') && !isYearKey('25'));
});

test('review words: plurals and the committed-line labels in both languages', () => {
  assert.equal(translate('en', 'review.warn.import_age', { count: 1 }), 'Last bank import was 1 day ago.');
  assert.equal(translate('pt-BR', 'review.warn.import_age', { count: 3 }), 'O último extrato foi importado há 3 dias.');
  assert.equal(translate('pt-BR', 'review.line.goal', { name: 'Casa' }), 'Meta: Casa');
  assert.equal(translate('en', 'review.line.yearly', { name: 'IPVA' }), 'IPVA (1/12 of the year)');
  assert.equal(tr({ uiLanguage: 'pt-BR' }, 'review.push.week'), 'Sua revisão semanal está pronta');
});
