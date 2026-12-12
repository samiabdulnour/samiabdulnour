// @ts-check
import { defineConfig } from 'astro/config';
import { satteri } from '@astrojs/markdown-satteri';

// Production runs at the root of samiabdulnour.com. Previews on GitHub Pages live
// under a sub-path, so the workflows pass SITE_URL and BASE_PATH.
const site = process.env.SITE_URL || 'https://samiabdulnour.com';
const base = process.env.BASE_PATH || '/';

export default defineConfig({
  site,
  base,
  // Old Squarespace URLs have no trailing slash (/works/parkhouse). Every page is built as
  // a folder, and it is the host that sends /works/parkhouse on to /works/parkhouse/.
  // GitHub Pages, Netlify and Cloudflare Pages do; check before the domain moves (CLAUDE.md).
  trailingSlash: 'always',
  build: {
    // GitHub Pages runs Jekyll, which drops folders starting with "_".
    assets: 'assets',
  },
  markdown: {
    // The imported text keeps its own quotes and dashes.
    processor: satteri({ features: { smartPunctuation: false } }),
  },
  vite: {
    build: {
      // Without a target the CSS minifier writes "@media (width<=60rem)", which Safari
      // before 16.4 does not read: every breakpoint would be lost there.
      cssTarget: ['chrome95', 'firefox95', 'safari14'],
    },
  },
});
