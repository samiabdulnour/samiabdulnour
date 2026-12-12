// The 2026 portfolio: the pictures of its pages (made by scripts/render-portfolio.mjs)
// together with what src/data/portfolio.json says about them.
import data from '../data/portfolio.json';

const files = import.meta.glob<{ default: ImageMetadata }>('../assets/portfolio/2026/sheet-*.jpg', { eager: true });
const images = Object.keys(files)
  .sort()
  .map((key) => files[key]!.default);
if (images.length !== data.sheets.length) {
  throw new Error(`The portfolio has ${images.length} pictures but ${data.sheets.length} descriptions in src/data/portfolio.json.`);
}

/** The pictures in reading order. Most are a spread, a picture that is upright is a cover on its own. */
export const sheets = images.map((image, index) => ({ image, label: data.sheets[index]! }));

// Number of the first page on every picture: a spread holds two pages, a cover on its own one.
const firsts: number[] = [];
let count = 0;
for (const image of images) {
  firsts.push(count + 1);
  count += image.width < image.height ? 1 : 2;
}

export const pageCount = count;

/** The projects, each with the page it starts on and, where there is one, its entry in the collab collection. */
export const chapters = data.chapters.map((chapter) => ({
  title: chapter.title,
  page: firsts[chapter.sheet - 1] ?? 1,
  collab: 'collab' in chapter ? chapter.collab : undefined,
}));

export const portfolio = {
  title: data.title,
  subtitle: data.subtitle,
  /** Address of the PDF, under public/. */
  pdf: data.pdf,
  flat: data.flat,
};
