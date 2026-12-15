# samiabdulnour.com

Portfolio of **Samí Abdulnour**, architect (also iOS apps, visualisation, 3D reconstruction, digital art). It replaces the Squarespace site at samiabdulnour.com (samisami.cz redirects there). Sami owns the repo and makes the design and content decisions. Ask him when a fact is missing; never invent project facts, dates or credits.

**No `README.md` in the root.** `samiabdulnour/samiabdulnour` is GitHub's profile repo: a root README would show up on Sami's public profile. Project notes live in this file.

## Direction

"Creative solutions for everything": the site should show range, not only architecture. It should feel funky and interactive (Sami likes fal.ai: boxed nav tiles, chips with colour dots, pixel graphics, heavy tight headlines, flat bright colour). Keep the identity of the old site: red `#ff4747`, mint `#47ffb9`, yellow `#fdff93`, black and white, a heavy grotesque with a typewriter mono, running bands with thick black rules, the 3×3 mark and the `:)`.

The first version carries the old site's content over as it was. New content comes after.

## Stack

- **Astro** (pinned), static output, TypeScript strict. Node 24 (`.node-version`).
- Content collections in `src/content/` with zod schemas (`src/content.config.ts`).
- `astro:assets` `<Image>` for all pictures. Never ship raw originals. Pictures are WebP only, with two exceptions that are JPEG: the largest size of each booklet page, which only the closer look asks for, and the link previews. Safari on macOS 10.15 and older cannot show WebP; that is accepted.
- Plain CSS with custom properties (`src/styles/tokens.css`, `base.css`), scoped styles in components. No CSS or UI framework.
- Fonts are self-hosted through Fontsource: Bricolage Grotesque (variable, width axis) and IBM Plex Mono. The old fonts (Host, RL Zetka) are licensed to Squarespace only.
- Interaction is vanilla TypeScript in `src/scripts/`. Pages swap through Astro's `ClientRouter`, so every feature is started by `start()` in `site.ts` and cleans up on `astro:before-swap`. The first page starts as soon as the document is parsed, and a page the router swaps in starts right after the swap (`astro:after-swap`). Neither waits for `astro:page-load`, which comes after every picture of the first page and after the scripts of a swapped-in one. Everything must work without JavaScript and respect `prefers-reduced-motion`.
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
public/portfolio/  # the PDF portfolio, linked from /portfolio/: the export with what its pages do not show taken out
scripts/import-squarespace.mjs   # one-off migration from the old site
scripts/render-portfolio.mjs     # turns the PDF portfolio into the pictures the booklet shows
scripts/clean-portfolio.py       # takes out of a PDF export what no page shows: text, parts of pictures, notes, properties
scripts/data/squarespace/        # raw pages of the old site, as fetched
```

## Commands

```
npm run dev        # dev server
npm run build      # must pass before every commit
npx astro check    # type check, must pass too
npm run import     # rebuild content from scripts/data (add -- --fetch to download again, -- --videos for the films)
npm run booklet    # render the PDF portfolio into src/assets/portfolio/2026 (needs poppler: pdfinfo, pdftotext, pdftoppm; add -- other.pdf for another file, -- --check to only look for private text, -- --seen=N once the N lines it stops at are read and meant to be public)
python3 scripts/clean-portfolio.py export.pdf public/portfolio/<name>.pdf   # a new export goes through this first (pip install pymupdf pikepdf numpy); takes about 4 minutes
python3 scripts/clean-portfolio.py --check file.pdf                         # only list what a PDF holds without showing it; add --accept to either call once the list is read
```

## Rules

- **Addresses of the old site stay.** `/works/<slug>`, `/cooperation/<slug>`, `/about`, `/contact`, `/digital-reconstruction`, `/advanced-lighting-anomalia` all resolve. `/archive-privacy/` is linked from the App Store listing of Archi.vé and must never move. `/home` and `/works` redirect.
- **Imported text is kept as written**, typos included. Fix wording only when Sami asks. Files in `src/content` and `src/data` are generated by the import script: once they are edited by hand, do not run the import over them again without checking the diff.
- Work at Roman Brychta Architekti belongs to the studio. Show it with credit and a link to the studio's page; ask Sami before publishing drawings or documents that are not public yet.
- Sami's Dropbox (`/01 WORK/02 PORTFOLIO`) holds the originals and the current PDF portfolios. Pictures on the old site were capped at 2500 px.
- **The 2026 portfolio is on the site as the PDF it is** (`/portfolio/`), drawings of the studio projects included. That was Sami's decision for this document; it does not cover other unpublished drawings. The booklet (`Booklet.astro`, `booklet.ts`) is modelled on the one in `samiabdulnour/jine-pismo`, but it shows pictures rendered ahead of time, so nothing parses a PDF in the browser and the pages are there without JavaScript. For a new export: clean it into `public/portfolio/` (next rule), run `npm run booklet`, then update `src/data/portfolio.json` by hand (one description per spread, the first spread of each project, which spreads are not two pages). The studio project pages link into it with `/portfolio/#page-N`.
- **A PDF export never goes into the repo as it comes out of InDesign.** A placed drawing keeps its cropped-off part in the export, so the title blocks stay in the file where nobody sees them, as text outside the frame or as the part of a picture under a white box: names, addresses, company and tax numbers (the tax number of a self-employed person is their birth number), chamber authorisation numbers.
  - `scripts/clean-portfolio.py` removes every character that is not painted on a page (also in placed groups, outside the page and on layers that are switched off), paints white the parts of pictures that no page shows, and removes notes, bookmarks, attached files, camera data inside JPEG pictures and all properties but the program names and dates. Then it checks that each page still looks the same pixel for pixel; if one does not, no file is written.
  - It lists what is left. Read that list: the script ends with an error until the list is empty or you add `--accept`. The list also names what the script leaves alone because it does not look into it: a picture used as a pattern, text for screen readers, a link that leads somewhere else than to a web address, the names of places that links lead to. The 2026 file leaves 8 harmless words (a version mark of the drawing program in white, one tiny number).
  - A picture is repainted when more than 24 of its unseen pixels are not blank (fewer make no letter) and is then stored without loss, which makes the file bigger (2026: 12 pictures on pages 5, 13 and 22; 10.2 MB before, 13.7 MB after). Poppler and PDFium (the reader in Chrome) show those pages as before. MuPDF and Firefox read JPEG in their own way, so in them the repainted pictures are a little off from before: 2 levels of 255 on average, up to 69 at sharp edges on page 22.
  - The script reads no letters in pictures: a title block that shows on a page stays, so look at the pages too.
  - `npm run booklet` is a second net behind that list, not the check: it stops when the text, the links or the properties still hold such numbers, an e-mail address, a phone number, a title before a name, a company form or a postcode, and when the file was saved on top of an older save (what was taken out is then still in its bytes). It knows the spellings in its list and no others.
  - A PDF that is changed after cleaning goes through the cleaner again. The better cure is in the InDesign file: crop the placed drawings themselves, so that nothing hidden is exported. Acrobat's "Remove Hidden Information" takes hidden text out by hand; whether it also repaints the cropped parts of pictures was not tried.
- **Do not publish the portfolio edition with the CV spread** (Dropbox, `2026_AUSTRALIE 2`, the 108 MB file of 29 Apr 2026). It carries Sami's date of birth, mobile number and private e-mail. The same goes for any export with those pages, unless Sami says otherwise.
- The contact form of the old site is a `mailto:` button for now. A real form needs a place to send it to.
- Write copy and comments in plain English. No marketing language.
