# samiabdulnour.com

Portfolio of **Samí Abdulnour**, architect (also iOS apps, visualisation, 3D reconstruction, digital art). It replaces the Squarespace site at samiabdulnour.com (samisami.cz redirects there). Sami owns the repo and makes the design and content decisions. Ask him when a fact is missing; never invent project facts, dates or credits.

**No `README.md` in the root.** `samiabdulnour/samiabdulnour` is GitHub's profile repo: a root README would show up on Sami's public profile. Project notes live in this file.

## Direction

"Creative solutions for everything": the site should show range, not only architecture. It should feel funky and interactive (Sami likes fal.ai: boxed nav tiles, chips with colour dots, pixel graphics, heavy tight headlines, flat bright colour). Keep the identity of the old site: red `#ff4747`, mint `#47ffb9`, yellow `#fdff93`, black and white, a heavy grotesque with a typewriter mono, running bands with thick black rules, the 3×3 mark and the `:)`.

The first version carries the old site's content over as it was. New content comes after.

## Stack

- **Astro** (pinned), static output, TypeScript strict. Node 24 (`.node-version`).
- Content collections in `src/content/` with zod schemas (`src/content.config.ts`).
- `astro:assets` `<Image>` for all pictures. Never ship raw originals.
- Plain CSS with custom properties (`src/styles/tokens.css`, `base.css`), scoped styles in components. No CSS or UI framework.
- Fonts are self-hosted through Fontsource: Bricolage Grotesque (variable, width axis) and IBM Plex Mono. The old fonts (Host, RL Zetka) are licensed to Squarespace only.
- Interaction is vanilla TypeScript in `src/scripts/`. Pages swap through Astro's `ClientRouter`, so every feature is started by `start()` in `site.ts` and cleans up on `astro:before-swap`. The first page starts as soon as the document is parsed, not on `astro:page-load`, which waits for every picture. Everything must work without JavaScript and respect `prefers-reduced-motion`.
- **Anything that moves by itself can be stopped.** The button in the footer sets `html.is-still` and fires `site:motion` on `document`; bands, the hero and the films obey it. New moving parts have to as well.
- **Previews: GitHub Pages.** `main` deploys to `https://samiabdulnour.github.io/samiabdulnour/`, every pull request to `.../pr-preview/pr-<n>/` (`.github/workflows/preview-*.yml`, branch `gh-pages`). The build reads `SITE_URL`, `BASE_PATH` and `PUBLIC_PREVIEW_LABEL`, so **every internal link goes through `withBase()`** from `src/lib/paths.ts`. Previews get `noindex`.
- **Production host: not decided.** The domain still points at Squarespace. Before the DNS moves, check on the new host that an old address without the slash still arrives: `curl -I https://<host>/archive-privacy` has to answer 200 or a redirect to `/archive-privacy/`. The build only makes folders; the host adds the slash (GitHub Pages, Netlify and Cloudflare Pages do, S3 behind CloudFront does not without a rewrite).

## Layout

```
src/
  content/
    works/     # school projects        -> /works/<slug>/
    stuff/     # "other stuff"          -> /<slug>/ (or an outside link when `url` is set)
    collab/    # Roman Brychta Architekti -> /cooperation/<slug>/, each links to the studio's page
    pages/     # long-form pages (privacy policy of the Archi.vé app)
  data/        # home.json, about.json, contact.json, portfolio.json (the booklet: chapters and a description of every spread)
  assets/      # pictures, one folder per entry; portfolio/2026/ holds the spreads of the PDF portfolio as pictures
  components/  # Hero, Tile, Marquee, Gallery, ProjectPage, Pager, Booklet, ...
  layouts/Base.astro
  pages/       # routes
  scripts/     # architecton.ts (hero), site.ts (shared interaction), lightbox.ts, booklet.ts (page-turn viewer)
  styles/
public/media/  # films (mp4) and their short silent loops for the tiles
public/favicon.svg  # the mark; favicon.ico and apple-touch-icon.png are made from it (redo them if the mark changes)
public/portfolio/  # the PDF portfolio, linked from /portfolio/: the export with its hidden text taken out
scripts/import-squarespace.mjs   # one-off migration from the old site
scripts/render-portfolio.mjs     # turns the PDF portfolio into the pictures the booklet shows
scripts/clean-portfolio.py       # takes the text that is not painted on a page out of a PDF export
scripts/data/squarespace/        # raw pages of the old site, as fetched
```

## Commands

```
npm run dev        # dev server
npm run build      # must pass before every commit
npx astro check    # type check, must pass too
npm run import     # rebuild content from scripts/data (add -- --fetch to download again, -- --videos for the films)
npm run booklet    # render the PDF portfolio into src/assets/portfolio/2026 (needs poppler: pdfinfo, pdftotext, pdftoppm; add -- other.pdf for another file)
python3 scripts/clean-portfolio.py export.pdf public/portfolio/<name>.pdf   # a new export goes through this first (pip install pymupdf pikepdf numpy)
```

## Rules

- **Addresses of the old site stay.** `/works/<slug>`, `/cooperation/<slug>`, `/about`, `/contact`, `/digital-reconstruction`, `/advanced-lighting-anomalia` all resolve. `/archive-privacy/` is linked from the App Store listing of Archi.vé and must never move. `/home` and `/works` redirect.
- **Imported text is kept as written**, typos included. Fix wording only when Sami asks. Files in `src/content` and `src/data` are generated by the import script: once they are edited by hand, do not run the import over them again without checking the diff.
- Work at Roman Brychta Architekti belongs to the studio. Show it with credit and a link to the studio's page; ask Sami before publishing drawings or documents that are not public yet.
- Sami's Dropbox (`/01 WORK/02 PORTFOLIO`) holds the originals and the current PDF portfolios. Pictures on the old site were capped at 2500 px.
- **The 2026 portfolio is on the site as the PDF it is** (`/portfolio/`), drawings of the studio projects included. That was Sami's decision for this document; it does not cover other unpublished drawings. The booklet (`Booklet.astro`, `booklet.ts`) is modelled on the one in `samiabdulnour/jine-pismo`, but it shows pictures rendered ahead of time, so nothing parses a PDF in the browser and the pages are there without JavaScript. For a new export: clean it into `public/portfolio/` (next rule), run `npm run booklet`, then update `src/data/portfolio.json` by hand (one description per spread, the first spread of each project, which spreads are not two pages). The studio project pages link into it with `/portfolio/#page-N`.
- **A PDF export never goes into the repo as it comes out of InDesign.** A placed drawing keeps its cropped-off part in the export, so the title blocks stay in the file as text nobody sees: names, addresses, company and tax numbers (the tax number of a self-employed person is their birth number), chamber authorisation numbers. `scripts/clean-portfolio.py` removes every piece of text that is not painted on a page, checks that each page still looks the same pixel for pixel, and lists what is left; read that list. `npm run booklet` stops when it still finds such numbers. Acrobat's "Remove Hidden Information" does the same job by hand. The first file that was pushed (commit `93e41d7`) was not cleaned.
- **Do not publish the portfolio edition with the CV spread** (Dropbox, `2026_AUSTRALIE 2`, the 108 MB file of 29 Apr 2026). It carries Sami's date of birth, mobile number and private e-mail. The same goes for any export with those pages, unless Sami says otherwise.
- The contact form of the old site is a `mailto:` button for now. A real form needs a place to send it to.
- Write copy and comments in plain English. No marketing language.
