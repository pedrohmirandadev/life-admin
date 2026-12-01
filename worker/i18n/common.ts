// Server words shared by modules (architect-owned). Keys start with "common.".
// Server text the user sees (nudges, pushes, calendar titles) goes through tr(settings, key, vars).

export const en = {
  'common.today': 'Today',
  'common.tomorrow': 'Tomorrow',
  'common.overdue': 'Overdue',
  'common.in_days_one': 'in {count} day',
  'common.in_days_other': 'in {count} days',
} as const;

export const pt: Record<keyof typeof en, string> = {
  'common.today': 'Hoje',
  'common.tomorrow': 'Amanhã',
  'common.overdue': 'Atrasado',
  'common.in_days_one': 'em {count} dia',
  'common.in_days_other': 'em {count} dias',
};
