// Copies the parts of pdfjs-dist that the browser loads by URL into public/pdfjs (git-ignored), so they are served from
// our own address and always match the installed version. Run by `npm run dev` and `npm run build`.
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const lib = join(root, 'node_modules', 'pdfjs-dist');

export function copyPdfjs(to = join(root, 'public', 'pdfjs')): void {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(join(to, 'wasm'), { recursive: true });
  cpSync(join(lib, 'LICENSE'), join(to, 'LICENSE'));
  cpSync(join(lib, 'legacy', 'build', 'pdf.worker.min.mjs'), join(to, 'pdf.worker.min.mjs'));
  // Fonts a PDF may name without including (Helvetica, Times…).
  cpSync(join(lib, 'standard_fonts'), join(to, 'standard_fonts'), { recursive: true });
  // Character maps for Asian-language PDFs that name one without including it; without them the text is blank.
  cpSync(join(lib, 'cmaps'), join(to, 'cmaps'), { recursive: true });
  // Plain-JavaScript decoders for scanned pages (JPEG 2000, JBIG2); the .wasm ones would need a looser CSP.
  for (const f of readdirSync(join(lib, 'wasm'))) {
    if (f.endsWith('_nowasm_fallback.js') || /^LICENSE_(PDFJS_)?(OPENJPEG|JBIG2)$/.test(f)) cpSync(join(lib, 'wasm', f), join(to, 'wasm', f));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) copyPdfjs();
