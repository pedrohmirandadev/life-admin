// Types shared by the Worker (API) and the Next.js app. Money is always integer minor units.

export type Minor = number;
export type ISODate = string; // "YYYY-MM-DD"
export type MonthKey = string; // "YYYY-MM"

export interface Settings {
  currency: string;
  locale: string;
  timezone: string;
  privacyMode: boolean;
  monthlyIncomeMinor?: Minor | null;
}

export type ModuleName = 'finance' | 'vault' | 'reminders' | 'gifts';
export type TimedKind =
  | 'bill_due' | 'subscription_renewal' | 'goal_deposit' | 'goal_checkin'
  | 'doc_expiry' | 'doc_renewal_start' | 'occasion' | 'buy_gift_by' | 'custom';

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
}

export interface Bill {
  id: string;
  payee: string;
  amount_minor: Minor;
  currency: string;
  kind: 'bill' | 'subscription';
  day_of_month: number;
  start_date: ISODate;
  category_id: string;
  category?: string;
  autopay: number;
  active: number;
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
