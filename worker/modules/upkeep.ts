// Upkeep: recurring and expiring things for home, car and health, plus the renewals view.
// Schedule maths lives in upkeep-schedule.ts; starter templates in upkeep-templates.ts.

import { json, readJson, str, int, oneOf, badRequest, notFound, type Body } from '../core/http.ts';
import { all, first, run, changes, newId, nowIso } from '../core/db.ts';
import { isValidDate, todayIn, addDays, addMonthsClamp, diffDays, parseDate } from '../core/dates.ts';
import { expand, yearlyOn } from '../core/recurrence.ts';
import { makeItem, collectItems, nineAm, type TimedItemProvider } from '../core/timed-items.ts';
import { tr } from '../core/i18n.ts';
import type { NudgeProvider } from '../core/nudges.ts';
import type { Router } from '../core/router.ts';
import type { Env } from '../env.ts';
import type {
  DueItem, HealthKind, ISODate, Nudge, RenewalRow, Settings, TimedKind, UpkeepArea, UpkeepAsset, UpkeepItem,
  UpkeepItemView, UpkeepLogEntry, UpkeepSchedule,
} from '../../shared/types.ts';
import { advanceAfterDone, advanceFixed, dueStatus, timedTitle, validateItem, KM_SOON } from './upkeep-schedule.ts';
import { TEMPLATES, templatesFor, speciesGroup } from './upkeep-templates.ts';

const AREAS = ['home', 'car', 'health', 'other'] as const satisfies readonly UpkeepArea[];
const SCHEDULES = ['after_done', 'fixed', 'once'] as const satisfies readonly UpkeepSchedule[];
const HEALTH_KINDS = ['appointment', 'checkup', 'vaccine', 'prescription', 'exam', 'other'] as const satisfies readonly HealthKind[];
const RENEWAL_KINDS: TimedKind[] = ['renewal_due', 'doc_expiry', 'doc_renewal_start'];
const RENEWAL_WINDOW_DAYS = 400;

// ---- loading -------------------------------------------------------------------
type ItemRow = UpkeepItem & { asset_name: string | null; asset_odometer: number | null; asset_kind: 'home' | 'vehicle' | null; person_name: string | null; person_kind: 'person' | 'pet' | null; person_species: string | null; last_done_on: string | null };

const ITEM_SELECT = `
  SELECT i.*, a.name AS asset_name, a.odometer_km AS asset_odometer, a.kind AS asset_kind, p.name AS person_name, p.kind AS person_kind, p.species AS person_species,
         (SELECT MAX(l.done_on) FROM upkeep_log l WHERE l.item_id = i.id) AS last_done_on
    FROM upkeep_items i
    LEFT JOIN upkeep_assets a ON a.id = i.asset_id
    LEFT JOIN people p ON p.id = i.person_id`;
const ACTIVE = 'i.archived_at IS NULL AND (a.id IS NULL OR a.archived_at IS NULL)';

function toView(r: ItemRow, today: ISODate): UpkeepItemView {
  const { asset_odometer, asset_kind: _k, person_kind: _pk, person_species: _ps, ...rest } = r;
  return { ...rest, status: r.archived_at ? 'ok' : dueStatus(r, today, asset_odometer) };
}

async function loadRow(env: Env, id: string): Promise<ItemRow> {
  const r = await first<ItemRow>(env, `${ITEM_SELECT} WHERE i.id = ?`, id);
  if (!r) throw notFound('Item not found');
  return r;
}

async function loadView(env: Env, settings: Settings, id: string): Promise<UpkeepItemView> {
  return toView(await loadRow(env, id), todayIn(settings.timezone));
}

async function loadAsset(env: Env, id: string): Promise<UpkeepAsset> {
  const a = await first<UpkeepAsset>(env, 'SELECT * FROM upkeep_assets WHERE id = ?', id);
  if (!a) throw notFound('Vehicle or home not found');
  return a;
}

/**
 * Checks an odometer reading taken on `on` against the asset. Returns true when it is the newest reading
 * (so the asset should be updated). A back-dated reading must sit between the highest logged reading up to
 * that day and the current reading, at a plausible pace, and never changes the asset.
 */
async function checkReading(env: Env, asset: UpkeepAsset, km: number, on: ISODate): Promise<boolean> {
  const last = asset.odometer_km;
  if (last === null) return true;
  const err = badRequest(`Odometer can't go down (last reading ${last} km)`);
  if (!asset.odometer_on || on >= asset.odometer_on) {
    if (km < last) throw err;
    return true;
  }
  if (km > last) throw badRequest(`A reading from before ${asset.odometer_on} can't be higher than ${last} km`);
  const row = await first<{ m: number | null }>(env,
    'SELECT MAX(l.odometer_km) AS m FROM upkeep_log l JOIN upkeep_items i ON i.id = l.item_id WHERE i.asset_id = ? AND l.done_on <= ?', asset.id, on);
  if (row?.m != null && km < row.m) throw err;
  const hi = await first<{ m: number | null }>(env,
    'SELECT MIN(l.odometer_km) AS m FROM upkeep_log l JOIN upkeep_items i ON i.id = l.item_id WHERE i.asset_id = ? AND l.done_on > ? AND l.odometer_km IS NOT NULL', asset.id, on);
  if (hi?.m != null && km > hi.m) throw badRequest(`A reading from before ${on} can't be higher than ${hi.m} km`);
  if (last - km > 2000 * diffDays(on, asset.odometer_on)) throw err;
  return false;
}

// ---- body parsing --------------------------------------------------------------
function optDate(b: Body, key: string): ISODate | null {
  const v = str(b, key, { required: false, max: 10 });
  if (v !== null && !isValidDate(v)) throw badRequest(`${key} must be YYYY-MM-DD`);
  return v;
}

function flag(b: Body, key: string, def: 0 | 1): 0 | 1 {
  const v = b[key];
  if (v === undefined || v === null) return def;
  if (v === true || v === 1) return 1;
  if (v === false || v === 0) return 0;
  throw badRequest(`${key} must be true or false`);
}

interface ItemFields {
  area: UpkeepArea; asset_id: string | null; person_id: string | null; title: string; template_key: string | null;
  health_kind: HealthKind | null; is_renewal: 0 | 1; schedule: UpkeepSchedule; interval_months: number | null;
  interval_km: number | null; fixed_rrule: string | null; next_due_date: ISODate | null; next_due_km: number | null;
  lead_days: number; show_details: 0 | 1; notes: string | null;
}

/** Fields from a create/update body; `base` supplies the values an update leaves alone. */
function parseItem(b: Body, base?: UpkeepItem): ItemFields {
  const has = (k: string): boolean => k in b;
  const f: ItemFields = base ? {
    area: base.area, asset_id: base.asset_id, person_id: base.person_id, title: base.title, template_key: base.template_key,
    health_kind: base.health_kind, is_renewal: base.is_renewal, schedule: base.schedule, interval_months: base.interval_months,
    interval_km: base.interval_km, fixed_rrule: base.fixed_rrule, next_due_date: base.next_due_date, next_due_km: base.next_due_km,
    lead_days: base.lead_days, show_details: base.show_details, notes: base.notes,
  } : {
    area: 'home', asset_id: null, person_id: null, title: '', template_key: null, health_kind: null, is_renewal: 0,
    schedule: 'after_done', interval_months: null, interval_km: null, fixed_rrule: null, next_due_date: null, next_due_km: null,
    lead_days: 14, show_details: 0, notes: null,
  };
  if (!base || has('area')) f.area = oneOf(b, 'area', AREAS);
  if (!base || has('title')) f.title = str(b, 'title', { max: 140 });
  if (has('asset_id')) f.asset_id = str(b, 'asset_id', { required: false, max: 80 });
  if (has('person_id')) f.person_id = str(b, 'person_id', { required: false, max: 80 });
  if (has('template_key') && !base) f.template_key = str(b, 'template_key', { required: false, max: 60 });
  if (has('health_kind')) f.health_kind = oneOf(b, 'health_kind', HEALTH_KINDS, { required: false });
  if (has('is_renewal')) f.is_renewal = flag(b, 'is_renewal', 0);
  if (!base || has('schedule')) f.schedule = oneOf(b, 'schedule', SCHEDULES);
  if (has('interval_months')) f.interval_months = int(b, 'interval_months', { required: false, min: 1, max: 600 });
  if (has('interval_km')) f.interval_km = int(b, 'interval_km', { required: false, min: 1, max: 1_000_000 });
  if (has('fixed_rrule')) f.fixed_rrule = str(b, 'fixed_rrule', { required: false, max: 200 });
  if (has('next_due_date')) f.next_due_date = optDate(b, 'next_due_date');
  if (has('next_due_km')) f.next_due_km = int(b, 'next_due_km', { required: false, min: 0, max: 10_000_000 });
  if (has('lead_days')) f.lead_days = int(b, 'lead_days', { required: false, min: 0, max: 90 }) ?? 14;
  if (has('show_details')) f.show_details = flag(b, 'show_details', 0);
  if (has('notes')) f.notes = str(b, 'notes', { required: false, max: 1000 });
  return f;
}

/** Checks links and rules; returns the linked asset's kind. */
async function checkItem(env: Env, f: ItemFields, keepAssetId: string | null = null): Promise<void> {
  let assetKind: 'home' | 'vehicle' | null = null;
  if (f.asset_id) {
    const a = await first<UpkeepAsset>(env, `SELECT * FROM upkeep_assets WHERE id = ?${f.asset_id === keepAssetId ? '' : ' AND archived_at IS NULL'}`, f.asset_id);
    if (!a) throw badRequest('Vehicle or home not found');
    assetKind = a.kind;
  }
  if (f.area === 'car' && assetKind !== 'vehicle') throw badRequest('Car items need a vehicle');
  if (f.area === 'home' && assetKind === 'vehicle') throw badRequest('Home items cannot be linked to a vehicle');
  if (f.person_id && !(await first(env, 'SELECT id FROM people WHERE id = ?', f.person_id))) throw badRequest('Person not found');
  const err = validateItem({ ...f, asset_kind: assetKind });
  if (err) throw badRequest(err);
}

const COLS = `area, asset_id, person_id, title, template_key, health_kind, is_renewal, schedule, interval_months, interval_km,
  fixed_rrule, next_due_date, next_due_km, lead_days, show_details, notes`;

function colValues(f: ItemFields): unknown[] {
  return [f.area, f.asset_id, f.person_id, f.title, f.template_key, f.health_kind, f.is_renewal, f.schedule, f.interval_months,
    f.interval_km, f.fixed_rrule, f.next_due_date, f.next_due_km, f.lead_days, f.show_details, f.notes];
}

/** Insert a new item; `lastDoneOn` is logged and advances the schedule. Returns the new id. */
async function insertItem(env: Env, settings: Settings, f: ItemFields, lastDoneOn: ISODate | null, odometerKm: number | null): Promise<string> {
  const today = todayIn(settings.timezone);
  const asset = f.asset_id ? await first<UpkeepAsset>(env, 'SELECT * FROM upkeep_assets WHERE id = ?', f.asset_id) : null;
  const odo = odometerKm ?? asset?.odometer_km ?? null;
  if (lastDoneOn && lastDoneOn > today) throw badRequest("Done date can't be in the future");
  let newest = false;
  if (odometerKm !== null) {
    if (!asset || asset.kind !== 'vehicle') throw badRequest('Only a vehicle has an odometer');
    newest = await checkReading(env, asset, odometerKm, lastDoneOn ?? today);
  }

  if (f.schedule === 'after_done') {
    if (lastDoneOn) {
      const next = advanceAfterDone(f, lastDoneOn, odo);
      f.next_due_date = next.next_due_date;
      f.next_due_km = next.next_due_km;
      // No reading for a back-dated entry: the current odometer would put the next service a whole interval late.
      // Be conservative instead: "due soon" at the current reading, which prompts a Done with the real km.
      if (f.interval_km && odometerKm === null && asset?.kind === 'vehicle' && asset.odometer_km !== null
        && asset.odometer_on && lastDoneOn < asset.odometer_on) f.next_due_km = asset.odometer_km + KM_SOON;
    } else {
      if (f.next_due_date === null && f.interval_months) f.next_due_date = addMonthsClamp(today, f.interval_months);
      if (f.next_due_km === null && f.interval_km && odo !== null) f.next_due_km = odo + f.interval_km;
    }
  } else if (f.schedule === 'fixed' && lastDoneOn && f.next_due_date && f.fixed_rrule) {
    for (let i = 0; i < 30 && f.next_due_date <= lastDoneOn; i++) f.next_due_date = advanceFixed(f.fixed_rrule, f.next_due_date);
  }
  await checkItem(env, f);

  const id = newId(), now = nowIso();
  await run(env, `INSERT INTO upkeep_items (id, ${COLS}, created_at, updated_at) VALUES (?, ${'?, '.repeat(16)}?, ?)`,
    id, ...colValues(f), now, now);
  if (lastDoneOn) {
    await run(env, 'INSERT INTO upkeep_log (id, item_id, done_on, odometer_km, cost_minor, currency, notes, created_at) VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?)',
      newId(), id, lastDoneOn, odometerKm, now);
  }
  if (asset && odometerKm !== null && newest && (asset.odometer_km === null || odometerKm > asset.odometer_km)) {
    await run(env, 'UPDATE upkeep_assets SET odometer_km = ?, odometer_on = ?, updated_at = ? WHERE id = ?', odometerKm, lastDoneOn ?? today, now, asset.id);
  }
  return id;
}

// ---- routes --------------------------------------------------------------------
function parseAsset(b: Body, base?: UpkeepAsset): Pick<UpkeepAsset, 'kind' | 'name' | 'plate' | 'model' | 'year'> {
  const a = base
    ? { kind: base.kind, name: base.name, plate: base.plate, model: base.model, year: base.year }
    : { kind: 'home' as UpkeepAsset['kind'], name: '', plate: null as string | null, model: null as string | null, year: null as number | null };
  if (!base) a.kind = oneOf(b, 'kind', ['home', 'vehicle'] as const);
  if (!base || 'name' in b) a.name = str(b, 'name', { max: 80 });
  if ('plate' in b) a.plate = str(b, 'plate', { required: false, max: 12 });
  if ('model' in b) a.model = str(b, 'model', { required: false, max: 80 });
  if ('year' in b) a.year = int(b, 'year', { required: false, min: 1900, max: 2100 });
  return a;
}

export function register(router: Router, providers: TimedItemProvider[]): void {
  // ---- assets
  router.get('/api/upkeep/assets', async ({ env }) =>
    json({ assets: await all<UpkeepAsset>(env, 'SELECT * FROM upkeep_assets WHERE archived_at IS NULL ORDER BY kind DESC, name COLLATE NOCASE') }));

  router.post('/api/upkeep/assets', async ({ request, env, settings }) => {
    const b = await readJson(request);
    const a = parseAsset(b);
    const km = int(b, 'odometer_km', { required: false, min: 0, max: 10_000_000 });
    if (km !== null && a.kind !== 'vehicle') throw badRequest('Only a vehicle has an odometer');
    const id = newId(), now = nowIso();
    await run(env,
      `INSERT INTO upkeep_assets (id, kind, name, plate, model, year, odometer_km, odometer_on, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, a.kind, a.name, a.plate, a.model, a.year, km, km === null ? null : todayIn(settings.timezone), now, now);
    return json({ asset: await loadAsset(env, id) }, 201);
  });

  router.put('/api/upkeep/assets/:id', async ({ request, env, params }) => {
    const base = await loadAsset(env, params.id!);
    const a = parseAsset(await readJson(request), base);
    await run(env, 'UPDATE upkeep_assets SET name = ?, plate = ?, model = ?, year = ?, updated_at = ? WHERE id = ?',
      a.name, a.plate, a.model, a.year, nowIso(), base.id);
    return json({ asset: await loadAsset(env, base.id) });
  });

  router.delete('/api/upkeep/assets/:id', async ({ env, params }) => {
    const now = nowIso();
    await run(env, 'UPDATE upkeep_items SET archived_at = ?, updated_at = ? WHERE asset_id = ? AND archived_at IS NULL AND EXISTS (SELECT 1 FROM upkeep_assets WHERE id = ? AND archived_at IS NULL)', now, now, params.id, params.id);
    if (!changes(await run(env, 'UPDATE upkeep_assets SET archived_at = ?, updated_at = ? WHERE id = ? AND archived_at IS NULL', now, now, params.id))) {
      throw notFound('Vehicle or home not found');
    }
    return json({ ok: true });
  });

  router.put('/api/upkeep/assets/:id/odometer', async ({ request, env, params, settings }) => {
    const asset = await loadAsset(env, params.id!);
    const b = await readJson(request);
    const km = int(b, 'km', { min: 0, max: 10_000_000 });
    const today = todayIn(settings.timezone);
    const on = optDate(b, 'on') ?? today;
    if (on > today) throw badRequest("Reading date can't be in the future");
    if (asset.kind !== 'vehicle') throw badRequest('Only a vehicle has an odometer');
    if (asset.odometer_on && on < asset.odometer_on) throw badRequest(`Reading date can't be earlier than the last reading (${asset.odometer_on})`);
    await checkReading(env, asset, km, on);
    await run(env, 'UPDATE upkeep_assets SET odometer_km = ?, odometer_on = ?, updated_at = ? WHERE id = ?', km, on, nowIso(), asset.id);
    return json({ asset: await loadAsset(env, asset.id) });
  });

  // ---- items
  router.get('/api/upkeep/items', async ({ env, url, settings }) => {
    const area = url.searchParams.get('area');
    if (area && !(AREAS as readonly string[]).includes(area)) throw badRequest(`area must be one of: ${AREAS.join(', ')}`);
    const rows = await all<ItemRow>(env,
      `${ITEM_SELECT} WHERE ${ACTIVE}${area ? ' AND i.area = ?' : ''}
        ORDER BY i.next_due_date IS NULL, i.next_due_date, i.title COLLATE NOCASE`, ...(area ? [area] : []));
    const today = todayIn(settings.timezone);
    return json({ items: rows.map((r) => toView(r, today)) });
  });

  router.post('/api/upkeep/items', async ({ request, env, settings }) => {
    const b = await readJson(request);
    const f = parseItem(b);
    if (!('show_details' in b) && f.person_id) {
      const owner = await first<{ kind: string }>(env, 'SELECT kind FROM people WHERE id = ?', f.person_id);
      if (owner?.kind === 'pet') f.show_details = 1;
    }
    const lastDone = optDate(b, 'last_done_on');
    const km = int(b, 'odometer_km', { required: false, min: 0, max: 10_000_000 });
    const id = await insertItem(env, settings, f, lastDone, km);
    return json({ item: await loadView(env, settings, id) }, 201);
  });

  router.get('/api/upkeep/items/:id', async ({ env, params, settings }) =>
    json({ item: await loadView(env, settings, params.id!) }));

  router.put('/api/upkeep/items/:id', async ({ request, env, params, settings }) => {
    const base = await loadRow(env, params.id!);
    const b = await readJson(request);
    const f = parseItem(b, base);
    if (f.schedule === 'fixed' && f.next_due_date && f.next_due_date !== base.next_due_date && !('fixed_rrule' in b)) {
      const d = parseDate(f.next_due_date);
      f.fixed_rrule = yearlyOn(d.m, d.d);
    }
    await checkItem(env, f, base.asset_id);
    let archived = base.archived_at;
    if ('archived' in b) archived = flag(b, 'archived', 0) ? (base.archived_at ?? nowIso()) : null;
    await run(env,
      `UPDATE upkeep_items SET area = ?, asset_id = ?, person_id = ?, title = ?, template_key = ?, health_kind = ?, is_renewal = ?, schedule = ?,
         interval_months = ?, interval_km = ?, fixed_rrule = ?, next_due_date = ?, next_due_km = ?, lead_days = ?, show_details = ?, notes = ?,
         archived_at = ?, updated_at = ? WHERE id = ?`,
      ...colValues(f), archived, nowIso(), base.id);
    return json({ item: await loadView(env, settings, base.id) });
  });

  router.delete('/api/upkeep/items/:id', async ({ env, params }) => {
    if (!changes(await run(env, 'DELETE FROM upkeep_items WHERE id = ?', params.id))) throw notFound('Item not found');
    return json({ ok: true });
  });

  router.get('/api/upkeep/items/:id/log', async ({ env, params }) => {
    await loadRow(env, params.id!);
    return json({ log: await all<UpkeepLogEntry>(env, 'SELECT * FROM upkeep_log WHERE item_id = ? ORDER BY done_on DESC, created_at DESC', params.id) });
  });

  router.post('/api/upkeep/items/:id/done', async ({ request, env, params, settings }) => {
    const item = await loadRow(env, params.id!);
    const b = await readJson(request);
    const today = todayIn(settings.timezone);
    const doneOn = str(b, 'done_on', { max: 10 });
    if (!isValidDate(doneOn)) throw badRequest('done_on must be YYYY-MM-DD');
    if (doneOn > today) throw badRequest("Done date can't be in the future");
    if (item.archived_at) throw badRequest('This item is archived');
    const km = int(b, 'odometer_km', { required: false, min: 0, max: 10_000_000 });
    const cost = int(b, 'cost_minor', { required: false, min: 0 });
    const notes = str(b, 'notes', { required: false, max: 1000 });
    const repeatOn = optDate(b, 'repeat_on');
    if (repeatOn && item.schedule !== 'once') throw badRequest('Only one-off items can repeat on a new date');
    if (repeatOn && (repeatOn <= doneOn || repeatOn < today)) throw badRequest('Repeat date must be after the done date and not in the past');

    const asset = item.asset_id ? await first<UpkeepAsset>(env, 'SELECT * FROM upkeep_assets WHERE id = ?', item.asset_id) : null;
    let newest = false;
    if (km !== null) {
      if (!asset || asset.kind !== 'vehicle') throw badRequest('Only a vehicle has an odometer');
      newest = await checkReading(env, asset, km, doneOn);
    }

    const latest = item.last_done_on;
    const earlier = !!latest && doneOn < latest;
    let nextDate = item.next_due_date, nextKm = item.next_due_km, archivedAt: string | null = null;
    if (!earlier || item.schedule === 'once') {
      if (item.schedule === 'after_done') {
        if (item.interval_km && km === null && asset?.kind === 'vehicle' && asset.odometer_on && doneOn < asset.odometer_on) {
          throw badRequest(`Enter the km reading from ${doneOn} for this item`);
        }
        const adv = advanceAfterDone(item, doneOn, km ?? asset?.odometer_km ?? null);
        // a missing limit on either side keeps what is there instead of erasing it
        nextDate = item.interval_months ? adv.next_due_date : nextDate;
        nextKm = item.interval_km && adv.next_due_km !== null ? adv.next_due_km : nextKm;
      } else if (item.schedule === 'fixed') {
        if (!item.fixed_rrule || !item.next_due_date) throw badRequest('This item has no repeat rule');
        let d: ISODate = item.next_due_date;
        for (let i = 0; i < 30; i++) {
          d = advanceFixed(item.fixed_rrule, d);
          if (d > doneOn) break;
        }
        nextDate = d;
      } else if (repeatOn) {
        nextDate = repeatOn;
      } else {
        archivedAt = nowIso();
      }
    }

    const logId = newId(), now = nowIso();
    await run(env,
      'INSERT INTO upkeep_log (id, item_id, done_on, odometer_km, cost_minor, currency, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      logId, item.id, doneOn, km, cost, cost === null ? null : settings.currency, notes, now);
    await run(env, 'UPDATE upkeep_items SET next_due_date = ?, next_due_km = ?, archived_at = ?, updated_at = ? WHERE id = ?',
      nextDate, nextKm, archivedAt, now, item.id);
    if (asset && km !== null && newest && (asset.odometer_km === null || km > asset.odometer_km)) {
      await run(env, 'UPDATE upkeep_assets SET odometer_km = ?, odometer_on = ?, updated_at = ? WHERE id = ?', km, doneOn, now, asset.id);
    }
    return json({
      item: await loadView(env, settings, item.id),
      log: await first<UpkeepLogEntry>(env, 'SELECT * FROM upkeep_log WHERE id = ?', logId),
    });
  });

  // ---- templates
  router.get('/api/upkeep/templates', async ({ env, url }) => {
    const pid = url.searchParams.get('person_id');
    if (pid === null) return json({ templates: TEMPLATES });
    // person_id= (empty) is "me"; a person id picks person or pet templates (pets by species)
    if (pid === '') return json({ templates: templatesFor(null) });
    const owner = await first<{ kind: 'person' | 'pet'; species: string | null }>(env, 'SELECT kind, species FROM people WHERE id = ?', pid);
    if (!owner) throw notFound('Person not found');
    return json({ templates: templatesFor(owner) });
  });

  router.post('/api/upkeep/templates/apply', async ({ request, env, settings }) => {
    const b = await readJson(request);
    const assetId = str(b, 'asset_id', { required: false, max: 80 });
    const personId = str(b, 'person_id', { required: false, max: 80 });
    const owner = personId ? await first<{ kind: 'person' | 'pet'; species: string | null }>(env, 'SELECT kind, species FROM people WHERE id = ?', personId) : null;
    if (personId && !owner) throw badRequest('Person not found');
    const ownerKind = owner?.kind ?? 'person';
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 40) throw badRequest('items must be a list of 1-40 templates');
    const today = todayIn(settings.timezone);
    type Pending = { fields: ItemFields; lastDone: ISODate | null };
    const pending: Pending[] = [];
    let skipped = 0;
    const seen = new Set<string>();
    for (const raw of b.items as unknown[]) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('Each item needs a key');
      const entry = raw as Body;
      const tpl = TEMPLATES.find((t) => t.key === str(entry, 'key', { max: 60 }));
      if (!tpl) throw badRequest(`Unknown template ${String(entry.key)}`);
      const isHealth = tpl.area === 'health';
      const title = tr(settings, `upkeep.tpl.${tpl.key}`);
      if (isHealth && tpl.for === 'pet' && ownerKind === 'pet' && !tpl.key.startsWith(`pet.${speciesGroup(owner?.species)}.`)) throw badRequest(`"${title}" is for another kind of pet`);
      if (isHealth && tpl.for !== ownerKind) throw badRequest(tpl.for === 'pet' ? `"${title}" is for a pet` : `"${title}" is not for a pet`);
      if (!isHealth && !assetId) throw badRequest(`Choose a ${tpl.area === 'car' ? 'vehicle' : 'home'} for "${title}"`);
      const asset = isHealth ? null : assetId;
      const person = isHealth ? personId : null;
      const dup = await first(env,
        'SELECT id FROM upkeep_items WHERE template_key = ? AND archived_at IS NULL AND asset_id IS ? AND person_id IS ?', tpl.key, asset, person);
      if (dup || seen.has(tpl.key)) { skipped++; continue; }
      seen.add(tpl.key);
      const lastDone = optDate(entry, 'last_done_on');
      let due = optDate(entry, 'due_date');
      let rrule: string | null = null;
      if (tpl.schedule === 'fixed') {
        if (!due && tpl.fixed_month) {
          const y = parseDate(today).y;
          due = `${y}-${String(tpl.fixed_month).padStart(2, '0')}-01`;
          if (due < today) due = `${y + 1}-${String(tpl.fixed_month).padStart(2, '0')}-01`;
        }
        if (!due) throw badRequest(`"${title}" needs a due date`);
        const p = parseDate(due);
        rrule = yearlyOn(p.m, p.d);
      } else if (tpl.is_renewal && !due) {
        throw badRequest(`"${title}" needs its real expiry date`);
      } else if (tpl.schedule === 'once' && !due) {
        throw badRequest(`"${title}" needs a due date`);
      }
      pending.push({
        lastDone: tpl.schedule === 'after_done' ? lastDone : null,
        fields: {
          area: tpl.area, asset_id: asset, person_id: person, title, template_key: tpl.key, health_kind: tpl.health_kind,
          is_renewal: tpl.is_renewal, schedule: tpl.schedule, interval_months: tpl.interval_months, interval_km: tpl.interval_km,
          fixed_rrule: rrule, next_due_date: tpl.schedule === 'after_done' ? (lastDone ? null : due) : due, next_due_km: null,
          lead_days: tpl.lead_days, show_details: ownerKind === 'pet' && isHealth ? 1 : 0, notes: null,
        },
      });
    }
    // validate everything first so a bad row creates nothing
    for (const p of pending) {
      if (p.lastDone && p.lastDone > today) throw badRequest("Last done date can't be in the future");
      await checkItem(env, { ...p.fields, next_due_date: p.fields.next_due_date ?? (p.fields.schedule === 'after_done' ? null : today) });
    }
    for (const p of pending) await insertItem(env, settings, p.fields, p.lastDone, null);
    return json({ created: pending.length, skipped });
  });

  // ---- due + renewals
  router.get('/api/upkeep/due', async ({ env, url, settings }) => {
    const n = Number(url.searchParams.get('days') ?? 30);
    const days = Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), 0), 400) : 30;
    const today = todayIn(settings.timezone);
    const horizon = addDays(today, days);
    const rows = await all<ItemRow>(env, `${ITEM_SELECT} WHERE ${ACTIVE}`);
    const out: DueItem[] = [];
    for (const r of rows) {
      const v = toView(r, today);
      if (v.status === 'ok' && !(v.next_due_date && v.next_due_date <= horizon)) continue;
      out.push({
        item_id: v.id, area: v.area, title: v.title, due_date: v.next_due_date, due_km: v.next_due_km,
        status: v.status, asset_name: v.asset_name, person_name: v.person_name,
      });
    }
    const rank = { overdue: 0, due_soon: 1, ok: 2 } as const;
    out.sort((a, b) => rank[a.status] - rank[b.status]
      || (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') || a.title.localeCompare(b.title));
    return json({ items: out });
  });

  router.get('/api/upkeep/renewals', async ({ env, settings }) => {
    const today = todayIn(settings.timezone);
    const limit = addDays(today, RENEWAL_WINDOW_DAYS);
    const rows: RenewalRow[] = [];
    for (const item of await collectItems(providers, env, settings)) {
      if (!RENEWAL_KINDS.includes(item.kind)) continue;
      let date: ISODate | undefined = item.date;
      if (item.recurrence) {
        try { date = expand(item.recurrence, item.date, today, limit)[0]; } catch { date = undefined; }
      }
      if (!date || date > limit) continue;
      rows.push({ date, title: item.title, module: item.module, kind: item.kind, sourceRef: item.sourceRef, overdue: date < today });
    }
    rows.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
    return json({ renewals: rows });
  });
}

// ---- providers -----------------------------------------------------------------
export const provider: TimedItemProvider = {
  module: 'upkeep',
  async listTimedItems(env, settings) {
    const rows = await all<ItemRow>(env, `${ITEM_SELECT} WHERE ${ACTIVE} AND i.next_due_date IS NOT NULL`);
    return rows.map((r) => makeItem({
      module: 'upkeep', entityId: r.id, kind: r.is_renewal ? 'renewal_due' : 'upkeep_due',
      title: timedTitle(r, r.person_name && r.person_kind ? { name: r.person_name, kind: r.person_kind } : null, settings),
      notes: r.area === 'health' && !r.show_details ? null : r.notes,
      date: r.next_due_date!, tz: settings.timezone,
      alertsMinutesBefore: [...new Set([nineAm(r.lead_days), nineAm(0)])],
      updatedAt: r.updated_at,
    }));
  },
};

export const nudgeProvider: NudgeProvider = {
  module: 'upkeep',
  async listNudges(env, settings) {
    const today = todayIn(settings.timezone);
    const out: Nudge[] = [];
    const nf = new Intl.NumberFormat(settings.locale);
    const rows = await all<ItemRow>(env, `${ITEM_SELECT} WHERE ${ACTIVE} AND i.asset_id IS NOT NULL AND a.kind = 'vehicle'`);
    for (const r of rows) {
      if (r.next_due_km === null) continue;
      const status = dueStatus({ next_due_date: null, next_due_km: r.next_due_km, lead_days: r.lead_days }, today, r.asset_odometer);
      if (status === 'ok') continue;
      const left = r.asset_odometer === null ? null : r.next_due_km - r.asset_odometer;
      out.push({
        id: `upkeep:km:${r.id}:${r.next_due_km}`, module: 'upkeep', kind: 'upkeep_km_due',
        severity: status === 'overdue' ? 'bad' : 'warn',
        title: tr(settings, status === 'overdue' ? 'upkeep.nudge.km_overdue' : 'upkeep.nudge.km_soon', { title: r.title }),
        body: tr(settings, 'upkeep.nudge.km_body', { asset: r.asset_name ?? '', km: nf.format(r.next_due_km) })
          + (left === null ? '' : ' ' + (left <= 0 ? tr(settings, 'upkeep.nudge.km_over', { km: nf.format(-left) }) : tr(settings, 'upkeep.nudge.km_left', { km: nf.format(left) }))),
        push: true, actions: [],
      });
    }
    const assets = await all<UpkeepAsset & { km_items: number }>(env,
      `SELECT a.*, (SELECT COUNT(*) FROM upkeep_items i WHERE i.asset_id = a.id AND i.archived_at IS NULL AND i.interval_km IS NOT NULL) AS km_items
         FROM upkeep_assets a WHERE a.kind = 'vehicle' AND a.archived_at IS NULL`);
    for (const a of assets) {
      if (!a.km_items) continue;
      if (a.odometer_on && diffDays(a.odometer_on, today) <= 60) continue;
      out.push({
        id: `upkeep:odometer:${a.id}:${today.slice(0, 7)}`, module: 'upkeep', kind: 'upkeep_odometer', severity: 'info',
        title: tr(settings, 'upkeep.nudge.odometer_title', { name: a.name }),
        body: tr(settings, 'upkeep.nudge.odometer_body'),
        push: false, actions: [],
      });
    }
    return out;
  },
};
