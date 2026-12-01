// Screen words for the "upkeep" module. Owner: upkeep-builder. Keys start with "upkeep.".
// Add a key to `en` and the same key to `pt` (the type makes a missing pt key a compile error).
// Use it in a client page with `const t = useT()` → `t('upkeep.some_key', { name })`.

export const en = {
} as const;

export const pt: Record<keyof typeof en, string> = {
};
