// Server words (nudges, pushes, TimedItem / calendar titles) for "review". Owner: review-builder. Keys start with "review.".
// Add a key to `en` and the same key to `pt`; use it with `tr(settings, 'review.some_key', { name })`.
// Never put amounts or vault/health details into texts that reach a push or the calendar.

export const en = {
  'review.push.week': 'Your weekly review is ready',
  'review.push.week_body': 'See how the week went and plan the next one.',
  'review.push.month': '{month} in review is ready',
  'review.push.month_body': 'A look back at the month: spending, goals and what you got done.',
  'review.push.year': '{year} in review is ready',
  'review.push.year_body': 'Your year at a glance.',
  'review.action.done': 'Mark reviewed',
  'review.generic.health': 'Health care',
  'review.generic.pet': 'Pet care',
} as const;

export const pt: Record<keyof typeof en, string> = {
  'review.push.week': 'Sua revisão semanal está pronta',
  'review.push.week_body': 'Veja como foi a semana e planeje a próxima.',
  'review.push.month': 'A revisão de {month} está pronta',
  'review.push.month_body': 'Um olhar sobre o mês: gastos, metas e tudo o que você resolveu.',
  'review.push.year': 'A revisão de {year} está pronta',
  'review.push.year_body': 'O seu ano em resumo.',
  'review.action.done': 'Marcar como revisada',
  'review.generic.health': 'Cuidados com a saúde',
  'review.generic.pet': 'Cuidados do pet',
};
