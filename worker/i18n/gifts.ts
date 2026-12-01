// Server words (nudges, pushes, TimedItem / calendar titles) for "gifts". Owner: gifts-builder. Keys start with "gifts.".
// Add a key to `en` and the same key to `pt`; use it with `tr(settings, 'gifts.some_key', { name })`.
// Never put amounts or vault/health details into texts that reach a push or the calendar.

export const en = {
} as const;

export const pt: Record<keyof typeof en, string> = {
};
