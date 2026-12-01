// Server words (nudges, pushes, TimedItem / calendar titles) for "calendar". Owner: calendar-sync-builder. Keys start with "calendar.".
// Add a key to `en` and the same key to `pt`; use it with `tr(settings, 'calendar.some_key', { name })`.
// Never put amounts or vault/health details into texts that reach a push or the calendar.

export const en = {
} as const;

export const pt: Record<keyof typeof en, string> = {
};
