// Category guessing: learned rules (normalized payee) → built-in Brazilian keywords → Income/Other.

import { all, newId, nowIso, run } from '../core/db.ts';
import { normalizePayee } from '../core/text.ts';
import type { Env } from '../env.ts';

const plain = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Order matters: first match wins. Patterns run on the accent-free lowercase payee.
const KEYWORDS: [string, RegExp][] = [
  ['cat_card_payment', /pagamento (de |da )?fatura|pagamento recebido|pagto (de |da )?fatura|pagamento on ?line/],
  ['cat_savings', /aplicacao rdb|resgate rdb|\bcaixinha\b|\bcdb\b|\blci\b|\blca\b|tesouro direto/],
  ['cat_eating_out', /\bifood\b|\bifd\b|\brappi\b|restaurante|lanchonete|pizzaria|\bburger\b|mcdonald|starbucks|\bcafe\b|cafeteria|padaria|sorveteria/],
  ['cat_transport', /\buber\b|\b99\s?(pop|taxi|app|corridas?)\b|\b99pop\b|\bposto\b|ipiranga|shell select|combustivel|estacionamento|sem parar|\bmetro\b|\bonibus\b|bilhete unico|cabify/],
  ['cat_groceries', /mercado(?! livre| pago)|supermercado|carrefour|pao de acucar|assai|atacadao|\bextra\b|hortifruti|sacolao|açougue|acougue|\bdia\b supermercado/],
  ['cat_subscriptions', /netflix|spotify|disney|prime video|amazon prime|hbo|\bmax\b|globoplay|youtube (premium|music)|apple\.com\/bill|icloud|deezer|paramount|crunchyroll|\bgym ?pass\b/],
  ['cat_health', /farmacia|drogasil|drogaria|raia|pague menos|panvel|\bunimed\b|clinica|hospital|laboratorio|dentista|\bconsulta\b/],
  ['cat_utilities', /\benel\b|\bsabesp\b|\bcemig\b|\bcpfl\b|\bcopel\b|energia|\bluz\b|\bagua\b|\bclaro\b|\bvivo\b|\btim\b|\boi fibra\b|internet|\bnet\b virtua/],
  ['cat_housing', /aluguel|condominio|\biptu\b|imobiliaria/],
  ['cat_education', /escola|faculdade|universidade|\bcurso\b|udemy|alura|coursera|livraria/],
  ['cat_fees', /\biof\b|tarifa|anuidade|\binss\b|imposto|\bdarf\b|multa/],
  ['cat_travel', /airbnb|booking|\blatam\b|\bgol\b|\bazul\b|decolar|hotel|hostel/],
  ['cat_shopping', /amazon|mercado ?livre|shopee|magalu|magazine luiza|americanas|shein|aliexpress|renner|zara|casas bahia/],
  ['cat_income', /salario|pagamento de salario|rendimento|dividendo|\bfolha\b/],
];

/** Built-in guess from keywords. Positive amounts that match nothing are Income; everything else is Other. */
export function builtinCategory(payee: string, amountMinor: number): string {
  const raw = plain(payee ?? '');
  const norm = normalizePayee(payee);
  for (const [cat, re] of KEYWORDS) {
    if (cat === 'cat_income' && amountMinor < 0) continue;
    if (re.test(raw) || re.test(norm)) return cat;
  }
  return amountMinor > 0 ? 'cat_income' : 'cat_other';
}

export interface Rule { pattern: string; category_id: string }

/** Longest learned pattern contained in the normalized payee wins. */
export function matchRule(rules: Rule[], payee: string): string | null {
  const norm = normalizePayee(payee);
  if (!norm) return null;
  let best: Rule | null = null;
  for (const r of rules) {
    if (r.pattern && norm.includes(r.pattern) && (!best || r.pattern.length > best.pattern.length)) best = r;
  }
  return best?.category_id ?? null;
}

export async function loadRules(env: Env): Promise<Rule[]> {
  return all<Rule>(env, 'SELECT pattern, category_id FROM category_rules');
}

/** Loads the rules once and returns a synchronous guesser (used for whole imports). */
export async function makeGuesser(env: Env): Promise<(payee: string | null, amountMinor: number) => string> {
  const rules = await loadRules(env);
  return (payee, amountMinor) => matchRule(rules, payee ?? '') ?? builtinCategory(payee ?? '', amountMinor);
}

export async function guessCategory(env: Env, payee: string, amountMinor: number): Promise<string> {
  return (await makeGuesser(env))(payee, amountMinor);
}

/** Remember "this payee → this category" (pattern = normalizePayee(payee)). */
export async function learnRule(env: Env, payee: string | null, categoryId: string): Promise<boolean> {
  const pattern = normalizePayee(payee);
  if (pattern.length < 3) return false;
  const now = nowIso();
  await run(env,
    `INSERT INTO category_rules (id, pattern, category_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(pattern) DO UPDATE SET category_id = excluded.category_id, updated_at = excluded.updated_at`,
    newId(), pattern, categoryId, now, now);
  return true;
}
