// Screen words for the "review" module. Owner: review-builder. Keys start with "review.".
// Add a key to `en` and the same key to `pt` (the type makes a missing pt key a compile error).
// Use it in a client page with `const t = useT()` → `t('review.some_key', { name })`.

export const en = {
} as const;

export const pt: Record<keyof typeof en, string> = {
};
