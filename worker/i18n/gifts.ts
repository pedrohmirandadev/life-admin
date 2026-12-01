// Server words (nudges, pushes, TimedItem / calendar titles) for "gifts". Owner: gifts-builder. Keys start with "gifts.".
// Add a key to `en` and the same key to `pt`; use it with `tr(settings, 'gifts.some_key', { name })`.
// Never put amounts or vault/health details into texts that reach a push or the calendar.

export const en = {
  'gifts.birthday_of': "{name}'s birthday",
  'gifts.anniversary_of': 'Anniversary: {name}',
  'gifts.occasion': 'Occasion',
  'gifts.buy_gift_for': 'Buy gift for {name}',
  'gifts.already_given': 'You already gave something similar: "{text}"',
} as const;

export const pt: Record<keyof typeof en, string> = {
  'gifts.birthday_of': 'Aniversário de {name}',
  'gifts.anniversary_of': 'Aniversário de união: {name}',
  'gifts.occasion': 'Ocasião',
  'gifts.buy_gift_for': 'Comprar presente para {name}',
  'gifts.already_given': 'Você já deu algo parecido: "{text}"',
};
