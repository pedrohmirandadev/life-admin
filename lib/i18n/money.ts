// Screen words for the "money" module. Owner: finance-builder (money + house). Keys start with "money.".
// Add a key to `en` and the same key to `pt` (the type makes a missing pt key a compile error).
// Use it in a client page with `const t = useT()` → `t('money.some_key', { name })`.

export const en = {
} as const;

export const pt: Record<keyof typeof en, string> = {
};
