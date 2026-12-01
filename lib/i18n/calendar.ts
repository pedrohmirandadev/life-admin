// Screen words for the "calendar" module. Owner: calendar-sync-builder (calendar + shortcuts). Keys start with "calendar.".
// Add a key to `en` and the same key to `pt` (the type makes a missing pt key a compile error).
// Use it in a client page with `const t = useT()` → `t('calendar.some_key', { name })`.

export const en = {
} as const;

export const pt: Record<keyof typeof en, string> = {
};
