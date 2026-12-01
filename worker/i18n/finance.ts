// Server words (nudges, pushes, TimedItem / calendar titles) for "finance". Owner: finance-builder (finance, goals, house). Keys start with "finance.".
// Add a key to `en` and the same key to `pt`; use it with `tr(settings, 'finance.some_key', { name })`.
// Never put amounts or vault/health details into texts that reach a push or the calendar.

export const en = {
} as const;

export const pt: Record<keyof typeof en, string> = {
};
