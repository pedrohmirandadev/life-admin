// Starter templates (Brazil). Applied by the user from a checklist; nothing is created automatically.

import type { HealthKind, UpkeepArea, UpkeepSchedule, UpkeepTemplate as BaseTemplate } from '../../shared/types.ts';

/** Who a template is for. (`for` is not in shared/types yet; see the final report.) */
export type UpkeepTemplate = BaseTemplate & { for: 'person' | 'pet' };

interface T {
  key: string;
  area: UpkeepArea;
  title: string;
  months?: number;
  km?: number;
  schedule?: UpkeepSchedule;
  health?: HealthKind;
  renewal?: boolean;
  fixedMonth?: number;
  lead?: number;
  pet?: boolean;
}

const t = (x: T): UpkeepTemplate => ({
  key: x.key,
  area: x.area,
  title: x.title,
  health_kind: x.health ?? null,
  is_renewal: x.renewal ? 1 : 0,
  schedule: x.schedule ?? 'after_done',
  interval_months: x.months ?? null,
  interval_km: x.km ?? null,
  fixed_month: x.fixedMonth ?? null,
  lead_days: x.lead ?? 14,
  for: x.pet ? 'pet' : 'person',
});

export const TEMPLATES: UpkeepTemplate[] = [
  // Home
  t({ key: 'home.ac_filter', area: 'home', title: 'Clean the AC filter', months: 3, lead: 7 }),
  t({ key: 'home.ac_service', area: 'home', title: 'AC maintenance', months: 12, lead: 21 }),
  t({ key: 'home.water_filter', area: 'home', title: 'Change the water filter cartridge', months: 6, lead: 14 }),
  t({ key: 'home.water_tank', area: 'home', title: 'Clean the water tank', months: 6, lead: 14 }),
  t({ key: 'home.smoke_battery', area: 'home', title: 'Smoke detector battery', months: 12, lead: 14 }),
  t({ key: 'home.pest_control', area: 'home', title: 'Pest control', months: 6, lead: 14 }),
  t({ key: 'home.gas_check', area: 'home', title: 'Gas installation check', months: 12, lead: 30 }),
  t({ key: 'home.insurance', area: 'home', title: 'Home insurance renewal', months: 12, renewal: true, lead: 30 }),
  // Car
  t({ key: 'car.oil', area: 'car', title: 'Oil and filter change', km: 10000, months: 12, lead: 14 }),
  t({ key: 'car.tyre_rotation', area: 'car', title: 'Tyre rotation', km: 10000, lead: 14 }),
  t({ key: 'car.alignment', area: 'car', title: 'Alignment and balancing', km: 10000, lead: 14 }),
  t({ key: 'car.brake_fluid', area: 'car', title: 'Brake fluid', months: 24, lead: 21 }),
  t({ key: 'car.ac_filter', area: 'car', title: 'Car air-con filter', months: 12, lead: 14 }),
  t({ key: 'car.ipva', area: 'car', title: 'IPVA', schedule: 'fixed', renewal: true, lead: 30 }),
  t({ key: 'car.licensing', area: 'car', title: 'Licenciamento', schedule: 'fixed', renewal: true, lead: 30 }),
  t({ key: 'car.insurance', area: 'car', title: 'Car insurance renewal', months: 12, renewal: true, lead: 30 }),
  // Health (per person)
  t({ key: 'health.dentist', area: 'health', title: 'Dentist', months: 6, health: 'checkup', lead: 14 }),
  t({ key: 'health.checkup', area: 'health', title: 'General check-up', months: 12, health: 'checkup', lead: 21 }),
  t({ key: 'health.eye_exam', area: 'health', title: 'Eye exam', months: 12, health: 'exam', lead: 21 }),
  t({ key: 'health.flu_vaccine', area: 'health', title: 'Flu vaccine', schedule: 'fixed', health: 'vaccine', fixedMonth: 4, lead: 14 }),
  t({ key: 'health.tetanus', area: 'health', title: 'Tetanus booster', months: 120, health: 'vaccine', lead: 30 }),
  t({ key: 'health.plan_renewal', area: 'health', title: 'Health plan renewal', months: 12, health: 'other', renewal: true, lead: 30 }),
  t({ key: 'health.prescription', area: 'health', title: 'Prescription runs out', schedule: 'once', health: 'prescription', renewal: true, lead: 7 }),
  // Pets (health hub; treatments use health_kind 'other', vaccines 'vaccine', vet visits 'checkup')
  t({ key: 'pet.dog.v10', area: 'health', title: 'V10 vaccine', months: 12, health: 'vaccine', lead: 14, pet: true }),
  t({ key: 'pet.dog.rabies', area: 'health', title: 'Rabies vaccine', months: 12, health: 'vaccine', lead: 14, pet: true }),
  t({ key: 'pet.dog.flea', area: 'health', title: 'Flea and tick treatment', months: 1, health: 'other', lead: 5, pet: true }),
  t({ key: 'pet.dog.deworm', area: 'health', title: 'Deworming', months: 3, health: 'other', lead: 7, pet: true }),
  t({ key: 'pet.dog.checkup', area: 'health', title: 'Vet check-up', months: 12, health: 'checkup', lead: 14, pet: true }),
  t({ key: 'pet.cat.v4', area: 'health', title: 'V4 vaccine', months: 12, health: 'vaccine', lead: 14, pet: true }),
  t({ key: 'pet.cat.rabies', area: 'health', title: 'Rabies vaccine', months: 12, health: 'vaccine', lead: 14, pet: true }),
  t({ key: 'pet.cat.deworm', area: 'health', title: 'Deworming', months: 3, health: 'other', lead: 7, pet: true }),
  t({ key: 'pet.cat.checkup', area: 'health', title: 'Vet check-up', months: 12, health: 'checkup', lead: 14, pet: true }),
  t({ key: 'pet.other.checkup', area: 'health', title: 'Vet check-up', months: 12, health: 'checkup', lead: 14, pet: true }),
];

/** 'dog' | 'cat' | 'other' from the free-text species of a pet. */
export function speciesGroup(species: string | null | undefined): 'dog' | 'cat' | 'other' {
  const s = (species ?? '').trim().toLowerCase();
  if (s === 'dog' || s === 'cat') return s;
  return 'other';
}

/** The templates that make sense for this owner: none = me, person, or a pet of the given species. */
export function templatesFor(owner: { kind: 'person' | 'pet'; species: string | null } | null): UpkeepTemplate[] {
  if (!owner || owner.kind === 'person') return TEMPLATES.filter((x) => x.for === 'person');
  const g = speciesGroup(owner.species);
  return TEMPLATES.filter((x) => x.for === 'pet' && x.key.startsWith(`pet.${g}.`));
}
