import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMonthsClamp, diffDays, todayIn, tzOffsetMinutes, isValidDate, monthsBetweenInclusive } from '../worker/core/dates.ts';
import { expand, monthlyOnDay, yearlyOn, parseRRule } from '../worker/core/recurrence.ts';
import { requiredMonthlyDeposit, splitEven, parseRate } from '../worker/core/money.ts';
import { expandItems, makeItem } from '../worker/core/timed-items.ts';

test('dates: month math clamps to month end', () => {
  assert.equal(addMonthsClamp('2027-01-31', 1), '2027-02-28');
  assert.equal(addMonthsClamp('2028-01-31', 1), '2028-02-29');
  assert.equal(addMonthsClamp('2026-12-15', 1), '2027-01-15');
  assert.equal(diffDays('2026-12-30', '2027-01-02'), 3);
  assert.equal(monthsBetweenInclusive('2026-12', '2027-12'), 13);
  assert.ok(isValidDate('2028-02-29'));
  assert.ok(!isValidDate('2027-02-29'));
});

test('dates: time zones come from IANA names', () => {
  const at = new Date('2026-11-29T02:30:00Z');
  assert.equal(todayIn('America/Sao_Paulo', at), '2026-11-28');
  assert.equal(todayIn('UTC', at), '2026-11-29');
  assert.equal(tzOffsetMinutes('America/Sao_Paulo', at), -180);
});

test('recurrence: monthly on the 31st falls back to month end', () => {
  const rule = monthlyOnDay(31);
  assert.equal(rule, 'FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1');
  assert.deepEqual(expand(rule, '2027-01-31', '2027-01-01', '2027-05-31'),
    ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
});

test('recurrence: monthly on a normal day, with UNTIL', () => {
  assert.deepEqual(expand(monthlyOnDay(5, '2027-03-31'), '2026-12-05', '2026-01-01', '2030-01-01'),
    ['2026-12-05', '2027-01-05', '2027-02-05', '2027-03-05']);
});

test('recurrence: Feb 29 birthdays become the last day of February', () => {
  const rule = yearlyOn(2, 29);
  assert.deepEqual(expand(rule, '2000-02-29', '2027-01-01', '2028-12-31'), ['2027-02-28', '2028-02-29']);
});

test('recurrence: yearly, weekly, daily, COUNT', () => {
  assert.deepEqual(expand(yearlyOn(3, 14), '1990-03-14', '2027-01-01', '2028-12-31'), ['2027-03-14', '2028-03-14']);
  assert.deepEqual(expand('FREQ=WEEKLY', '2026-12-01', '2026-12-01', '2026-12-31'),
    ['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29']);
  assert.deepEqual(expand('FREQ=DAILY;COUNT=3', '2026-12-30', '2026-01-01', '2027-12-31'), ['2026-12-30', '2026-12-31', '2027-01-01']);
  assert.deepEqual(expand('FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20270228', '2026-12-31', '2026-12-01', '2027-12-31'),
    ['2026-12-31', '2027-01-31', '2027-02-28']);
  assert.throws(() => parseRRule('FREQ=HOURLY'));
  assert.throws(() => parseRRule('FREQ=MONTHLY;BYDAY=MO'));
});

test('money: house fund reference values', () => {
  // R$100k by Dec 2027, 13 monthly deposits, 0.75% a month.
  assert.equal(requiredMonthlyDeposit({ targetMinor: 10_000_000, startMinor: 0, monthlyRate: 0.0075, months: 13 }), 729_746);
  assert.equal(requiredMonthlyDeposit({ targetMinor: 10_000_000, startMinor: 5_500_000, monthlyRate: 0.0075, months: 13 }), 287_443);
  assert.equal(requiredMonthlyDeposit({ targetMinor: 10_000_000, startMinor: 5_500_000, monthlyRate: 0, months: 13 }), 346_154);
  assert.equal(requiredMonthlyDeposit({ targetMinor: 100, startMinor: 200, monthlyRate: 0.01, months: 3 }), 0);
});

test('money: splits never lose a cent', () => {
  for (const [total, n] of [[100, 3], [1, 7], [-1000, 3], [999_999, 13]] as const) {
    const parts = splitEven(total, n);
    assert.equal(parts.reduce((a, b) => a + b, 0), total);
    assert.ok(Math.max(...parts) - Math.min(...parts) <= 1);
  }
  assert.throws(() => splitEven(1.5, 2));
  assert.throws(() => parseRate('0,75'));
  assert.equal(parseRate('0.0075'), 0.0075);
});

test('timed items: expansion dedupes, sorts and keeps stable ids', () => {
  const a = makeItem({ module: 'gifts', entityId: 'o1', kind: 'occasion', title: "Ana's birthday", date: '1990-03-14', tz: 'UTC', recurrence: yearlyOn(3, 14) });
  const b = makeItem({ module: 'vault', entityId: 'd1', kind: 'doc_expiry', title: 'Passport expires', date: '2027-03-01', tz: 'UTC' });
  const out = expandItems([a, b, b], '2027-01-01', '2027-12-31');
  assert.deepEqual(out.map((x) => x.id), ['vault:d1:doc_expiry', 'gifts:o1:occasion:2027-03-14']);
  assert.equal(out[1].seriesId, 'gifts:o1:occasion');
});
