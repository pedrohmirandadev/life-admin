// Fails when a screen still has literal English: JSX text with letters that isn't a {t(...)} call, and
// title / label / placeholder / aria-label string literals. Usage: node scripts/check-i18n.ts <files or dirs...>
// Allowlist: scripts/i18n-allow.txt (brand names). A line with `i18n-ignore` (or the line after
// `i18n-ignore-next-line`) is skipped — only for required verbatim wording such as the TMDB attribution.
import ts from 'typescript';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface Finding { file: string; line: number; text: string }

const TEXT_PROPS = new Set(['title', 'label', 'placeholder', 'aria-label']);
const LETTERS = /[A-Za-z]{2,}/;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when the text still has 2+ letters after removing allowlisted words. */
export function hasWords(text: string, allow: string[]): boolean {
  let rest = text;
  for (const a of [...allow].sort((x, y) => y.length - x.length)) rest = rest.replace(new RegExp(escapeRe(a), 'g'), ' ');
  return LETTERS.test(rest);
}

export function checkSource(file: string, source: string, allow: string[]): Finding[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lines = source.split('\n');
  const ignored = (line: number): boolean =>
    (lines[line - 1] ?? '').includes('i18n-ignore') || (lines[line - 2] ?? '').includes('i18n-ignore-next-line');
  const out: Finding[] = [];
  const report = (pos: number, text: string): void => {
    const line = sf.getLineAndCharacterOfPosition(pos).line + 1;
    if (!ignored(line)) out.push({ file, line, text: text.trim().replace(/\s+/g, ' ').slice(0, 80) });
  };
  const isLiteral = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
    ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);

  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) {
      const raw = node.getFullText(sf);
      if (hasWords(raw, allow)) report(node.getFullStart() + (raw.length - raw.trimStart().length), raw);
    } else if (ts.isJsxExpression(node) && node.expression && isLiteral(node.expression)
      && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
      // {'literal'} as a child
      if (hasWords(node.expression.text, allow)) report(node.expression.getStart(sf), node.expression.text);
    } else if (ts.isJsxAttribute(node)) {
      const name = node.name.getText(sf);
      if (TEXT_PROPS.has(name) && node.initializer) {
        const init = node.initializer;
        const lit = isLiteral(init) ? init : ts.isJsxExpression(init) && init.expression && isLiteral(init.expression) ? init.expression : null;
        if (lit && hasWords(lit.text, allow)) report(lit.getStart(sf), `${name}="${lit.text}"`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out.sort((a, b) => a.line - b.line);
}

export function loadAllowList(path = join(dirname(fileURLToPath(import.meta.url)), 'i18n-allow.txt')): string[] {
  return readFileSync(path, 'utf8').split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
}

function tsxFiles(path: string): string[] {
  if (statSync(path).isDirectory()) {
    return readdirSync(path).sort().flatMap((f) => (f === 'node_modules' || f.startsWith('.') ? [] : tsxFiles(join(path, f))));
  }
  return path.endsWith('.tsx') ? [path] : [];
}

export function checkPaths(paths: string[], allow = loadAllowList()): Finding[] {
  return paths.flatMap(tsxFiles).flatMap((f) => checkSource(relative(process.cwd(), f) || f, readFileSync(f, 'utf8'), allow));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = process.argv.slice(2);
  if (!paths.length) {
    console.error('usage: node scripts/check-i18n.ts <files or dirs...>');
    process.exit(2);
  }
  const found = checkPaths(paths);
  for (const f of found) console.log(`${f.file}:${f.line}  ${f.text}`);
  if (found.length) {
    console.error(`check-i18n: ${found.length} literal text(s) left — move them to lib/i18n/<module>.ts and use t()`);
    process.exit(1);
  }
  console.log('check-i18n: ok');
}
