import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { withBase } from '../lib/paths';

export const GET: APIRoute = async ({ site }) => {
  const works = await getCollection('works');
  const stuff = await getCollection('stuff', (entry) => !entry.data.url);
  const collab = await getCollection('collab', (entry) => Boolean(entry.data.cover));

  const paths = [
    '/',
    '/portfolio/',
    '/about/',
    '/contact/',
    '/cooperation/',
    '/archive-privacy/',
    ...works.map((entry) => `/works/${entry.id}/`),
    ...stuff.map((entry) => `/${entry.id}/`),
    ...collab.map((entry) => `/cooperation/${entry.id}/`),
  ];
  const urls = paths.map((path) => `  <url><loc>${new URL(withBase(path), site).href}</loc></url>`);

  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`,
    { headers: { 'Content-Type': 'application/xml; charset=utf-8' } },
  );
};
