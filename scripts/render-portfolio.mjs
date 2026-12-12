// Turns the portfolio PDF into the pictures the booklet on /portfolio/ is made of:
// one picture per page of the PDF (the PDF holds spreads, so most of them are two pages wide).
//
//   npm run booklet                      # public/portfolio/sami-abdulnour-portfolio-2026.pdf
//   npm run booklet -- path/to/other.pdf
//   npm run booklet -- --check           # only look for private text, render nothing
//
// Needs `pdfinfo`, `pdftotext` and `pdftoppm` (poppler-utils). The pictures are checked in,
// so the site builds without them. After a new export, also go through src/data/portfolio.json:
// the labels and the page numbers of the projects are written by hand.
//
// A new export goes through scripts/clean-portfolio.py first. InDesign keeps the cropped-off
// title blocks of the drawings in the file as text nobody sees, with addresses and tax numbers.
// This script stops when the text, the links or the properties of the PDF still have that kind
// of thing in them, or when the file was saved on top of an older save. If what it found is
// printed on a page on purpose, run it again with `-- --seen=3` (the number of lines it found:
// one line more and it stops again; plain `--seen` lets any number through).
//
// This is a second net, not the check. It knows the spellings in its list and no others, and it
// reads text only. The check is the list that clean-portfolio.py prints: that one does not
// depend on how a thing is written, and it also looks at pictures.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const pdf = resolve(args.find((arg) => !arg.startsWith('--')) ?? join(root, 'public/portfolio/sami-abdulnour-portfolio-2026.pdf'));
const out = join(root, 'src/assets/portfolio/2026');

// What a title block holds. Each line of text is tried against every pattern.
const PRIVATE = [
  // company number, with its label: with or without accents, with or without a colon
  /(?<![\p{L}\p{N}])(?:IČO?|ICO?)\s*[:.]?\s*\d(?:[ \u00a0]?\d){7}(?!\d)/iu,
  // tax number, with its label or bare: CZ and 8 to 10 digits; the tax numbers of other countries with their label
  /(?<![\p{L}\p{N}])(?:DIČ|DIC)\s*[:.]?\s*(?:CZ)?\s?\d{8,10}(?!\d)/iu,
  /(?<![\p{L}\p{N}])CZ\s?\d{8,10}(?!\d)/iu,
  /(?<!\p{L})(?:IČ\s?DPH|VAT|ABN|ACN|USt-?Id(?:Nr)?)\.?\s*:?\s*[A-Z]{0,3}\s?\d[\d \u00a0]{6,}/iu,
  // a label or a number alone on its line: the two cells of a table
  /^(?:DIČ|DIC|IČO|ICO|IČ)\s*:?$/u,
  /^[:.]\s*(?:CZ)?\s?\d{8,10}$/u,
  // birth number: six digits, a slash, three or four digits; and the words that stand before a birth date
  /(?<!\d)\d{6}\s?\/\s?\d{3,4}(?!\d)/u,
  /(?<!\p{L})(?:nar\.|narozen\p{L}*|rodné číslo|rodne cislo|r\.\s?č\.|date of birth|born)(?!\p{L})/iu,
  // the chambers of architects and of engineers and their authorisations
  /(?<!\p{L})(?:ČKA|CKA|ČKAIT|CKAIT)(?!\p{L})/u,
  /autoriz|(?<!\p{L})aut\.\s*(?:arch\.|ing\.)?\s*č\./iu,
  // a person: an academic title before a name or after it
  /(?<!\p{L})(?:Ing\.(?:\s?arch\.)?|Mgr\.|MgA\.|Bc\.|akad\.\s?arch\.|doc\.|prof\.|JUDr\.|MUDr\.|RNDr\.|PhDr\.)\s+\p{Lu}\p{Ll}+/u,
  /,\s?(?:Ph\.\s?D\.|CSc\.|DiS\.)/u,
  // the labels of the fields of a title block
  /(?<!\p{L})(?:zodpovědný projektant|hlavní projektant|vypracoval|kontroloval|kreslil|investor|stavebník|objednatel|číslo zakázky|č\.\s?zakázky|paré)(?!\p{L})/iu,
  // e-mail addresses, also written with "(at)", "zavináč" or "AT ... DOT"; a letter after the sign, so that "ø10@150" passes
  /[\w.+-]+@\p{L}[\w-]+/u,
  /[\w.+-]+\s?[([]\s?at\s?[)\]]\s?[\w-]+\.\w/iu,
  /zavin[aá][cč]|\w\s+AT\s+[\w-]+\s+DOT\s+\w/u,
  // phone numbers: the Czech prefix, or nine digits in three groups that start like a Czech number
  /\+\s?420|(?<!\d)00\s?420(?!\d)|(?<!\d)420[ \u00a0]\d{3}[ \u00a0]\d{3}[ \u00a0]\d{3}(?!\d)/u,
  /(?<![\d.,])(?<!\d[ \u00a0])[2-7]\d{2}[ \u00a0]\d{3}[ \u00a0]\d{3}(?![ \u00a0]?\d)(?![.,]\d)/u,
  // the same nine digits in four groups, as mobile numbers are written, or with dashes or dots;
  // any number after the word for a phone; the prefix of another country
  /(?<![\d.,])(?<!\d[ \u00a0])[67]\d{2}[ \u00a0]\d{2}[ \u00a0]\d{2}[ \u00a0]\d{2}(?![ \u00a0]?\d)(?![.,]\d)/u,
  /(?<![\d.,-])[2-7]\d{2}[-.]\d{3}[-.]\d{3}(?![\d.,-])/u,
  /(?<!\p{L})(?:tel|mob|gsm|telefon|mobil|phone)\.?\s?:?\s?\(?\+?\d[\d \u00a0()./-]{7,}/iu,
  /(?<![\d,.])\(?\+\d{1,3}\)?[ \u00a0]?\d[\d \u00a0]{7,}/u,
  // a bank account: the Czech form, an IBAN, the words before it; a data box
  /(?<!\d)(?:\d{1,6}-)?\d{6,10}\/\d{4}(?!\d)|(?<!\p{L})IBAN(?!\p{L})|(?<!\p{L})č\.\s?ú\.|číslo účtu|datov[áa] schr[áa]nk/iu,
  // a company with its legal form
  /(?<!\p{L})(?:spol\.\s?s\s?r\.\s?o\.|s\.\s?r\.\s?o\.|a\.\s?s\.|v\.\s?o\.\s?s\.|k\.\s?s\.|sro|(?:Pty\.?\s?)?Ltd\.?|GmbH)(?!\p{L})/iu,
  // a postcode with its town, with or without the space, and the word for it
  /(?<!\d[ \u00a0]?)\d{3}[ \u00a0]\d{2}[ \u00a0]+\p{Lu}\p{Ll}/u,
  /(?<!\d)[1-7]\d{4}[ \u00a0]+\p{Lu}\p{Ll}{2,}|(?<!\p{L})PSČ(?!\p{L})/u,
  // a street with the two house numbers Czech addresses have, then the town
  /\p{Lu}\p{Ll}+\s\d{1,4}\/\d{1,4}\p{Ll}?,\s?\p{Lu}\p{Ll}+/u,
  // a folder of a user, as programs write it into the properties of a file
  /\/Users\/|\/home\/|\\Users\\|file:\/\/|Macintosh HD|:Users:|(?<![\w.])~\/\w/u,
  // a web address: a title block has the one of the office (the last pattern: `WEB` below counts on that)
  /(?:https?:\/\/|www\.)[\w-]+\.\w/iu,
];
const WEB = PRIVATE.at(-1);

// The text as a reader gets it, the text of a wide area around every page (a search also finds
// what lies outside the page), the properties of the file, and where its links lead.
const AROUND = ['-x', '-5000', '-y', '-5000', '-W', '15000', '-H', '15000'];
const run = (tool, ...rest) => execFileSync(tool, rest, { encoding: 'utf8', maxBuffer: 1 << 28 });
const text = [
  run('pdftotext', pdf, '-'),
  run('pdftotext', ...AROUND, pdf, '-'),
  run('pdftotext', '-layout', ...AROUND, pdf, '-'),
  run('pdfinfo', pdf),
  run('pdfinfo', '-meta', pdf),
].join('\n');
const links = [run('pdfinfo', '-url', pdf), run('pdfinfo', '-dests', pdf)].join('\n');
const unique = (lines) => [...new Set(lines.split('\n').map((line) => line.trim()))];
// The properties name their fields with web addresses (xmlns:dc="http://purl.org/..."): those are nobody's.
const plain = (line) => line.replace(/\bxmlns:[\w-]+\s*=\s*(?:"[^"]*"|'[^']*')/g, '');
// A link to a web address is there to be clicked: in the list of links only the rest counts.
const found = [
  ...unique(text).filter((line) => PRIVATE.some((pattern) => pattern.test(plain(line)))),
  ...unique(links).filter((line) => PRIVATE.some((pattern) => pattern !== WEB && pattern.test(line))),
];
// `--seen` lets the lines through that were found; `--seen=3` lets three through and no more.
const seen = args.find((arg) => /^--seen(=\d+)?$/.test(arg));
const allowed = seen ? Number(seen.split('=')[1] ?? Infinity) : 0;
if (found.length > allowed) {
  console.error(`The text, the links and the properties of ${pdf} hold ${found.length} lines that look private` + (seen ? `, more than the ${allowed} you have seen:` : ':'));
  for (const line of found.slice(0, 20)) console.error(`  ${line}`);
  console.error(`Clean the file with scripts/clean-portfolio.py, or run again with \`-- --seen=${found.length}\` if this is meant to be public.`);
  process.exit(1);
}
if (found.length) {
  console.log(`${found.length} lines that look private were let through with ${seen}:`);
  for (const line of found) console.log(`  ${line}`);
}

// A PDF can be saved by adding the changes at its end. What the file held before then stays in
// its bytes, also what the cleaner took out, and no tool above reads it. A file made for reading
// over the web (linearized) ends twice by design.
const bytes = readFileSync(pdf, 'latin1');
const saves = (bytes.match(/startxref\s+\d+\s+%%EOF/g) ?? []).length - (/\/Linearized\s+1\b/.test(bytes.slice(0, 2048)) ? 1 : 0);
if (saves > 1) {
  console.error(`${pdf} was saved ${saves} times, each time on top of the last: what an earlier save held is still in its bytes.`);
  console.error('Run it through scripts/clean-portfolio.py, which writes it in one piece.');
  process.exit(1);
}
if (args.includes('--check')) {
  console.log(`Nothing ${found.length ? 'else ' : ''}that looks private in the text, the links and the properties of ${pdf}`);
  process.exit(0);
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
