// One-off migration from the Squarespace site at samiabdulnour.com.
//
//   npm run import              parse scripts/data/squarespace/*.html, write content, fetch missing images
//   npm run import -- --fetch   download the pages again first (while the old site is still online)
//   npm run import -- --dump    print the parsed blocks of every page and stop
//   npm run import -- --videos  also fetch the two films into public/media (needs ffmpeg)
//
// The old site is read-only for us. Text is imported as it is, nothing is rewritten.
// The Squarespace image CDN never serves more than 2500 px of width, so that is
// the largest size we can get. Larger originals have to come from Sami's own files.

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parse } from 'node-html-parser';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = path.join(ROOT, 'scripts/data/squarespace');
const CONTENT = path.join(ROOT, 'src/content');
const ASSETS = path.join(ROOT, 'src/assets');
const ORIGIN = 'https://samiabdulnour.com';
const args = new Set(process.argv.slice(2));

const PAGES = [
  'home',
  'about',
  'contact',
  'works',
  'works/severografia',
  'works/embassy-in-ethiopia',
  'works/mayer-factory',
  'works/fisherman-bridge',
  'works/ostravica',
  'works/parkhouse',
  'works/digital-malevich',
  'works/rothko-homage',
  'works/models',
  'cooperation',
  'cooperation/studentske-bydlen-campus-hk',
  'cooperation/library-of-breclav',
  'cooperation/reconstruction-of-the-polyclinic-pod-marjnkou',
  'cooperation/funeral-hall-tynec-nad-sazavou',
  'cooperation/breweryterraces',
  'digital-reconstruction',
  'advanced-lighting-anomalia',
  'archive-privacy',
];

const rawFile = (page) => path.join(RAW, `${page.replaceAll('/', '__')}.html`);

// ---------------------------------------------------------------- fetching

async function fetchPages() {
  await fs.mkdir(RAW, { recursive: true });
  // The two collections also come as JSON, with the titles, covers and order of their items.
  for (const collection of ['works', 'cooperation']) {
    const res = await fetch(`${ORIGIN}/${collection}?format=json`);
    if (!res.ok) throw new Error(`${collection}.json: HTTP ${res.status}`);
    await fs.writeFile(path.join(RAW, `${collection}.json`), await res.text());
  }
  for (const page of PAGES) {
    const res = await fetch(`${ORIGIN}/${page}`);
    if (!res.ok) throw new Error(`${page}: HTTP ${res.status}`);
    await fs.writeFile(rawFile(page), await res.text());
    console.log('fetched', page);
  }
}

// ---------------------------------------------------------------- parsing

const clean = (s) =>
  s
    .replace(/[⁠​﻿]/g, '') // word joiners Squarespace leaves in ranges like "2015 –⁠ 2021"
    .replace(/ /g, ' ')
    .replace(/[ \t]+/g, ' ');

const escapeMd = (s) => s.replace(/([\\*_`\[\]])/g, '\\$1');

/** Inline HTML of a text element to Markdown. */
function inlineMd(node) {
  let out = '';
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      out += escapeMd(clean(child.text));
      continue;
    }
    const tag = child.rawTagName?.toLowerCase();
    const inner = inlineMd(child);
    if (tag === 'br') out += '\n';
    else if (!inner.trim()) out += inner;
    else if (tag === 'em' || tag === 'i') out += wrap(inner, '*');
    else if (tag === 'strong' || tag === 'b') out += wrap(inner, '**');
    else if (tag === 'a') out += `[${inner.trim()}](${child.getAttribute('href')})`;
    else out += inner;
  }
  return out;
}

/** Keep leading and trailing spaces outside the emphasis markers. */
function wrap(inner, mark) {
  const [, lead, body, trail] = inner.match(/^(\s*)([\s\S]*?)(\s*)$/);
  return `${lead}${mark}${body}${mark}${trail}`;
}

function imageOf(img, link) {
  const src = img.getAttribute('data-src') || img.getAttribute('data-image') || img.getAttribute('src');
  if (!src) return null;
  const [w, h] = (img.getAttribute('data-image-dimensions') || '').split('x').map(Number);
  return {
    type: 'image',
    src: src.split('?')[0],
    alt: clean(img.getAttribute('alt') || '').trim(),
    width: w || undefined,
    height: h || undefined,
    href: link || undefined,
  };
}

function parsePage(html) {
  const root = parse(html, { comment: false });
  const main = root.querySelector('main');
  const meta = (name) => root.querySelector(`meta[name="${name}"]`)?.getAttribute('content') || '';
  const page = {
    title: clean(root.querySelector('title')?.text || '').trim(),
    description: meta('description'),
    sections: [],
  };

  for (const section of main.querySelectorAll('section')) {
    // Only real page sections: skips the wrapper around them and the prev/next links.
    if (!(section.getAttribute('class') || '').includes('page-section')) continue;
    const parts = [];
    const seen = new Set();

    for (const block of section.querySelectorAll('.sqs-block')) {
      const cls = block.getAttribute('class') || '';
      if (cls.includes('sqs-block-html')) {
        for (const el of block.querySelector('.sqs-html-content')?.childNodes || []) {
          const tag = el.rawTagName?.toLowerCase();
          if (!tag) continue;
          if (tag === 'pre') {
            // The privacy policy is Markdown source shown in a code block.
            parts.push({ type: 'code', text: (el.querySelector('code') ?? el).text.replace(/^<code[^>]*>|<\/code>$/g, '') });
            continue;
          }
          if (tag === 'ul' || tag === 'ol') {
            const items = el.querySelectorAll('li').map((li) => inlineMd(li).trim());
            parts.push({ type: 'list', items });
            continue;
          }
          const md = inlineMd(el).trim();
          if (md) parts.push({ type: tag, md });
        }
      } else if (cls.includes('sqs-block-image')) {
        const img = block.querySelector('img');
        const image = img && imageOf(img, block.querySelector('a')?.getAttribute('href'));
        if (image) parts.push(image);
      } else if (cls.includes('sqs-block-video')) {
        const config = block.querySelector('[data-config-video]')?.getAttribute('data-config-video');
        if (config) parts.push({ type: 'video', ...JSON.parse(config) });
      } else if (cls.includes('sqs-block-marquee')) {
        const el = block.querySelector('.Marquee');
        parts.push({
          type: 'marquee',
          items: JSON.parse(el.getAttribute('data-marquee-items')).map((item) => item.text),
          href: el.getAttribute('data-link-to') || undefined,
        });
      } else if (cls.includes('sqs-block-button')) {
        const a = block.querySelector('a, button');
        parts.push({ type: 'button', text: clean(a?.text || '').trim(), href: a?.getAttribute('href') || undefined });
      } else {
        parts.push({ type: 'unknown', cls: cls.split(/\s+/).filter((c) => c.startsWith('sqs-block-')).join(' ') });
      }
    }

    // Gallery sections and portfolio grids keep their images outside of blocks.
    for (const img of section.querySelectorAll('img')) {
      if (img.closest('.sqs-block') || img.closest('noscript')) continue;
      const image = imageOf(img, img.closest('a')?.getAttribute('href'));
      if (!image || seen.has(image.src)) continue;
      seen.add(image.src);
      const title = img.closest('a')?.querySelector('h3, h1')?.text;
      parts.push({ ...image, type: 'gallery-image', title: title ? clean(title).trim() : undefined });
    }

    // Background videos sit on the section itself.
    const bg = section.querySelector('.section-background [data-config-video]');
    if (bg) parts.push({ type: 'background-video', ...JSON.parse(bg.getAttribute('data-config-video')) });

    // The hover list of the Cooperation page.
    for (const a of section.querySelectorAll('.portfolio-hover-items-list a, a.portfolio-hover-item')) {
      parts.push({ type: 'list-link', href: a.getAttribute('href'), title: clean(a.text).trim() });
    }

    page.sections.push({ theme: section.getAttribute('data-section-theme') || '', parts });
  }
  return page;
}

// ---------------------------------------------------------------- main

if (args.has('--fetch')) await fetchPages();

const parsed = {};
for (const page of PAGES) parsed[page] = parsePage(await fs.readFile(rawFile(page), 'utf8'));

if (args.has('--dump')) {
  for (const [page, data] of Object.entries(parsed)) {
    console.log(`\n######## ${page}  |  ${data.title}  |  ${data.description}`);
    for (const section of data.sections) {
      console.log(`-- section (${section.theme})`);
      for (const part of section.parts) {
        const { type, ...rest } = part;
        const text = JSON.stringify(rest);
        console.log(`   ${type.padEnd(14)} ${text.length > 400 ? `${text.slice(0, 400)}… [${text.length}]` : text}`);
      }
    }
  }
  process.exit(0);
}

// ---------------------------------------------------------------- writing

const flat = (page) => parsed[page].sections.flatMap((section) => section.parts);
const stripEm = (md) => md.replace(/\*/g, '').trim();
const lines = (md) => md.split('\n').map((line) => line.trim()).filter(Boolean);

/** A text part to Markdown paragraphs. Single line breaks stay as hard breaks. */
const paragraphs = (md) =>
  md
    .split(/\n{2,}/)
    .map((para) => lines(para).join('\\\n'))
    .filter(Boolean);

const slugify = (name) =>
  decodeURIComponent(name.replaceAll('+', ' '))
    .replace(/\.[a-z0-9]+$/i, '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
let downloaded = 0;

/** Download an image once. Returns its path relative to the repo root. */
async function download(url, dir, base) {
  const folder = path.join(ASSETS, dir);
  await fs.mkdir(folder, { recursive: true });
  const existing = (await fs.readdir(folder)).find((file) => file.replace(/\.[a-z]+$/, '') === base);
  if (existing) return path.join('src/assets', dir, existing);
  // Without this Accept header the CDN answers with a re-encoded WebP.
  const res = await fetch(`${url}?format=2500w`, { headers: { Accept: 'image/jpeg,image/png' } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const ext = EXT[res.headers.get('content-type')?.split(';')[0]];
  if (!ext) throw new Error(`${url}: unexpected type ${res.headers.get('content-type')}`);
  let data = Buffer.from(await res.arrayBuffer());
  let name = `${base}.${ext}`;
  // Renders saved as PNG weigh 3 to 6 MB each. Without transparency they lose nothing as JPEG.
  if (ext === 'png' && (await sharp(data).stats()).isOpaque) {
    data = await sharp(data).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    name = `${base}.jpg`;
  }
  await fs.writeFile(path.join(folder, name), data);
  downloaded += 1;
  return path.join('src/assets', dir, name);
}

/** Path of an asset as seen from a content file in src/content/<collection>/. */
const fromContent = (repoPath) => `../../${repoPath.replace(/^src\//, '')}`;

function yaml(value, indent = 0) {
  const pad = '  '.repeat(indent);
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        const body = yaml(item, indent + 1).trimStart();
        return `${pad}- ${body}`;
      })
      .join('\n');
  }
  if (value && typeof value === 'object') {
    return Object.entries(value)
      .filter(([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0))
      .map(([key, v]) =>
        typeof v === 'object' ? `${pad}${key}:\n${yaml(v, indent + 1)}` : `${pad}${key}: ${JSON.stringify(v)}`,
      )
      .join('\n');
  }
  return `${pad}${JSON.stringify(value)}`;
}

async function writeEntry(collection, slug, data, body = '') {
  const dir = path.join(CONTENT, collection);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${slug}.md`), `---\n${yaml(data)}\n---\n${body ? `\n${body}\n` : ''}`);
}

// Films, by their id on the Squarespace video CDN. They are served as HLS streams only.
// `encode` re-compresses (the Malevich stream is 130 MB, over GitHub's 100 MB file limit),
// without it the stream is copied as it is. `loop` is the cut used for the silent preview.
const VIDEOS = {
  'ea270577-6725-4540-b812-7e2f30d9dbbd': { name: 'digital-malevich', encode: ['-vf', 'fps=30', '-crf', '24'], loop: [150, 14] },
  '94ebf407-30a8-4233-9dec-740f0ddcfc1b': { name: 'horizont', loop: [20, 30] },
};

async function importVideo(video) {
  const { name, encode, loop } = VIDEOS[video.systemDataId];
  const dir = path.join(ROOT, 'public/media');
  const full = path.join(dir, `${name}.mp4`);
  const preview = path.join(dir, `${name}-loop.mp4`);
  await fs.mkdir(dir, { recursive: true });
  const exists = (file) => fs.access(file).then(() => true, () => false);
  const ffmpeg = (...options) => promisify(execFile)('ffmpeg', ['-v', 'error', '-y', ...options]);
  const x264 = ['-c:v', 'libx264', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];

  if (!(await exists(full))) {
    // The master playlist lists one stream per size, with links that expire. Take the largest.
    const playlist = await (await fetch(video.alexandriaUrl.replace('{variant}', 'playlist.m3u8'))).text();
    const streams = [...playlist.matchAll(/RESOLUTION=(\d+)x\d+.*\n(\S+)/g)].sort((a, b) => b[1] - a[1]);
    const codec = encode ? ['-an', ...x264, ...encode] : ['-c', 'copy', '-movflags', '+faststart'];
    await ffmpeg('-i', streams[0][2], ...codec, full);
    console.log('video', name);
  }
  if (!(await exists(preview))) {
    const [start, length] = loop;
    await ffmpeg('-ss', start, '-t', length, '-i', full, '-an', '-vf', 'fps=24,scale=960:-2', ...x264, '-crf', '28', preview);
  }
}

/** A project page (school project or "other stuff") to a content entry. */
async function importProject(collection, page, slug, extra) {
  const parts = flat(page);
  const used = new Set();
  const take = (test) => {
    const part = parts.find((p) => !used.has(p) && test(p));
    if (part) used.add(part);
    return part;
  };

  const kicker = take((p) => p.type === 'h4' && /project/i.test(p.md));
  const year = take((p) => p.type === 'h4' && /^\*?\d{4}\*?$/.test(p.md));
  const heading = take((p) => p.type === 'h2');
  const subheading = take((p) => p.type === 'h4');
  // A short line right after the heading, without a full stop, is the subtitle.
  const next = parts[parts.indexOf(heading) + 1];
  const nextText = parts.slice(parts.indexOf(heading) + 1).find((p) => p.type === 'p');
  const candidate = next?.type === 'p' ? next : parts.indexOf(heading) === parts.findLastIndex((p) => p.type === 'h2' || p.type === 'h4') ? nextText : undefined;
  const subtitle = candidate && stripEm(candidate.md).length < 120 && !/[.!?]$/.test(stripEm(candidate.md)) ? candidate : undefined;
  if (subtitle) used.add(subtitle);

  const body = parts
    .filter((p) => !used.has(p) && (p.type === 'p' || p.type === 'list'))
    .flatMap((p) => (p.type === 'list' ? [p.items.map((item) => `- ${item}`).join('\n')] : paragraphs(p.md)))
    .join('\n\n');

  const images = [];
  const seen = new Set();
  for (const part of parts) {
    if ((part.type !== 'gallery-image' && part.type !== 'image') || seen.has(part.src)) continue;
    seen.add(part.src);
    const n = String(images.length + 1).padStart(2, '0');
    const file = await download(part.src, `${collection}/${slug}`, `${n}-${slugify(part.src.split('/').pop())}`);
    // File names used as alt text on the old site are not descriptions.
    const alt = /\.(jpe?g|png|webp)$/i.test(part.alt) ? '' : part.alt;
    images.push({ src: fromContent(file), alt });
  }

  const video = parts.find((p) => p.type === 'video');
  const videoName = video && VIDEOS[video.systemDataId].name;
  if (video && args.has('--videos')) await importVideo(video);
  const theme = parsed[page].sections.some((section) => section.theme.startsWith('black')) ? 'black' : 'white';

  await writeEntry(
    collection,
    slug,
    {
      ...extra,
      heading: heading ? lines(stripEm(heading.md)).join('\n') : extra.title,
      kicker: kicker && stripEm(kicker.md),
      subheading: subheading && stripEm(subheading.md),
      subtitle: subtitle && stripEm(subtitle.md),
      year: year && Number(stripEm(year.md)),
      theme,
      images,
      video: videoName && {
        src: `/media/${videoName}.mp4`,
        preview: `/media/${videoName}-loop.mp4`,
        aspect: Math.round(video.aspectRatio * 1000) / 1000,
        duration: Math.round(video.durationSeconds),
      },
      oldUrl: `/${page}`,
    },
    body,
  );
}

// --- school projects (/works/<slug>)
const worksJson = JSON.parse(await fs.readFile(path.join(RAW, 'works.json'), 'utf8'));
for (const [index, item] of worksJson.items.entries()) {
  const slug = item.urlId;
  const cover = await download(item.assetUrl, `works/${slug}`, 'cover');
  await importProject('works', `works/${slug}`, slug, { title: item.title, order: index + 1, cover: fromContent(cover) });
}

// --- home page (the old "Works" page): headings, marquees, the two tile rows
const home = parsed.works.sections;
const homeParts = flat('works');
const tiles = (from) => home[from].parts.filter((p) => p.type === 'gallery-image');
const marquees = homeParts.filter((p) => p.type === 'marquee');
const headings = homeParts.filter((p) => p.type === 'h4').map((p) => lines(p.md));

// --- collaboration with Roman Brychta Architekti (tiles on home, list on /cooperation)
const coopJson = JSON.parse(await fs.readFile(path.join(RAW, 'cooperation.json'), 'utf8'));
const coopByUrl = new Map();
for (const item of coopJson.items) {
  const link = flat(`cooperation/${item.urlId}`).find((p) => p.type === 'image' && p.href)?.href;
  coopByUrl.set(link, item);
}
// The sixth tile has no page on the old site and no English name there.
// The title is a translation of the project name on brychtaarchitekti.cz.
const EXTRA_COLLAB = {
  'https://brychtaarchitekti.cz/projekt/sportovni-hala-pro-drahovou-cyklistiku-a-atletiku/': {
    slug: 'sports-hall',
    title: 'Sports hall for track cycling and athletics',
  },
};
for (const [index, tile] of tiles(1).entries()) {
  const item = coopByUrl.get(tile.href);
  const slug = item?.urlId ?? EXTRA_COLLAB[tile.href].slug;
  const image = await download(tile.src, `collab/${slug}`, 'tile');
  const cover = item && (await download(item.assetUrl, `collab/${slug}`, 'cover'));
  await writeEntry('collab', slug, {
    title: item?.title ?? EXTRA_COLLAB[tile.href].title,
    url: tile.href,
    order: index + 1,
    listOrder: item ? coopJson.items.indexOf(item) + 1 : undefined,
    image: fromContent(image),
    cover: cover ? fromContent(cover) : undefined,
    oldUrl: item ? item.fullUrl : undefined,
  });
}

// --- other stuff (last tile row of the home page)
const STUFF_TITLES = { 'https://myblunders.com': { slug: 'my-blunders', title: 'myblunders.com' } };
for (const [index, tile] of tiles(home.length - 1).entries()) {
  const external = /^https?:/.test(tile.href);
  const slug = external ? STUFF_TITLES[tile.href].slug : tile.href.replace(/^\//, '');
  const cover = await download(tile.src, `stuff/${slug}`, 'cover');
  if (external) {
    await writeEntry('stuff', slug, { title: STUFF_TITLES[tile.href].title, order: index + 1, cover: fromContent(cover), url: tile.href, images: [] });
  } else {
    const title = parsed[slug].title.replace(/\s+—\s+SAMÍ$/, '');
    await importProject('stuff', slug, slug, { title, order: index + 1, cover: fromContent(cover) });
  }
}

await fs.mkdir(path.join(ROOT, 'src/data'), { recursive: true });
const writeData = (name, data) => fs.writeFile(path.join(ROOT, 'src/data', name), `${JSON.stringify(data, null, 2)}\n`);

await writeData('home.json', {
  collaboration: headings[0],
  school: headings[1],
  other: headings[2],
  marquees: marquees.map(({ items, href }) => ({ items, href })),
  // The old splash page at /home: a wall of the name, a smiley and a film in the background.
  splash: flat('home').find((p) => p.type === 'marquee')?.items,
});

// --- about: every paragraph is one entry, capital lines are its title
const about = flat('about').filter((p) => p.type === 'p');
const PERIOD = /,?\s*((?:[A-Z]+ )?\d{4}(?:\s*[–—-]\s*(?:(?:[A-Z]+ )?\d{4}|PRESENT))?)$/;
await writeData('about.json', {
  intro: lines(about[0].md),
  entries: about.slice(1).map((p) => {
    const link = p.md.match(/\[([^\]]+)\]\(([^)]+)\)/);
    const all = lines(p.md.replace(/\[[^\]]+\]\([^)]+\)/, ''));
    const caps = all.filter((line) => line === line.toUpperCase());
    const full = caps.join(' ').replace(/\s+/g, ' ').replace(/,$/, '');
    const period = full.match(PERIOD)?.[1];
    return {
      title: period ? full.replace(PERIOD, '') : full,
      period,
      text: all.filter((line) => line !== line.toUpperCase()).join(' '),
      link: link ? { label: link[1], href: link[2] } : undefined,
    };
  }),
});

// --- contact
const contact = lines(flat('contact').find((p) => p.type === 'p').md);
await writeData('contact.json', { email: contact[0], phone: contact[1] });

// --- privacy policy of the app, linked from the App Store: the URL has to stay
const policy = flat('archive-privacy').find((p) => p.type === 'code').text.trim();
await writeEntry(
  'pages',
  'archive-privacy',
  {
    title: parsed['archive-privacy'].title.replace(/\s+—\s+SAMÍ$/, ''),
    heading: policy.match(/^# (.*)/)?.[1],
    oldUrl: '/archive-privacy',
  },
  policy.replace(/^# .*\n+/, ''),
);

console.log(`content written, ${downloaded} image(s) downloaded`);
