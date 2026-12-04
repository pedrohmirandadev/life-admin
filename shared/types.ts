// Types shared by the Worker (API) and the Next.js app. Money is always integer minor units.

export type Minor = number;
export type ISODate = string; // "YYYY-MM-DD"
export type MonthKey = string; // "YYYY-MM"

/** v4: language of the UI words (separate from `locale`, which formats numbers and money). */
export type UiLanguage = 'en' | 'pt-BR';

export interface Settings {
  currency: string;
  locale: string;
  timezone: string;
  privacyMode: boolean;
  monthlyIncomeMinor?: Minor | null;
  /** v3: the session locks after this many idle minutes (integer 1–60, default 5). */
  lockAfterMinutes: number;
  /** v4: UI words, nudges, pushes and calendar titles ('en' default). Dates follow it too (en-GB / pt-BR). */
  uiLanguage: UiLanguage;
  /** v4: the review warns when the 30-day forecast's lowest balance drops below this (integer ≥ 0, default 0). */
  allowanceCushionMinor: Minor;
  /** v4: local hour (integer 0–23, default 18) from which the Sunday review nudge appears. */
  reviewHour: number;
  /** v4: show the weekly allowance card on Home (default true). */
  showAllowanceOnHome: boolean;
}

export type ModuleName = 'finance' | 'vault' | 'reminders' | 'gifts' | 'upkeep' | 'listings';
export type TimedKind =
  | 'bill_due' | 'subscription_renewal' | 'goal_deposit' | 'goal_checkin'
  | 'doc_expiry' | 'doc_renewal_start' | 'occasion' | 'buy_gift_by' | 'custom'
  | 'upkeep_due' | 'renewal_due' | 'listing_visit';

export interface TimedItem {
  id: string;
  module: ModuleName;
  kind: TimedKind;
  title: string;
  notes: string | null;
  allDay: boolean;
  date: ISODate;
  time: string | null;
  tz: string;
  recurrence: string | null;
  /** Minutes before the start; negative = after (all-day 9:00 = -540). */
  alertsMinutesBefore: number[];
  sourceRef: { module: ModuleName; entityId: string };
  updatedAt: string | null;
}

export interface AgendaItem extends TimedItem {
  seriesId: string;
}

// ---- finance
export interface Category { id: string; name: string; kind: 'expense' | 'income' | 'transfer' }

export interface Transaction {
  id: string;
  date: ISODate;
  amount_minor: Minor;
  currency: string;
  category_id: string;
  category?: string;
  payee: string | null;
  note: string | null;
  linked_ref: string | null;
  account_id: string | null;
  account?: string;
  import_batch_id?: string | null;
}

/** A recurring bill, subscription or income (salary). amount_minor is always positive. */
export interface Bill {
  id: string;
  payee: string;
  amount_minor: Minor;
  currency: string;
  kind: 'bill' | 'subscription' | 'income';
  day_of_month: number;
  /** 1 = monthly, 12 = yearly (month taken from start_date). */
  interval_months: 1 | 12;
  start_date: ISODate;
  category_id: string;
  category?: string;
  /** Paying/receiving account; null = main checking account. */
  account_id: string | null;
  autopay: number;
  active: number;
  /** normalizePayee() of how it appears on statements; used to match imports. */
  match_pattern: string | null;
  /** Next occurrence on or after today (computed by the API). */
  next_date?: ISODate | null;
  updated_at: string;
}

export interface FinanceSummary {
  month: MonthKey;
  income_minor: Minor;
  expenses_minor: Minor;
  savings_minor: Minor;
  net_minor: Minor;
  by_category: { category: string; kind: string; total_minor: Minor; count: number }[];
  monthly_bills_minor: Minor;
  subscriptions_month_minor: Minor;
  subscriptions_year_minor: Minor;
}

// ---- goals
export interface Goal {
  id: string;
  name: string;
  target_minor: Minor;
  currency: string;
  start_month: MonthKey;
  target_month: MonthKey;
  start_minor: Minor;
  monthly_return: string;
  deposit_day: number;
  where_kept: string | null;
  status: 'active' | 'reached' | 'paused';
  /** 'cdi' = monthly_return is derived from the latest CDI rate (an estimate, never a promise). */
  return_mode: 'fixed' | 'cdi';
  /** Decimal share of CDI, '1' = 100% of CDI. Used when return_mode = 'cdi'. */
  cdi_percent: string;
  /** 'taxed' applies Brazilian income tax (IR) on returns; 'exempt' for LCI/LCA/poupança. */
  tax_mode: 'taxed' | 'exempt';
  updated_at: string;
}

export interface GoalPlanRow {
  month: MonthKey;
  plan_deposit_minor: Minor;
  actual_deposit_minor: Minor | null;
  plan_balance_minor: Minor;
  actual_balance_minor: Minor | null;
  gap_minor: Minor | null;
}

export interface GoalPlan {
  months: number;
  plan_deposit_minor: Minor;
  balance_now_minor: Minor;
  progress: number;
  months_remaining: number;
  needed_per_month_from_now_minor: Minor;
  status: 'not_started' | 'on_track' | 'behind' | 'reached';
  gap_minor: Minor;
  this_month: { month: MonthKey; logged: boolean } | null;
  interest_minor: Minor;
  rows: GoalPlanRow[];
  /** Monthly return actually used for this plan (decimal string) and where it came from. */
  monthly_return_used?: string;
  rate_source?: 'fixed' | 'cdi' | 'cdi_unavailable';
}

export interface GoalWithPlan extends Goal { plan: GoalPlan }

// ---- vault
export type DocTypeKey =
  | 'passport' | 'national_id' | 'drivers_licence' | 'visa' | 'insurance'
  | 'vehicle' | 'warranty' | 'contract' | 'receipt' | 'other';

export interface DocTypeInfo { label: string; leadDays: number }

export interface VaultSetup {
  configured: boolean;
  salt?: string;
  iterations?: string;
  check_iv?: string;
  check_ct?: string;
  types: Record<DocTypeKey, DocTypeInfo>;
}

export interface VaultDoc {
  id: string;
  type: DocTypeKey;
  owner_person_id: string | null;
  owner_name: string | null;
  expiry_date: ISODate | null;
  lead_days: number | null;
  enc_meta: string;
  enc_meta_iv: string;
  wrapped_key: string;
  wrapped_key_iv: string;
  file_iv: string | null;
  file_bytes: number | null;
  key_version: number;
  created_at: string;
  updated_at: string;
}

/** Sensitive fields — only ever exist decrypted in the browser. */
export interface VaultMeta {
  title?: string;
  number?: string;
  notes?: string;
  fileName?: string | null;
  mime?: string | null;
}

// ---- reminders
export interface Reminder {
  id: string;
  title: string;
  all_day: number;
  date: ISODate;
  time: string | null;
  rrule: string | null;
  alerts: string;
  notes: string | null;
  status: 'active' | 'done';
  updated_at: string;
}

// ---- people & gifts
export type OccasionType = 'birthday' | 'anniversary' | 'holiday' | 'custom';

export interface Occasion {
  id: string;
  person_id: string;
  type: OccasionType;
  label: string | null;
  month: number;
  day: number;
  year: number | null;
  lead_days: number;
  updated_at: string;
}

export interface OccasionWithNext extends Occasion { next_date: ISODate | null; days_until: number | null }

export interface Person {
  id: string;
  name: string;
  relationship: string | null;
  notes: string | null;
  /** v4: pets are people with kind 'pet' (migrations/0010_v4.sql, default 'person'). */
  kind: 'person' | 'pet';
  /** v4: pets only ('dog' | 'cat' | free text ≤ 30 chars); always null for people. */
  species: string | null;
}

export interface PersonWithNext extends Person {
  occasions: OccasionWithNext[];
  next: OccasionWithNext | null;
  ideas_count: number;
  bought_count: number;
  given_count: number;
}

export interface GiftIdea {
  id: string;
  person_id: string;
  person_name?: string;
  occasion_id: string | null;
  text: string;
  link: string | null;
  est_minor: Minor | null;
  status: 'idea' | 'bought' | 'given';
  bought_at: ISODate | null;
  given_at: ISODate | null;
  expense_tx_id: string | null;
}

// =====================================================================================
// v2 — accounts, import, budgets, forecast, nudges, house, rates, push, Shortcuts
// =====================================================================================

// ---- accounts
export type AccountType = 'checking' | 'savings' | 'credit' | 'cash' | 'investment' | 'other';

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  institution: string | null;
  currency: string;
  /** Known balance on anchor_date (credit cards: negative = owed). */
  anchor_balance_minor: Minor;
  anchor_date: ISODate | null;
  /** anchor + transactions dated after anchor_date (computed by the API). */
  balance_minor: Minor;
  card_closing_day: number | null;
  card_due_day: number | null;
  in_forecast: number;
  archived: number;
  updated_at: string;
}

// ---- import (Nubank CSV + any bank's OFX)
export type ImportSource = 'nubank_account_csv' | 'nubank_card_csv' | 'ofx';

export interface ImportRow {
  line: number;
  date: ISODate | null;
  /** Signed: expenses negative, income positive (card purchases negative too). */
  amount_minor: Minor | null;
  payee: string | null;
  category_id: string | null;
  import_ref: string | null;
  status: 'new' | 'duplicate' | 'error';
  error?: string;
}

export interface ImportPreview {
  source: ImportSource;
  account_id: string;
  file_name: string | null;
  rows: ImportRow[];
  counts: { new: number; duplicate: number; error: number };
  /** Statement balance when the file carries one (OFX LEDGERBAL). */
  balance: { amount_minor: Minor; date: ISODate } | null;
  /** True when that balance is not older than the account's current balance date (so it may re-anchor). */
  balance_applies?: boolean;
}

export interface ImportBatch {
  id: string;
  account_id: string;
  source: ImportSource;
  file_name: string | null;
  rows_new: number;
  rows_duplicate: number;
  rows_error: number;
  created_at: string;
  undone_at: string | null;
}

// ---- budgets
export interface Budget {
  id: string;
  category_id: string;
  category?: string;
  limit_minor: Minor;
  rollover: number;
  start_month: MonthKey;
  updated_at: string;
}

export interface BudgetStatus {
  budget_id: string;
  category_id: string;
  category: string;
  month: MonthKey;
  limit_minor: Minor;
  /** Carried from earlier months when rollover is on (negative = overspent before). */
  carried_minor: Minor;
  /** limit + carried. */
  available_minor: Minor;
  /** Positive amount spent this month in the category. */
  spent_minor: Minor;
  remaining_minor: Minor;
  status: 'ok' | 'near' | 'over';
  /** 1 when unspent/overspent amounts carry into next month. */
  rollover?: number;
}

// ---- 30-day forecast
export type ForecastEventKind = 'income' | 'bill' | 'subscription' | 'card_bill' | 'goal_deposit';

export interface ForecastEvent {
  date: ISODate;
  label: string;
  /** Signed: money in positive, money out negative. */
  amount_minor: Minor;
  kind: ForecastEventKind;
  ref: string | null;
}

export interface ForecastDay {
  date: ISODate;
  /** End-of-day balance. */
  balance_minor: Minor;
  events: ForecastEvent[];
}

export interface Forecast {
  from: ISODate;
  to: ISODate;
  start_balance_minor: Minor;
  accounts: { id: string; name: string; balance_minor: Minor; anchor_date: ISODate | null }[];
  days: ForecastDay[];
  lowest: { date: ISODate; balance_minor: Minor };
  end_balance_minor: Minor;
  /** Names of forecast accounts whose balance is older than 7 days (or never set). */
  stale_accounts: string[];
}

// ---- nudges (computed by modules, shown on Home and sent as push)
export interface NudgeAction {
  label: string;
  /** Called by the app with the session cookie. */
  method: 'POST' | 'PUT' | 'DELETE';
  path: string;
  body?: Record<string, unknown>;
  /** Also dismiss the nudge after the call succeeds. */
  dismisses: boolean;
  style?: 'primary' | 'secondary' | 'danger';
}

export type NudgeKind =
  | 'subscription_suggest' | 'price_increase' | 'renewal_soon'
  | 'budget_near' | 'budget_over' | 'low_balance' | 'stale_balance'
  | 'fgts_update' | 'goal_behind' | 'other'
  | 'upkeep_km_due' | 'upkeep_odometer'
  | 'review_week' | 'review_month' | 'review_year';

export interface Nudge {
  /** Deterministic, e.g. "finance:price_increase:<billId>:<newAmount>"; dismissing it sticks. */
  id: string;
  module: string;
  kind: NudgeKind;
  severity: 'info' | 'warn' | 'bad';
  title: string;
  body: string | null;
  /** Worth a push notification (sent once per id). */
  push: boolean;
  actions: NudgeAction[];
}

// ---- house plan & simulator
export interface HousePlan {
  price_minor: Minor | null;
  purchase_month: MonthKey | null;
  goal_id: string | null;
  fgts_balance_minor: Minor;
  fgts_balance_date: ISODate | null;
  fgts_monthly_minor: Minor;
  use_fgts: number;
  /** Effective yearly loan rate, decimal string ('0.115' = 11.5% a year). */
  loan_rate_year: string;
  loan_years: number;
  amortization: 'sac' | 'price';
  gross_income_minor: Minor | null;
  /** ITBI + registry etc. as a share of price ('0.05'). */
  closing_costs_rate: string;
  /** Banks cap the first installment at this share of gross income ('0.3'). */
  max_income_share: string;
  /** Minimum down payment share ('0.2'). */
  min_down_share: string;
  updated_at: string | null;
}

export interface LoanSummary {
  first_installment_minor: Minor;
  last_installment_minor: Minor;
  total_interest_minor: Minor;
  total_paid_minor: Minor;
}

export interface HouseSimulation {
  purchase_month: MonthKey;
  price_minor: Minor;
  fund_at_purchase_minor: Minor;
  fgts_at_purchase_minor: Minor;
  closing_costs_minor: Minor;
  /** fund + FGTS (if used) − closing costs, capped at the price. */
  down_payment_minor: Minor;
  down_share: number;
  loan_minor: Minor;
  months: number;
  sac: LoanSummary;
  price: LoanSummary;
  /** First installment of the chosen system / gross income; null without income. */
  income_share: number | null;
  ok: boolean;
  /** Plain-language reasons it doesn't work yet, e.g. "Down payment is 14%; banks ask for 20%". */
  problems: string[];
  /** Highest price that passes both the down-payment and income rules in that month (null without income). */
  max_price_minor: Minor | null;
}

export interface HouseScenario {
  purchase_month: MonthKey;
  down_payment_minor: Minor;
  max_price_minor: Minor | null;
  first_installment_minor: Minor | null;
}

// ---- market rates (Banco Central do Brasil, public SGS API)
export interface RateInfo {
  key: 'cdi_annual' | 'selic_annual';
  /** Decimal string, '0.149' = 14.9% a year. */
  value: string;
  date: ISODate;
  source: string;
  fetched_at: string;
}

// ---- push notifications
export interface PushDevice {
  id: string;
  label: string | null;
  created_at: string;
  last_ok_at: string | null;
  failures: number;
}

export interface PushStatus {
  /** VAPID keys are set on the server. */
  configured: boolean;
  public_key: string | null;
  devices: PushDevice[];
}

// ---- Siri / Shortcuts
export interface ApiToken {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

/** What every /api/siri/* call returns; `speech` is what Siri reads out. */
export interface ShortcutReply {
  ok: boolean;
  speech: string;
  data?: Record<string, unknown>;
}

// =====================================================================================
// v3 — upkeep hubs (home · car · health) + renewals, watchlist (TMDB), passkeys / Face ID
// =====================================================================================

// ---- upkeep (worker/modules/upkeep.ts, migrations/0007_upkeep.sql)
export type UpkeepArea = 'home' | 'car' | 'health' | 'other';
export type UpkeepSchedule = 'after_done' | 'fixed' | 'once';
export type HealthKind = 'appointment' | 'checkup' | 'vaccine' | 'prescription' | 'exam' | 'other';
export type DueStatus = 'overdue' | 'due_soon' | 'ok';

export interface UpkeepAsset {
  id: string;
  kind: 'home' | 'vehicle';
  name: string;
  plate: string | null;
  model: string | null;
  year: number | null;
  odometer_km: number | null;
  odometer_on: ISODate | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface UpkeepItem {
  id: string;
  area: UpkeepArea;
  asset_id: string | null;
  /** null = me; otherwise a row in `people` (shared with gifts). */
  person_id: string | null;
  title: string;
  template_key: string | null;
  /** Health items only. */
  health_kind: HealthKind | null;
  is_renewal: 0 | 1;
  schedule: UpkeepSchedule;
  interval_months: number | null;
  interval_km: number | null;
  fixed_rrule: string | null;
  next_due_date: ISODate | null;
  next_due_km: number | null;
  lead_days: number;
  /** 0 = generic text in calendar/push (default for health); 1 = real title. */
  show_details: 0 | 1;
  notes: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface UpkeepItemView extends UpkeepItem {
  status: DueStatus;
  last_done_on: ISODate | null;
  asset_name: string | null;
  person_name: string | null;
}

export interface UpkeepLogEntry {
  id: string;
  item_id: string;
  done_on: ISODate;
  odometer_km: number | null;
  cost_minor: Minor | null;
  currency: string | null;
  notes: string | null;
  created_at: string;
}

export interface UpkeepTemplate {
  key: string;
  area: UpkeepArea;
  title: string;
  health_kind: HealthKind | null;
  is_renewal: 0 | 1;
  schedule: UpkeepSchedule;
  interval_months: number | null;
  interval_km: number | null;
  /** For `fixed` yearly templates (e.g. flu vaccine in April). */
  fixed_month: number | null;
  lead_days: number;
  /** v4.1: who the template is for (pet templates only apply to pets, the rest only to me or a person). */
  for: 'person' | 'pet';
}

export interface DueItem {
  item_id: string;
  area: UpkeepArea;
  title: string;
  due_date: ISODate | null;
  due_km: number | null;
  status: DueStatus;
  asset_name: string | null;
  person_name: string | null;
}

export interface RenewalRow {
  date: ISODate;
  title: string;
  module: ModuleName;
  kind: TimedKind;
  sourceRef: { module: ModuleName; entityId: string };
  overdue: boolean;
}

// ---- watchlist (worker/modules/watchlist.ts, worker/integrations/tmdb.ts, migrations/0008_watchlist.sql)
export type WatchStatus = 'want' | 'watching' | 'watched' | 'dropped';

export interface WatchProvider {
  id: number;
  name: string;
  logo_path: string | null;
  type: 'flatrate' | 'free' | 'ads' | 'rent' | 'buy';
}

export interface WatchItem {
  id: string;
  tmdb_id: number | null;
  media: 'movie' | 'tv';
  title: string;
  original_title: string | null;
  year: number | null;
  poster_path: string | null;
  genres: string[];
  /** Region BR only. */
  providers: WatchProvider[];
  providers_checked_on: ISODate | null;
  status: WatchStatus;
  /** 1–5 or null. */
  rating: number | null;
  watched_on: ISODate | null;
  /** Free text for series, e.g. "S2E5". */
  progress: string | null;
  notes: string | null;
  added_at: string;
  updated_at: string;
}

export interface TmdbSearchResult {
  tmdb_id: number;
  media: 'movie' | 'tv';
  title: string;
  original_title: string | null;
  year: number | null;
  poster_path: string | null;
  overview: string | null;
}

// ---- passkeys / Face ID (worker/integrations/passkeys.ts, migrations/0009_passkeys.sql)
export interface PasskeyInfo {
  id: string;
  /** WebAuthn credential id (base64url). Public, not a secret; matches PrfEntry.credential_id. */
  credential_id: string;
  label: string;
  prf_enabled: boolean;
  created_at: string;
  last_used_at: string | null;
}

/** Vault master key wrapped with a passkey PRF output (stored in vault_meta as `prf:<credential_id>`). All base64. */
export interface PrfEntry {
  credential_id: string;
  prf_salt: string;
  iv: string;
  wrapped: string;
}

// =====================================================================================
// v4 — weekly review + allowance, month/year in review, pets, Português, light/dark
// =====================================================================================

// ---- review (worker/modules/review*.ts, migrations/0010_v4.sql `review_marks`)
/** One "why this number?" line. `label_key` is an i18n key (lib/i18n/review.ts); bill/goal names go in label_vars. */
export interface AllowanceLine { label_key: string; label_vars?: Record<string, string>; amount_minor: Minor }

/** A week's spending allowance. Weeks run Monday–Sunday local and belong to the month of their Monday. */
export interface Allowance {
  week_start: ISODate;
  week_end: ISODate;
  /** Month of week_start (carry resets each month). */
  month: MonthKey;
  /** null = no income bills and no settings.monthlyIncomeMinor (status 'no_income'). */
  income_minor: Minor | null;
  committed: AllowanceLine[];
  /** income − committed for the month (can be negative); null without income. */
  free_month_minor: Minor | null;
  /** Σ per month floor(free × days of the week in that month / days in month); 0 when over-committed; null without income. */
  base_minor: Minor | null;
  /** Σ (base − spent) of the earlier weeks of the same month. */
  carry_minor: Minor;
  /** base + carry; null without income. */
  available_minor: Minor | null;
  /** Positive = money spent (refunds reduce it); bill payments matched by matchBillPayments are excluded. */
  spent_minor: Minor;
  /** available − spent (can be negative); null without income. */
  left_minor: Minor | null;
  status: 'ok' | 'no_income' | 'over_committed';
  /** −free when over-committed, else 0. */
  gap_minor: Minor;
}

/** v4.1: a category total. `category_id` lets the app translate built-in names (catLabel); `category` is the stored name. */
export interface CategorySpend { category_id: string; category: string; spent_minor: Minor }

export interface ForecastWarning {
  /** Lowest forecast day when its balance is below settings.allowanceCushionMinor, else null. */
  tight_date: ISODate | null;
  tight_balance_minor: Minor | null;
  /** Days since the newest import batch (null = never imported). */
  import_age_days: number | null;
  stale_accounts: string[];
}

export interface WeekReview {
  start: ISODate;
  end: ISODate;
  /** The reviewed week (final once it has ended). */
  result: Allowance;
  /** Preview of the following week (nothing spent yet; carry 0 when it starts a new month). */
  next: Allowance;
  by_category: CategorySpend[];
  /** Only budgets that are `near` or `over`. */
  budgets: BudgetStatus[];
  warning: ForecastWarning;
  goals: { id: string; name: string; progress: number; status: GoalPlan['status']; deposit_this_month_minor: Minor }[];
  next7: (AgendaItem & { no_gift_idea?: boolean })[];
  tidy: { uncategorised: Transaction[]; uncategorised_count: number; unmatched_bills: { id: string; payee: string; due: ISODate }[] };
  watched: { id: string; title: string }[];
  reviewed_at: string | null;
}

export interface MonthReview {
  month: MonthKey;
  spent_minor: Minor;
  income_minor: Minor;
  /** Net cat_savings transfers out (goal contributions are not added). */
  saved_minor: Minor;
  top_categories: CategorySpend[];
  weeks_within: number;
  weeks_total: number;
  budgets_over: { category_id: string; category: string }[];
  goals: { id: string; name: string; progress: number; status: GoalPlan['status'] }[];
  /**
   * v4.1: `title` = upkeep's `timedTitle(item, owner, settings)` (generic for private health/pet items, and it already
   * names the owner when details are shown); `owner` = the person/pet name only for health items with details shown.
   */
  upkeep_done: { title: string; area: UpkeepArea; owner: string | null; done_on: ISODate }[];
  watched: { id: string; title: string; rating: number | null }[];
  birthdays: { person: string; date: ISODate; gift_given: boolean }[];
  reviewed_at: string | null;
}

export interface YearReview {
  year: string;
  spent_minor: Minor;
  income_minor: Minor;
  saved_minor: Minor;
  months: { month: MonthKey; spent_minor: Minor; saved_minor: Minor }[];
  best_month: MonthKey | null;
  house_fund: GoalPlanRow[] | null;
  top_films: { id: string; title: string; rating: number }[];
  upkeep_by_area: Record<UpkeepArea, number>;
  top_categories: CategorySpend[];
  reviewed_at: string | null;
}

// ---- v5 listings (house hunting: "Flats for sale" from Chaves na Mão, searched on a tap)
export type ListingAreaKey = 'guarulhos' | 'north' | 'east';
export type ListingStatus = 'active' | 'saved' | 'hidden';

export interface Listing {
  id: string;
  source: 'chavesnamao';
  external_id: string;
  /** The listing url exactly as the service returned it. */
  url: string;
  title: string;
  property_type: string;
  price_minor: Minor;
  area_m2: number;
  bedrooms: number | null;
  bathrooms: number | null;
  parking: number | null;
  city: string;
  state: string;
  neighbourhood: string;
  area_key: ListingAreaKey;
  /** Full photo url on Chaves na Mão's own host (null when the result had no usable photo path). */
  image_url: string | null;
  status: ListingStatus;
  notes: string | null;
  /** Monthly condo fee + IPTU, typed in by the user (the search never returns it). */
  condo_iptu_minor: Minor | null;
  first_seen_at: string;
  last_seen_at: string;
  updated_at: string;
}

export interface ListingVisit { id: string; listing_id: string; date: ISODate; time: string; notes: string | null; created_at: string }

export interface DownPaymentResult { down_payment_minor: Minor; share: number; ok: boolean; shortfall_minor: Minor }

/** The House plan inputs the down-payment check uses, the same for every listing. */
export interface DownPaymentBasis { month: MonthKey; fund_minor: Minor; fgts_minor: Minor; use_fgts: boolean; closing_rate: number; min_down_share: number }

export interface ListingView extends Listing {
  price_per_m2_minor: Minor;
  /** Signed share against the neighbourhood (or area) median price per m²: -0.18 = 18% below. Null without a median. */
  vs_area: number | null;
  score: number;
  /** Over 60% below the median price per m²: probably a size or price typo; ranked last. */
  suspect: boolean;
  near_metro: boolean;
  is_new: boolean;
  is_cheaper: boolean;
  previous_price_minor: Minor | null;
  down_payment: DownPaymentResult | null;
  next_visit: ListingVisit | null;
}

export interface ListingNeighbourhood { neighbourhood: string; area_key: ListingAreaKey; search_url: string | null; total_results: number | null; searched_at: string }

export interface ListingsResponse {
  /** The best 200 for the filter by rank, plus every saved one beyond them. */
  listings: ListingView[];
  /** How many match the filter before that cap. */
  total_count: number;
  basis: DownPaymentBasis | null;
  visits: (ListingVisit & { neighbourhood: string })[];
  neighbourhoods: ListingNeighbourhood[];
  hidden_count: number;
}

export interface ListingCost { system: 'sac' | 'price'; first_installment_minor: Minor; condo_iptu_minor: Minor | null; monthly_total_minor: Minor }

export interface ListingDetail { listing: ListingView; prices: { seen_at: string; price_minor: Minor }[]; visits: ListingVisit[]; cost: ListingCost | null }

export interface ListingIngestBody {
  area_key: ListingAreaKey;
  neighbourhood: string;
  search_url?: string | null;
  total_results?: number | null;
  results: unknown[];
}

export interface ListingIngestResult { stored: number; new: number; cheaper: number; dropped: number }
