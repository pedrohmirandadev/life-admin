// Server words (nudges, pushes, TimedItem / calendar titles) for "calendar". Owner: calendar-sync-builder. Keys start with "calendar.".
// Add a key to `en` and the same key to `pt`; use it with `tr(settings, 'calendar.some_key', { name })`.
// Never put amounts or vault/health details into texts that reach a push or the calendar.
// Event titles come from each module's TimedItems (already translated); only the fixed feed text lives here.

export const en = {
  'calendar.ics_name': 'Life Admin',
  'calendar.wallet.saved': 'Saved: {amount} · {category}.',
  'calendar.wallet.duplicate': 'Already recorded a moment ago: {amount} · {category}. If this was another purchase, add it in the app.',
  'calendar.wallet.left': 'You can still spend {amount} this week.',
  'calendar.wallet.over': 'You are {amount} over this week’s limit.',
  'calendar.wallet.missing_amount': 'I did not get an amount; nothing was saved.',
  'calendar.wallet.invalid_amount': 'I could not read that amount; nothing was saved.',
  'calendar.wallet.zero_amount': 'The amount came through as zero; nothing was saved.',
  'calendar.wallet.foreign': 'Purchase in another currency: add it manually in the app.',
  'calendar.wallet.bad_account': 'Unknown account: use credito or debito.',
  'calendar.wallet.no_account': 'I could not find that account in the app.',
  'calendar.wallet.bad_request': 'I could not read that request. Check the Shortcut sends JSON.',
} as const;

export const pt: Record<keyof typeof en, string> = {
  'calendar.ics_name': 'Life Admin',
  'calendar.wallet.saved': 'Salvo: {amount} · {category}.',
  'calendar.wallet.duplicate': 'Já registrado há pouco: {amount} · {category}. Se foi outra compra, lance no app.',
  'calendar.wallet.left': 'Ainda pode gastar {amount} nesta semana.',
  'calendar.wallet.over': 'Passou {amount} do limite desta semana.',
  'calendar.wallet.missing_amount': 'Não recebi o valor; nada foi salvo.',
  'calendar.wallet.invalid_amount': 'Não consegui ler o valor; nada foi salvo.',
  'calendar.wallet.zero_amount': 'O valor veio zerado; nada foi salvo.',
  'calendar.wallet.foreign': 'Compra em outra moeda: lance manualmente no app.',
  'calendar.wallet.bad_account': 'Conta desconhecida: use credito ou debito.',
  'calendar.wallet.no_account': 'Não encontrei essa conta no app.',
  'calendar.wallet.bad_request': 'Não consegui ler o pedido. Confira se o Atalho envia JSON.',
};
