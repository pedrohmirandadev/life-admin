// Server words (nudges, pushes, TimedItem / calendar titles) for "reminders". Owner: reminders-builder (reminders + push). Keys start with "reminders.".
// Add a key to `en` and the same key to `pt`; use it with `tr(settings, 'reminders.some_key', { name })`.
// Never put amounts or vault/health details into texts that reach a push or the calendar.

export const en = {
  'reminders.push_fallback_title': 'Reminder',
  'reminders.push_test_title': 'Notifications are on',
  'reminders.push_test_body': 'You will get reminders here.',
  'reminders.push_not_configured': 'Push is not configured. Run "node scripts/vapid-keys.ts" and set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT with "wrangler secret put".',
  'reminders.when_today': 'Today',
  'reminders.when_tomorrow': 'Tomorrow',
  'reminders.when_yesterday': 'Yesterday',
  'reminders.when_in_days': 'In {count} days',
  'reminders.when_days_ago': '{count} days ago',
  'reminders.when_at_time': '{day} at {time}',
} as const;

export const pt: Record<keyof typeof en, string> = {
  'reminders.push_fallback_title': 'Lembrete',
  'reminders.push_test_title': 'Notificações ativadas',
  'reminders.push_test_body': 'Você vai receber seus lembretes aqui.',
  'reminders.push_not_configured': 'As notificações não estão configuradas. Rode "node scripts/vapid-keys.ts" e defina VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY e VAPID_SUBJECT com "wrangler secret put".',
  'reminders.when_today': 'Hoje',
  'reminders.when_tomorrow': 'Amanhã',
  'reminders.when_yesterday': 'Ontem',
  'reminders.when_in_days': 'Em {count} dias',
  'reminders.when_days_ago': 'Há {count} dias',
  'reminders.when_at_time': '{day} às {time}',
};
