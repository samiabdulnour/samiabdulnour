// Turns the portfolio PDF into the pictures the booklet on /portfolio/ is made of:
// one picture per page of the PDF (the PDF holds spreads, so most of them are two pages wide).
//
//   npm run booklet                      # public/portfolio/sami-abdulnour-portfolio-2026.pdf
//   npm run booklet -- path/to/other.pdf
//
// Needs `pdfinfo` and `pdftoppm` (poppler-utils). The pictures are checked in, so the
// site builds without them. After a new export, also go through src/data/portfolio.json:
// the labels and the page numbers of the projects are written by hand.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

const root = resolve(import.meta.dirname, '..');
const pdf = resolve(process.argv[2] ?? join(root, 'public/portfolio/sami-abdulnour-portfolio-2026.pdf'));
const out = join(root, 'src/assets/portfolio/2026');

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
