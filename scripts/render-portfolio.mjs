// Turns the portfolio PDF into the pictures the booklet on /portfolio/ is made of:
// one picture per page of the PDF (the PDF holds spreads, so most of them are two pages wide).
//
//   npm run booklet                      # public/portfolio/sami-abdulnour-portfolio-2026.pdf
//   npm run booklet -- path/to/other.pdf
//
// Needs `pdfinfo`, `pdftotext` and `pdftoppm` (poppler-utils). The pictures are checked in,
// so the site builds without them. After a new export, also go through src/data/portfolio.json:
// the labels and the page numbers of the projects are written by hand.
//
// A new export goes through scripts/clean-portfolio.py first. InDesign keeps the cropped-off
// title blocks of the drawings in the file as text nobody sees, with addresses and tax numbers.
// This script stops when the text of the PDF still has that kind of thing in it. If what it
// found is printed on a page on purpose, run it again with `-- --seen`.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const pdf = resolve(args.find((arg) => !arg.startsWith('--')) ?? join(root, 'public/portfolio/sami-abdulnour-portfolio-2026.pdf'));
const out = join(root, 'src/assets/portfolio/2026');

// Czech company and tax numbers, chamber authorisations, e-mail addresses, phone numbers.
const PRIVATE = /(?:^|[^\p{L}])(?:DIČ|IČO?)\s*:|autorizace|[\w.+-]+@[\w-]+\.[\w.]+|\+420/iu;
const text = execFileSync('pdftotext', [pdf, '-'], { encoding: 'utf8', maxBuffer: 1 << 28 });
const found = [...new Set(text.split('\n').map((line) => line.trim()).filter((line) => PRIVATE.test(line)))];
if (found.length && !args.includes('--seen')) {
  console.error(`The text of ${pdf} holds ${found.length} lines that look private:`);
  for (const line of found.slice(0, 20)) console.error(`  ${line}`);
  console.error('Clean the file with scripts/clean-portfolio.py, or run again with `-- --seen` if this is meant to be public.');
  process.exit(1);
}

// Width of a two-page picture. Single pages (a cover on its own) come out half as wide.
const SPREAD_WIDTH = 3200;

const info = execFileSync('pdfinfo', ['-l', '9999', pdf], { encoding: 'utf8' });
const pages = [...info.matchAll(/^Page\s+(\d+) size:\s+([\d.]+) x ([\d.]+) pts/gm)].map((match) => ({
  number: Number(match[1]),
  width: Number(match[2]),
  height: Number(match[3]),
}));
if (!pages.length) throw new Error(`No pages found in ${pdf}`);

const pageWidth = Math.max(...pages.map((page) => page.width)) / 2;
const work = mkdtempSync(join(tmpdir(), 'booklet-'));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

for (const page of pages) {
  const single = page.width < page.height;
  const width = Math.round((SPREAD_WIDTH / 2) * (page.width / pageWidth));
  const stem = join(work, `page-${page.number}`);
  execFileSync('pdftoppm', [
    '-f', String(page.number), '-l', String(page.number), '-singlefile',
    '-scale-to-x', String(width), '-scale-to-y', '-1', '-png', pdf, stem,
  ]);
  const file = join(out, `sheet-${String(page.number).padStart(2, '0')}.jpg`);
  // No chroma subsampling: the drawings have thin coloured lines.
  const done = await sharp(`${stem}.png`).jpeg({ quality: 90, chromaSubsampling: '4:4:4', mozjpeg: true }).toFile(file);
  console.log(`${file.slice(root.length + 1)}  ${done.width}×${done.height}${single ? '  single page' : ''}  ${(done.size / 1e6).toFixed(2)} MB`);
}

rmSync(work, { recursive: true, force: true });
console.log(`${readdirSync(out).length} pictures in ${out.slice(root.length + 1)}`);
