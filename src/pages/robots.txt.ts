import type { APIRoute } from 'astro';
import { withBase } from '../lib/paths';

// Crawlers read robots.txt only at the root of a host, so under the sub-path of a preview
// this file is not consulted. What keeps previews out is the robots meta tag in Base.astro.
export const GET: APIRoute = ({ site }) => {
  const preview = Boolean(import.meta.env.PUBLIC_PREVIEW_LABEL);
  const lines = preview
    ? ['User-agent: *', 'Disallow: /']
    : ['User-agent: *', 'Allow: /', '', `Sitemap: ${new URL(withBase('/sitemap.xml'), site).href}`];
  return new Response(`${lines.join('\n')}\n`, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
