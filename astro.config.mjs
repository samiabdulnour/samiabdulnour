// @ts-check
import { defineConfig } from 'astro/config';

// Production runs at the root of samiabdulnour.com. Previews on GitHub Pages live
// under a sub-path, so the workflows pass SITE_URL and BASE_PATH.
const site = process.env.SITE_URL || 'https://samiabdulnour.com';
const base = process.env.BASE_PATH || '/';

export default defineConfig({
  site,
  base,
  // Old Squarespace URLs have no trailing slash (/works/parkhouse). Static hosts
  // redirect those to the folder, so every old link keeps working.
  trailingSlash: 'always',
  build: {
    // GitHub Pages runs Jekyll, which drops folders starting with "_".
    assets: 'assets',
  },
});
