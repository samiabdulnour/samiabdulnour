import type { APIRoute } from 'astro';
import { withBase } from '../lib/paths';

// Previews stay out of search engines.
export const GET: APIRoute = ({ site }) => {
  const preview = Boolean(import.meta.env.PUBLIC_PREVIEW_LABEL);
  const lines = preview
    ? ['User-agent: *', 'Disallow: /']
    : ['User-agent: *', 'Allow: /', '', `Sitemap: ${new URL(withBase('/sitemap.xml'), site).href}`];
  return new Response(`${lines.join('\n')}\n`, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
