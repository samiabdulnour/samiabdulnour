import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

// All entries are written by scripts/import-squarespace.mjs from the old site.
// Text is kept as it was. Unknown values stay empty.

const project = ({ image }: { image: () => z.ZodType<ImageMetadata> }) =>
  z.object({
    /** Short name, used on tiles and in the browser tab. */
    title: z.string(),
    /** Heading as written on the page. Line breaks are kept. */
    heading: z.string().optional(),
    kicker: z.string().optional(),
    subheading: z.string().optional(),
    subtitle: z.string().optional(),
    year: z.number().int().optional(),
    order: z.number().int(),
    theme: z.enum(['white', 'black']).default('white'),
    cover: image(),
    images: z.array(z.object({ src: image(), alt: z.string() })).default([]),
    video: z
      .object({
        /** Paths in public/, without the base path. */
        src: z.string(),
        preview: z.string(),
        aspect: z.number(),
        duration: z.number(),
      })
      .optional(),
    /** Set when the tile leaves the site instead of opening a page. */
    url: z.url().optional(),
    oldUrl: z.string().optional(),
  });

// School projects, /works/<slug>/.
const works = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/works' }),
  schema: project,
});

// "Other stuff", /<slug>/.
const stuff = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/stuff' }),
  schema: project,
});

// Work done at Roman Brychta Architekti. Every entry links to the studio's own project page.
const collab = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/collab' }),
  schema: ({ image }) =>
    z.object({
      title: z.string(),
      url: z.url(),
      /** Position in the tile row on the home page. */
      order: z.number().int(),
      /** Position in the list at /cooperation/. Missing for work that was not listed there. */
      listOrder: z.number().int().optional(),
      image: image(),
      cover: image().optional(),
      oldUrl: z.string().optional(),
    }),
});

// Long-form pages.
const pages = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/pages' }),
  schema: z.object({
    title: z.string(),
    heading: z.string().optional(),
    oldUrl: z.string().optional(),
  }),
});

export const collections = { works, stuff, collab, pages };
