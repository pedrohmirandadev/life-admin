// Upkeep schedule logic: date maths, km/date "whichever first", privacy titles, validation, templates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advanceAfterDone, advanceFixed, dueStatus, GENERIC_HEALTH_TITLES, timedTitle, validateItem } from '../worker/modules/upkeep-schedule.ts';
import { TEMPLATES, templatesFor } from '../worker/modules/upkeep-templates.ts';
import { DEFAULT_SETTINGS } from '../worker/core/db.ts';
import type { HealthKind } from '../shared/types.ts';

const EN = { uiLanguage: 'en' as const };
const PT = { uiLanguage: 'pt-BR' as const };
const ANA = { name: 'Ana', kind: 'person' as const };
const THOR = { name: 'Thor', kind: 'pet' as const };
void DEFAULT_SETTINGS;

test('advanceAfterDone month end and leap year', () => {
  assert.equal(advanceAfterDone({ interval_months: 1, interval_km: null }, '2027-01-31', null).next_due_date, '2027-02-28');
  assert.equal(advanceAfterDone({ interval_months: 1, interval_km: null }, '2028-01-31', null).next_due_date, '2028-02-29');
  assert.equal(advanceAfterDone({ interval_months: 12, interval_km: null }, '2028-02-29', null).next_due_date, '2029-02-28');
  assert.equal(advanceAfterDone({ interval_months: 6, interval_km: null }, '2027-08-31', null).next_due_date, '2028-02-29');
});

test('advanceAfterDone km', () => {
  const r = advanceAfterDone({ interval_months: 12, interval_km: 10000 }, '2027-03-01', 40000);
  assert.deepEqual(r, { next_due_date: '2028-03-01', next_due_km: 50000 });
  assert.equal(advanceAfterDone({ interval_months: 12, interval_km: 10000 }, '2027-03-01', null).next_due_km, null);
  assert.deepEqual(advanceAfterDone({ interval_months: null, interval_km: 10000 }, '2027-03-01', 5000), { next_due_date: null, next_due_km: 15000 });
  assert.equal(advanceAfterDone({ interval_months: 3, interval_km: null }, '2027-03-01', 5000).next_due_km, null);
});

test('advanceFixed yearly', () => {
  const rule = 'FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=20';
  assert.equal(advanceFixed(rule, '2027-01-20'), '2028-01-20');
  assert.equal(advanceFixed(rule, '2027-01-19'), '2027-01-20');
  assert.equal(advanceFixed('FREQ=YEARLY;INTERVAL=10', '2027-05-04'), '2037-05-04');
  assert.throws(() => advanceFixed('FREQ=NOPE', '2027-01-20'));
});

test('dueStatus whichever first', () => {
  const base = { lead_days: 14 };
  const today = '2027-06-10';
  assert.equal(dueStatus({ ...base, next_due_date: '2027-12-01', next_due_km: 50000 }, today, 40000), 'ok');
  assert.equal(dueStatus({ ...base, next_due_date: '2027-12-01', next_due_km: 50000 }, today, 49500), 'due_soon');
  assert.equal(dueStatus({ ...base, next_due_date: '2027-12-01', next_due_km: 50000 }, today, 50000), 'overdue');
  assert.equal(dueStatus({ ...base, next_due_date: '2027-06-09', next_due_km: null }, today, null), 'overdue');
  assert.equal(dueStatus({ ...base, next_due_date: '2027-06-10', next_due_km: null }, today, null), 'due_soon');
  assert.equal(dueStatus({ ...base, next_due_date: '2027-06-24', next_due_km: null }, today, null), 'due_soon');
  assert.equal(dueStatus({ ...base, next_due_date: '2027-06-25', next_due_km: null }, today, null), 'ok');
  assert.equal(dueStatus({ ...base, next_due_date: null, next_due_km: 50000 }, today, null), 'ok');
  assert.equal(dueStatus({ ...base, next_due_date: null, next_due_km: null }, today, 1), 'ok');
});

test('health titles never leak', () => {
  const kinds: (HealthKind | null)[] = ['appointment', 'checkup', 'vaccine', 'prescription', 'exam', 'other', null];
  for (const k of kinds) {
    const t = timedTitle({ area: 'health', title: 'Psychiatrist Dr X', health_kind: k, show_details: 0 }, ANA, EN);
    assert.ok(!t.includes('Psychiatrist') && !t.includes('Ana'), t);
    assert.equal(t, GENERIC_HEALTH_TITLES[k ?? 'none']);
  }
  assert.equal(GENERIC_HEALTH_TITLES.vaccine, 'Vaccine due');
  assert.equal(GENERIC_HEALTH_TITLES.checkup, 'Health appointment');
  assert.equal(GENERIC_HEALTH_TITLES.none, 'Health reminder');
  assert.equal(timedTitle({ area: 'health', title: 'Dentist', health_kind: 'checkup', show_details: 1 }, ANA, EN), 'Dentist — Ana');
  assert.equal(timedTitle({ area: 'health', title: 'Dentist', health_kind: 'checkup', show_details: 1 }, null, EN), 'Dentist');
  assert.equal(timedTitle({ area: 'car', title: 'Oil change', health_kind: null, show_details: 0 }, ANA, EN), 'Oil change');
});

const ok = { area: 'home' as const, schedule: 'after_done' as const, interval_months: 6, interval_km: null, fixed_rrule: null, next_due_date: null, person_id: null, asset_id: null, asset_kind: null, health_kind: null, lead_days: 14 };

test('validateItem rules', () => {
  assert.equal(validateItem(ok), null);
  assert.match(validateItem({ ...ok, interval_months: null })!, /interval/i);
  assert.match(validateItem({ ...ok, interval_months: 0 })!, /interval/i);
  assert.match(validateItem({ ...ok, interval_months: null, interval_km: 10000 })!, /vehicle/i);
  assert.equal(validateItem({ ...ok, area: 'car', interval_months: null, interval_km: 10000, asset_id: 'a', asset_kind: 'vehicle' }), null);
  assert.match(validateItem({ ...ok, schedule: 'fixed', interval_months: null })!, /repeat rule/i);
  assert.match(validateItem({ ...ok, schedule: 'fixed', interval_months: null, fixed_rrule: 'FREQ=YEARLY' })!, /date/i);
  assert.match(validateItem({ ...ok, schedule: 'fixed', interval_months: null, fixed_rrule: 'BAD', next_due_date: '2027-01-01' })!, /repeat rule/i);
  assert.equal(validateItem({ ...ok, schedule: 'fixed', interval_months: null, fixed_rrule: 'FREQ=YEARLY', next_due_date: '2027-01-01' }), null);
  assert.match(validateItem({ ...ok, schedule: 'once', interval_months: null })!, /date/i);
  assert.equal(validateItem({ ...ok, schedule: 'once', interval_months: null, next_due_date: '2027-01-01' }), null);
  assert.match(validateItem({ ...ok, area: 'home', health_kind: 'vaccine' })!, /health/i);
  assert.match(validateItem({ ...ok, area: 'home', person_id: 'p1' })!, /health/i);
  assert.equal(validateItem({ ...ok, area: 'health', person_id: 'p1', health_kind: 'checkup' }), null);
  assert.equal(validateItem({ ...ok, area: 'health', person_id: null }), null);
  assert.match(validateItem({ ...ok, lead_days: -1 })!, /lead/i);
  assert.match(validateItem({ ...ok, lead_days: 91 })!, /lead/i);
  assert.equal(validateItem({ ...ok, lead_days: 0 }), null);
  assert.equal(validateItem({ ...ok, lead_days: 90 }), null);
});

test('templates are well-formed', () => {
  const keys = TEMPLATES.map((t) => t.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const k of ['home.ac_filter', 'car.oil', 'car.ipva', 'health.dentist', 'health.prescription']) assert.ok(keys.includes(k), k);
  for (const t of TEMPLATES) {
    assert.ok(t.key.startsWith(t.area + '.') || (t.for === 'pet' && t.key.startsWith('pet.')), t.key);
    const err = validateItem({
      area: t.area, schedule: t.schedule, interval_months: t.interval_months, interval_km: t.interval_km,
      fixed_rrule: t.schedule === 'fixed' ? 'FREQ=YEARLY;BYMONTH=4;BYMONTHDAY=1' : null,
      next_due_date: t.schedule === 'after_done' ? null : '2027-04-01',
      person_id: null, asset_id: t.interval_km ? 'a' : null, asset_kind: t.interval_km ? 'vehicle' : null,
      health_kind: t.health_kind, lead_days: t.lead_days,
    });
    assert.equal(err, null, `${t.key}: ${err}`);
    if (t.schedule === 'fixed') assert.ok(t.fixed_month === null || (t.fixed_month >= 1 && t.fixed_month <= 12));
    if (t.area === 'health') assert.ok(t.health_kind, t.key);
  }
  assert.equal(TEMPLATES.find((t) => t.key === 'car.oil')!.interval_km, 10000);
  assert.equal(TEMPLATES.find((t) => t.key === 'health.flu_vaccine')!.fixed_month, 4);
});

test('pet generic title (en + pt)', () => {
  const item = { area: 'health' as const, title: 'Rabies vaccine', health_kind: 'vaccine' as const, show_details: 0 as const };
  assert.equal(timedTitle(item, THOR, EN), 'Pet care');
  assert.equal(timedTitle(item, THOR, PT), 'Cuidados do pet');
  assert.equal(timedTitle(item, ANA, PT), 'Vacina pendente');
  assert.equal(timedTitle({ ...item, show_details: 1 }, THOR, EN), 'Thor: Rabies vaccine');
  assert.equal(timedTitle({ ...item, show_details: 1 }, ANA, EN), 'Rabies vaccine — Ana');
});

test('pet templates only for pets, filtered by species', () => {
  const pet = TEMPLATES.filter((t) => t.for === 'pet');
  assert.deepEqual(pet.map((t) => t.key).sort(), ['pet.cat.checkup', 'pet.cat.deworm', 'pet.cat.rabies', 'pet.cat.v4', 'pet.dog.checkup', 'pet.dog.deworm', 'pet.dog.flea', 'pet.dog.rabies', 'pet.dog.v10', 'pet.other.checkup']);
  for (const t of pet) { assert.equal(t.area, 'health'); assert.ok(['vaccine', 'other', 'checkup'].includes(t.health_kind!)); }
  assert.equal(TEMPLATES.find((t) => t.key === 'pet.dog.flea')!.interval_months, 1);
  assert.equal(TEMPLATES.find((t) => t.key === 'pet.dog.deworm')!.interval_months, 3);
  assert.ok(TEMPLATES.filter((t) => t.for === 'person').every((t) => !t.key.startsWith('pet.')));
  assert.ok(templatesFor({ kind: 'pet', species: 'dog' }).every((t) => t.key.startsWith('pet.dog.')));
  assert.ok(templatesFor({ kind: 'pet', species: 'cat' }).every((t) => t.key.startsWith('pet.cat.')));
  assert.deepEqual(templatesFor({ kind: 'pet', species: 'ferret' }).map((t) => t.key), ['pet.other.checkup']);
  assert.ok(templatesFor(null).every((t) => t.for === 'person'));
});
