// The portfolio as a booklet: two leaves either side of a gutter shadow, stacked page
// edges whose width shows how far into the book you are, and a page turn.
//
// The pages are pictures made from the PDF by scripts/render-portfolio.mjs, one per
// page of the PDF. The PDF holds spreads, so a picture is two pages wide; a picture
// that is one page wide is a cover on its own, and the book closes on it. The markup
// comes from src/components/Booklet.astro, where the same pictures are a plain list
// for readers without JavaScript.
//
// Turning a page is a fold seen flat from above, the way a flip book draws it: the
// sheet folds along a slightly tilted line that travels across the spread, and the part
// past the fold shows the next page the right way round (paper would show it mirrored,
// which reads badly), with a soft band of shadow at the crease. Nothing of this is a
// drawing of the pages: the open pages stay where they are, and two more pictures are
// laid over them and cut to shape frame by frame, the page that comes to light under
// the sheet and the page on its back. So a page looks the same lying still and being
// turned, on any screen. Only the shadows are drawn, on a canvas laid over the book.
//
// On a narrow upright screen there is room for one page only. The book stays the same,
// the frame around it shows one page and moves along with the turn.

type Cleanup = () => void;
type Side = 'l' | 'r';
type View = Side | 'both';

interface Sheet {
  label: string;
  /** Files of this picture: [width, address], small to large. */
  srcs: [number, string][];
  /** The file a drawing is studied in, for the closer look only (see Booklet.astro). */
  zoom: [number, string] | null;
  /** One page on its own (a cover) instead of a spread. */
  single: boolean;
  /** A spread that is one flat picture: no gutter shadow, and shown whole on a narrow screen. */
  flat: boolean;
  /** Number of its first page. */
  first: number;
  /** Width divided by height. */
  ratio: number;
}

/** Where the reader is: a picture, and on a narrow screen the page of it that is in view. */
interface Stop {
  sheet: number;
  view: View;
}

interface Loaded {
  url: string;
  l: HTMLImageElement | null;
  r: HTMLImageElement | null;
}

type Point = [number, number];

const FLIP_MS = 700; // one page turn, as on site-analyst.com
const PAN_MS = 380; // from the left page to the right one on a narrow screen
const TILT = (3 * Math.PI) / 180; // tilt of the fold at mid-turn (the top corner leads), kept flat
const HURRY = 0.4; // turns run faster while more are waiting
const KEEP = 8; // pictures kept ready
const WAITING = 6; // turns that can wait for the one that is running
const LOAD_MS = 20000; // how long a turn waits for its pictures
const CANVAS = 2048; // the widest canvas the shadows of a turn are drawn on
const FAILED = 'This page did not load. Try again, or open the PDF.';
const PAPER = '#fff';

const calm = matchMedia('(prefers-reduced-motion: reduce)');
const none: Cleanup = () => {};

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const pad = (value: number) => String(value).padStart(2, '0');
// Files are chosen for two pixels per point at most. A third one cannot be told apart on a
// phone, and with it the pictures of the whole book weighed more than the PDF.
const density = () => Math.min(window.devicePixelRatio || 1, 2);

/** Resolves when the picture can be painted without a delay. */
async function ready(img: HTMLImageElement): Promise<void> {
  try {
    await img.decode();
  } catch {
    // decode() also fails for reasons other than a missing file. Then the load decides.
    await new Promise<void>((resolve, reject) => {
      const settle = () => (img.naturalWidth ? resolve() : reject(new Error(`Picture did not load: ${img.src}`)));
      if (img.complete) settle();
      else {
        img.addEventListener('load', settle, { once: true });
        img.addEventListener('error', settle, { once: true });
      }
    });
  }
}

/** Clip a convex polygon to one side of the line through `through` with the normal `normal` (Sutherland–Hodgman). */
function clipPoly(poly: Point[], through: Point, normal: Point, keepPositive: boolean): Point[] {
  const out: Point[] = [];
  const distance = (p: Point) => (p[0] - through[0]) * normal[0] + (p[1] - through[1]) * normal[1];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const da = keepPositive ? distance(a) : -distance(a);
    const db = keepPositive ? distance(b) : -distance(b);
    if (da >= 0) out.push(a);
    if (da >= 0 !== db >= 0) {
      const k = da / (da - db);
      out.push([a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])]);
    }
  }
  return out;
}

/** The sheet in the middle of a turn. */
interface Fold {
  /** 0 lying flat, 1 at the top of the turn. */
  lift: number;
  /** How far the turn has gone, eased: 0 at the start, 1 landed. */
  e: number;
  /** A point on the fold, and the unit normal of the fold that points away from the gutter. */
  T: Point;
  n: Point;
  /** The part of the page that still lies flat. */
  kept: Point[];
  /** The part of the page that has left its place. */
  past: Point[];
  /** Where that part lies now, folded over. */
  folded: Point[];
  /** Width of the soft shading at the crease. */
  band: number;
  /** The page on the back of the sheet is laid from x over the width w, so that it covers the folded part. */
  x: number;
  w: number;
}

/**
 * Where the fold is at the moment t of a turn, 0 to 1. Coordinates are CSS pixels over
 * the whole book, for a turn forwards: the gutter is at x = W, the page that turns spans
 * [W, 2W]. A turn backwards is the mirror image of this.
 */
function foldAt(t: number, W: number, H: number): Fold {
  const lift = Math.sin(Math.PI * t);
  const phi = TILT * lift;
  const fx = W * (1 - easeInOut(t)); // where the fold meets the top edge, counted from the gutter
  const T: Point = [W + fx, 0];
  const n: Point = [Math.cos(phi), -Math.sin(phi)];
  const sheet: Point[] = [
    [W, 0],
    [2 * W, 0],
    [2 * W, H],
    [W, H],
  ];
  const kept = clipPoly(sheet, T, n, false);
  const past = clipPoly(sheet, T, n, true);
  // The region past the fold, reflected across it.
  const folded = past.map((p): Point => {
    const d = (p[0] - T[0]) * n[0] + (p[1] - T[1]) * n[1];
    return [p[0] - 2 * d * n[0], p[1] - 2 * d * n[1]];
  });
  const edge = folded.length ? Math.min(...folded.map((p) => p[0])) : 2 * W; // the moving edge of the sheet
  const far = folded.length ? Math.max(...folded.map((p) => p[0])) : 2 * W; // how far the tilted crease reaches
  // The page is stretched over the whole folded shape, so the slanted crease never
  // reaches past the picture and shows the white behind it.
  const x = Math.max(0, Math.min(edge, W));
  return { lift, e: easeInOut(t), T, n, kept, past, folded, band: W * (0.08 + 0.22 * lift), x, w: Math.max(W, far - x) };
}

/**
 * Where the page on the back of the sheet lies at a moment of a turn: laid where it will land, its outer
 * edge on the sheet's, and reflected across the fold with the sheet, so it goes over with it and is not seen
 * through a window. Returned as a CSS matrix for that page's own box (0..W by 0..H, origin at its top left)
 * in the book's coordinates, and the outline of the folded part in the page's own box, for its clip-path.
 * A turn backwards is the mirror image, its page still the right way round.
 */
function backOf(fold: Fold, dir: number, W: number): { matrix: string; clip: Point[] } {
  const [nx, ny] = fold.n;
  const tn = 2 * (fold.T[0] * nx + fold.T[1] * ny);
  // a forward turn: the page's point (u, v) is the sheet's (2W - u, v), reflected across the fold
  const forward = (u: number, v: number): Point => {
    const x = 2 * W - u;
    const d = x * nx + v * ny;
    return [x - 2 * d * nx + tn * nx, v - 2 * d * ny + tn * ny];
  };
  const place = (u: number, v: number): Point => {
    if (dir > 0) return forward(u, v);
    const [x, y] = forward(W - u, v);
    return [2 * W - x, y];
  };
  const o = place(0, 0);
  const a = place(1, 0);
  const c = place(0, 1);
  const matrix = `matrix(${a[0] - o[0]},${a[1] - o[1]},${c[0] - o[0]},${c[1] - o[1]},${o[0]},${o[1]})`;
  // the part past the fold, in the page's own box
  const clip = fold.past.map((p): Point => {
    const u = 2 * W - p[0];
    return [dir > 0 ? u : W - u, p[1]];
  });
  return { matrix, clip };
}

/** The shadows of one frame of a turn. `dir` -1 mirrors them for a turn backwards. */
function drawShade(ctx: CanvasRenderingContext2D, dir: number, fold: Fold, W: number, H: number) {
  const { lift, T, n, past, folded, band } = fold;
  const s = ctx.canvas.width / (2 * W);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(s, 0, 0, s, 0, 0);
  if (dir < 0) {
    ctx.translate(2 * W, 0);
    ctx.scale(-1, 1);
  }
  const trace = (poly: Point[]) => {
    poly.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.closePath();
  };
  const shade = (from: Point, to: Point, alpha: number) => {
    const gradient = ctx.createLinearGradient(from[0], from[1], to[0], to[1]);
    gradient.addColorStop(0, `rgba(0,0,0,${alpha})`);
    gradient.addColorStop(1, 'rgba(0,0,0,0)');
    return gradient;
  };

  // The soft shadow the lifted sheet casts on the page underneath.
  if (past.length > 2) {
    ctx.save();
    ctx.beginPath();
    trace(past);
    ctx.clip();
    ctx.fillStyle = shade(T, [T[0] + n[0] * band, T[1] + n[1] * band], 0.16 * lift);
    ctx.fillRect(W, 0, W, H);
    ctx.restore();
  }

  if (folded.length > 2) {
    // The shadow around the part that is folded over. Only what falls outside of it is kept.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, 2 * W, H);
    trace(folded);
    ctx.clip('evenodd');
    ctx.shadowColor = `rgba(0,0,0,${0.22 * lift})`;
    ctx.shadowBlur = (14 * lift + 2) * s;
    ctx.shadowOffsetX = -6 * lift * (dir < 0 ? -1 : 1) * s;
    ctx.shadowOffsetY = 4 * lift * s;
    ctx.fillStyle = PAPER;
    ctx.beginPath();
    trace(folded);
    ctx.fill();
    ctx.restore();

    // Paper curving at the crease: a little darker at the fold, fading out.
    ctx.save();
    ctx.beginPath();
    trace(folded);
    ctx.clip();
    ctx.fillStyle = shade(T, [T[0] - n[0] * band, T[1] - n[1] * band], 0.22 * lift);
    ctx.fillRect(0, 0, 2 * W, H);
    ctx.restore();
  }
}

/**
 * A closer look at one picture, in a frame that scrolls. A click or the buttons enlarge
 * it, the mouse drags it around, touch screens scroll and pinch as usual. It starts with
 * the file that lies on the pages of the book and fetches a larger one as the size asks for it.
 */
function initZoom(options: {
  count: () => number;
  current: () => number;
  source: (index: number) => {
    /** Files of the picture: [width, address], small to large. */
    files: [number, string][];
    /** The one the book shows at the moment, with the width it counts for among those files. */
    small: [number, string];
    label: string;
    /** The page numbers as the counter shows them, and as a sentence. */
    pages: string;
    spoken: string;
    ratio: number;
    /** One picture across both pages: it is looked at from its middle. */
    flat: boolean;
  };
  go: (index: number) => void;
  onClose: () => void;
  signal: AbortSignal;
}) {
  const LEVELS = [1, 1.5, 2, 3, 4];
  const dialog = document.createElement('dialog');
  dialog.className = 'booklet-zoom';
  dialog.setAttribute('aria-label', 'Pages, enlarged');
  dialog.innerHTML = `
    <div class="booklet-zoom__pan" tabindex="0"><div class="booklet-zoom__sheet"><img alt="" draggable="false" /></div></div>
    <div class="booklet-zoom__ring"></div>
    <p class="booklet-zoom__note" role="status"></p>
    <div class="booklet-zoom__bar">
      <span class="booklet-zoom__count" aria-hidden="true"></span>
      <span class="visually-hidden" aria-live="polite"></span>
      <button type="button" data-zoom-step="-1" aria-label="Previous pages">←</button>
      <button type="button" data-zoom-step="1" aria-label="Next pages">→</button>
      <button type="button" data-zoom-by="-1" aria-label="Smaller">−</button>
      <button type="button" data-zoom-by="1" aria-label="Larger">+</button>
      <button type="button" data-zoom-close aria-label="Close">✕</button>
    </div>`;
  document.body.append(dialog);

  const pan = dialog.querySelector<HTMLElement>('.booklet-zoom__pan')!;
  const sheet = pan.querySelector<HTMLElement>('.booklet-zoom__sheet')!;
  let image = pan.querySelector('img')!;
  const note = dialog.querySelector<HTMLElement>('.booklet-zoom__note')!;
  const count = dialog.querySelector<HTMLElement>('.booklet-zoom__count')!;
  const spoken = count.nextElementSibling as HTMLElement;
  const smaller = dialog.querySelector<HTMLButtonElement>('[data-zoom-by="-1"]')!;
  const larger = dialog.querySelector<HTMLButtonElement>('[data-zoom-by="1"]')!;
  const before = dialog.querySelector<HTMLButtonElement>('[data-zoom-step="-1"]')!;
  const after = dialog.querySelector<HTMLButtonElement>('[data-zoom-step="1"]')!;
  let level = 0;
  // The buttons are switched off with aria-disabled: a button that is disabled while it
  // has the focus drops the focus out of the dialog, and the keys with it.
  const off = (button: HTMLButtonElement, value: boolean) => button.setAttribute('aria-disabled', String(value));

  /** Put the picture back in the middle of the frame, or against its edges. */
  const centre = () => {
    sheet.style.paddingTop = '';
    sheet.style.paddingBottom = '';
  };

  /**
   * Change the size and keep the point of the picture that is at (x, y) on the screen
   * where it is. Without a point, the middle of the frame stays.
   */
  function scale(to: number, x?: number, y?: number) {
    const next = Math.max(0, Math.min(LEVELS.length - 1, to));
    const frame = pan.getBoundingClientRect();
    const cx = x ?? frame.left + pan.clientWidth / 2;
    const cy = y ?? frame.top + pan.clientHeight / 2;
    const was = image.getBoundingClientRect();
    const u = (cx - was.left) / (was.width || 1);
    const v = (cy - was.top) / (was.height || 1);
    const grows = next > level;
    level = next;
    sheet.style.width = `${LEVELS[level]! * 100}%`;
    centre();
    let now = image.getBoundingClientRect();
    if (grows && y !== undefined) {
      // Enlarged around a click: the clicked point stays under the pointer, also where the
      // picture would have to leave the middle or its edge for that. The room it needs
      // above or below is added around it.
      const top = cy - frame.top - v * now.height;
      const below = pan.clientHeight - top - now.height;
      sheet.style.paddingTop = `${Math.max(0, top)}px`;
      sheet.style.paddingBottom = `${Math.max(0, below)}px`;
      now = image.getBoundingClientRect();
    }
    pan.scrollLeft += now.left + u * now.width - cx;
    pan.scrollTop += now.top + v * now.height - cy;
    off(smaller, level === 0);
    off(larger, level === LEVELS.length - 1);
    pan.classList.toggle('is-largest', level === LEVELS.length - 1);
    sharpen();
  }

  let files: [number, string][] = [];
  let flat = false;
  let has = 0; // width of the file that is shown; 0 when it did not load
  let asked = 0; // width of the file that is on its way
  const picture = (label: string, ratio: string, url: string) => {
    const img = new Image();
    img.alt = label;
    img.draggable = false;
    img.style.aspectRatio = ratio;
    img.src = url;
    return img;
  };

  // What the note over the lower edge of the picture says. Two files can be on their way:
  // the one this view starts with, and a larger one.
  const AGAIN = 'Change the size to try again.';
  let dueBase = false; // the first file has not answered yet
  let lateBase = false; // it has been on its way for a while
  let lostBase = false; // it did not come: there is no picture
  let lateMore = false; // the same for the larger file
  let lostMore = false;
  function report() {
    // The first file counts before the larger one: without it the sheet is blank. While
    // it is still on its way nothing is said about the larger one. When both fail, one
    // sentence is written, not one after the other.
    const text = lostBase
      ? `This picture did not load. ${AGAIN}`
      : lateBase
        ? 'Loading…'
        : lostMore && !dueBase
          ? `The larger picture did not load. ${AGAIN}`
          : lateMore
            ? 'Loading…'
            : '';
    // Only a change is written: a screen reader says every write.
    if (note.textContent !== text) note.textContent = text;
  }
  /**
   * Wait for a file: `late` after a moment without it, then `done`, or `lost` when it
   * failed or has not answered for as long as a turn of the book waits. Returns the way
   * to stop waiting.
   */
  function wait(file: HTMLImageElement, on: { late: () => void; done: () => void; lost: () => void }): () => void {
    let over = false;
    const end = (then?: () => void) => {
      if (over) return;
      over = true;
      window.clearTimeout(slow);
      window.clearTimeout(limit);
      then?.();
    };
    const slow = window.setTimeout(() => !over && on.late(), 400);
    const limit = window.setTimeout(() => end(on.lost), LOAD_MS);
    ready(file).then(
      () => end(on.done),
      () => end(on.lost),
    );
    return () => end();
  }
  let dropBase = none;
  let dropMore = none;

  /** Fetch the file the size on the screen asks for, unless the one that is shown is as large. */
  function sharpen() {
    const need = image.getBoundingClientRect().width * density() * 0.9;
    const [width, url] = files.find(([size]) => size >= need) ?? files[files.length - 1] ?? [0, ''];
    if (width <= has) {
      // What is shown is sharp enough at this size. A larger file that is on its way or
      // that failed is no longer wanted, and neither is a note about it.
      dropMore();
      asked = 0;
      lateMore = lostMore = false;
      return report();
    }
    if (width === asked) return;
    dropMore();
    asked = width;
    lateMore = lostMore = false;
    // The sheet is blank: this is another try for the picture itself, and the note says
    // so at once. Left as it was, the same sentence after the next failure would be no
    // change, and a screen reader would not say it again.
    if (lostBase) {
      lostBase = false;
      lateBase = true;
    }
    report();
    const file = picture(image.alt, image.style.aspectRatio, url);
    dropMore = wait(file, {
      late() {
        lateMore = true;
        report();
      },
      done() {
        dropBase();
        image.replaceWith(file);
        image = file;
        has = width;
        asked = 0;
        dueBase = lateBase = lostBase = lateMore = false;
        report();
      },
      // What is on the screen stays: the file of the book, or a smaller one of this view.
      // The next change of size asks again. With nothing on the screen there is still no picture.
      lost() {
        asked = 0;
        lateMore = false;
        if (has) lostMore = true;
        else {
          lateBase = false;
          lostBase = true;
        }
        report();
      },
    });
  }

  function show(index: number) {
    const source = options.source(index);
    files = source.files;
    flat = source.flat;
    dropBase();
    dropMore();
    asked = 0;
    lateBase = lostBase = lateMore = lostMore = false;
    dueBase = true;
    report();
    // A new element for every picture: an <img> that is given another file goes on painting
    // the old one until the new one is complete, under the new page numbers. It starts
    // with the file that lies on the pages of the book. After a step to other pages that
    // file may still be on its way: the sheet is blank then, and the note says why.
    const [width, url] = source.small;
    const fresh = picture(source.label, String(source.ratio), url);
    image.replaceWith(fresh);
    image = fresh;
    has = width;
    const arrived = () => {
      if (image !== fresh) return;
      has = width;
      dueBase = lateBase = lostBase = false;
      report();
    };
    dropBase = wait(fresh, {
      late() {
        lateBase = true;
        report();
      },
      done: arrived,
      // No picture: the next change of size asks for the file that size needs.
      lost() {
        has = 0;
        dueBase = lateBase = false;
        lostBase = true;
        report();
      },
    });
    // A file that was given up on can still arrive.
    fresh.addEventListener('load', arrived);
    count.textContent = source.pages;
    spoken.textContent = source.spoken;
    off(before, index <= 0);
    off(after, index >= options.count() - 1);
  }
  /** Where a picture is looked at from: its left edge, or its middle when it is one picture across both pages. */
  const home = () => pan.scrollTo(flat ? (pan.scrollWidth - pan.clientWidth) / 2 : 0, 0);

  dialog.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const step = target.closest<HTMLElement>('[data-zoom-step]')?.dataset.zoomStep;
    const by = target.closest<HTMLElement>('[data-zoom-by]')?.dataset.zoomBy;
    if (step) {
      const index = options.current() + Number(step);
      if (index < 0 || index >= options.count()) return;
      options.go(index);
      show(index);
      centre();
      home();
      sharpen();
    } else if (by) scale(level + Number(by));
    else if (target.closest('[data-zoom-close]')) dialog.close();
  });

  // A click on the picture enlarges it around that point; at the largest size it goes back.
  // After a drag with the mouse the click does not count.
  let drag: { x: number; y: number; left: number; top: number; moved: boolean } | null = null;
  let dragged = false;
  pan.addEventListener('pointerdown', (event) => {
    dragged = false;
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    drag = { x: event.clientX, y: event.clientY, left: pan.scrollLeft, top: pan.scrollTop, moved: false };
    pan.setPointerCapture(event.pointerId);
  });
  pan.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    pan.classList.add('is-dragged');
    pan.scrollLeft = drag.left - dx;
    pan.scrollTop = drag.top - dy;
  });
  const drop = () => {
    dragged = Boolean(drag?.moved);
    drag = null;
    pan.classList.remove('is-dragged');
  };
  pan.addEventListener('pointerup', drop);
  pan.addEventListener('pointercancel', drop);
  pan.addEventListener('click', (event) => {
    const box = image.getBoundingClientRect();
    const inside = event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
    if (dragged || !inside) return;
    scale(level === LEVELS.length - 1 ? 0 : level + 1, event.clientX, event.clientY);
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === '+' || event.key === '=') scale(level + 1);
    if (event.key === '-') scale(level - 1);
  });
  dialog.addEventListener('close', () => {
    document.documentElement.classList.remove('is-zoomed');
    dropBase();
    dropMore();
    options.onClose();
  });
  // A picture that was moved to follow a click is put back when the frame changes.
  window.addEventListener(
    'resize',
    () => {
      centre();
      if (dialog.open) sharpen();
    },
    { signal: options.signal },
  );

  return {
    /** `side`: the page that is in view where the book shows one page at a time. */
    open(index: number, side: View = 'both') {
      document.documentElement.classList.add('is-zoomed');
      dialog.showModal();
      show(index);
      // Upright screens start with one page across, the others with the whole spread.
      level = 0;
      sheet.style.width = '100%';
      centre();
      scale(pan.clientHeight > pan.clientWidth ? 2 : 0);
      if (side === 'r') pan.scrollTo(pan.scrollWidth, 0);
      else home();
      pan.focus();
    },
    close() {
      if (dialog.open) dialog.close();
    },
    isOpen: () => dialog.open,
    destroy() {
      document.documentElement.classList.remove('is-zoomed');
      dropBase();
      dropMore();
      dialog.remove();
    },
  };
}

/**
 * `returned`: the reader came back to the page (back, forward, reload) instead of following a link to it.
 * `showList`: lets the plain list of pages take over (it lives in src/scripts/site.ts, which
 * also needs it when this file does not arrive).
 */
export function initBooklet(
  root: HTMLElement,
  { returned = false, showList = (booklet: HTMLElement) => booklet.classList.add('is-fallback') } = {},
): Cleanup {
  const find = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector);
  const view = find('[data-booklet-view]');
  const book = find('[data-booklet-book]');
  const leafL = find('[data-leaf="l"]');
  const leafR = find('[data-leaf="r"]');
  const stackL = find('[data-stack="l"]');
  const stackR = find('[data-stack="r"]');
  const flip = find<HTMLCanvasElement>('canvas[data-flip]');
  const deep = find('[data-spine-deep]');
  const spine = find('[data-spine]');
  const status = find('[data-booklet-status]');
  const prev = find<HTMLButtonElement>('[data-booklet-prev]');
  const next = find<HTMLButtonElement>('[data-booklet-next]');
  const count = find('[data-booklet-count]');
  const say = find('[data-booklet-say]');
  const zoomButton = find<HTMLButtonElement>('[data-booklet-zoom]');
  if (!view || !book || !leafL || !leafR || !stackL || !stackR || !flip || !deep || !status || !prev || !next || !count || !say) {
    return none;
  }
  const leaves = { l: leafL, r: leafR };
  // The two parts of a sheet that is being turned (see step).
  const part = () => {
    const el = document.createElement('div');
    el.className = 'booklet__turn';
    el.hidden = true;
    flip.before(el);
    return el;
  };
  const under = part();
  const over = part();
  over.classList.add('booklet__turn--over');
  // On the page on the back of the sheet: the gutter's shadow it will lie under once down, coming in as it lands.
  const overShade = document.createElement('div');
  overShade.className = 'booklet__turn-shade';

  // The list of pictures is the fallback for readers without JavaScript and the data for this script.
  const flat = new Set((root.dataset.flat ?? '').split(',').map(Number));
  const sheets: Sheet[] = [];
  let pages = 0;
  root.querySelectorAll<HTMLElement>('[data-sheet]').forEach((item, index) => {
    let srcs: [number, string][] = [];
    try {
      srcs = JSON.parse(item.dataset.srcs ?? '[]');
    } catch {
      // Left empty, the check below falls back to the plain list.
    }
    let zoom: [number, string] | null = null;
    try {
      zoom = JSON.parse(item.dataset.zoom ?? 'null');
    } catch {
      // Without it the closer look uses the files of the book.
    }
    const single = Number(item.dataset.w) < Number(item.dataset.h);
    sheets.push({
      label: item.querySelector('img')?.alt ?? '',
      srcs: srcs.sort((a, b) => a[0] - b[0]),
      zoom,
      single,
      flat: !single && flat.has(index + 1),
      first: pages + 1,
      ratio: Number(item.dataset.w) / Number(item.dataset.h) || 1,
    });
    pages += single ? 1 : 2;
  });
  /** The plain list of pages takes over. */
  const giveUp = () => showList(root);
  if (!sheets.length || sheets.some((sheet) => !sheet.srcs.length) || typeof Image.prototype.decode !== 'function') {
    giveUp();
    return none;
  }
  // The book is sized with units an older browser does not know (cqw, svh). There it has no size at all.
  if (!view.offsetWidth || !view.offsetHeight) {
    giveUp();
    return none;
  }
  const last = sheets.length - 1;
  const store = `booklet:${root.dataset.store ?? location.pathname}`;

  const control = new AbortController();
  const { signal } = control;
  let dead = false;
  let narrow = false;
  let pos: Stop = { sheet: 0, view: 'both' };
  let inView = true;
  let frame = 0;
  const timers = new Set<number>();
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      if (ms <= 0) return resolve();
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        resolve();
      }, ms);
      timers.add(timer);
    });

  // Which leaves a picture lies on: a front cover on the right one only, a back cover on the left one.
  const sides = (index: number) => {
    if (!sheets[index]!.single) return { l: true, r: true };
    return index === 0 ? { l: false, r: true } : { l: true, r: false };
  };

  /** One picture without a gutter: a flat spread, or a cover on its own. */
  const whole = (index: number) => sheets[index]!.flat || sheets[index]!.single;

  /** Every place the reader can be, in reading order. */
  function stops(): Stop[] {
    return sheets.flatMap((sheet, index): Stop[] => {
      if (!narrow) return [{ sheet: index, view: 'both' }];
      if (sheet.single) return [{ sheet: index, view: sides(index).l ? 'l' : 'r' }];
      if (sheet.flat) return [{ sheet: index, view: 'both' }];
      return [
        { sheet: index, view: 'l' },
        { sheet: index, view: 'r' },
      ];
    });
  }
  const pageAt = (stop: Stop) => sheets[stop.sheet]!.first + (stop.view === 'r' && !sheets[stop.sheet]!.single ? 1 : 0);
  function stopForPage(page: number): Stop {
    const list = stops();
    const wanted = Math.max(1, Math.min(pages, Math.round(page) || 1));
    let found = list[0]!;
    for (const stop of list) if (pageAt(stop) <= wanted) found = stop;
    return found;
  }
  // The page the reader is on. Two pages side by side count as the left one, unless the
  // right one was asked for: then it is the one a narrow screen shows again.
  let kept = 1;
  const onSheet = (page: number, index: number) =>
    page >= sheets[index]!.first && page < sheets[index]!.first + (sheets[index]!.single ? 1 : 2);
  const here = () => (onSheet(kept, pos.sheet) ? kept : pageAt(pos));
  const indexOf = (stop: Stop, list = stops()) => list.findIndex((item) => item.sheet === stop.sheet && item.view === stop.view);
  function neighbour(delta: number): Stop | null {
    const list = stops();
    const at = indexOf(pos, list);
    return list[(at < 0 ? indexOf(stopForPage(pageAt(pos)), list) : at) + delta] ?? null;
  }

  // ── pictures ──────────────────────────────────────────────────
  const cache = new Map<string, Promise<Loaded>>();

  /** The smallest file that is still sharp at the size the book shows the picture in. */
  function pick(sheet: Sheet): string {
    // Measured on the frame, which is one page wide on a narrow screen and two pages
    // elsewhere. The book inside it changes: while a flat spread is open on a narrow
    // screen it lies at half size, and a file chosen then for the next pages was too small.
    const page = view!.offsetWidth / (narrow ? 1 : 2);
    const across = sheet.single || (sheet.flat && narrow) ? page : 2 * page;
    const need = across * density() * 0.9;
    return (sheet.srcs.find(([width]) => width >= need) ?? sheet.srcs[sheet.srcs.length - 1]!)[1];
  }

  /** A picture, or why there is none: it failed, or it has not answered for too long. */
  async function fetched(index: number, leave?: Promise<'left'>): Promise<Loaded | 'left' | 'late' | 'failed'> {
    let limit = 0;
    try {
      const got = await Promise.race([
        load(index),
        new Promise<'late'>((resolve) => {
          limit = window.setTimeout(() => resolve('late'), LOAD_MS);
          timers.add(limit);
        }),
        ...(leave ? [leave] : []),
      ]);
      // A picture that never answered is asked for again at the next try.
      if (got === 'late') {
        for (const key of [...cache.keys()]) if (key.startsWith(`${index} `)) cache.delete(key);
      }
      return got;
    } catch {
      return 'failed';
    } finally {
      window.clearTimeout(limit);
      timers.delete(limit);
    }
  }

  function load(index: number): Promise<Loaded> {
    const sheet = sheets[index]!;
    const url = pick(sheet);
    const key = `${index} ${url}`;
    const known = cache.get(key);
    if (known) {
      cache.delete(key);
      cache.set(key, known);
      return known;
    }
    // One element for each leaf. They share the file, so it is fetched and decoded once.
    const make = async (side: Side) => {
      const img = new Image();
      img.className = `booklet__page booklet__page--${sheet.single ? 'one' : side}`;
      img.alt = side === 'l' || sheet.single ? sheet.label : '';
      img.draggable = false;
      img.src = url;
      await ready(img);
      return img;
    };
    const on = sides(index);
    const loading = Promise.all([on.l ? make('l') : null, on.r ? make('r') : null]).then(([l, r]) => ({ url, l, r }));
    cache.set(key, loading);
    loading.catch(() => cache.delete(key));
    for (const old of cache.keys()) {
      if (cache.size <= KEEP) break;
      if (!old.startsWith(`${pos.sheet} `)) cache.delete(old);
    }
    return loading;
  }
  const preload = (index: number) => {
    if (index >= 0 && index <= last) load(index).catch(() => {});
  };

  function setLeaf(side: Side, loaded: Loaded | null) {
    const img = loaded?.[side] ?? null;
    const leaf = leaves[side];
    leaf.hidden = !img;
    if (img && leaf.firstElementChild !== img) leaf.replaceChildren(img);
  }
  // The picture that lies on the leaves, and its file.
  let lying = { sheet: -1, url: '' };
  function place(index: number, loaded: Loaded) {
    const on = sides(index);
    setLeaf('l', on.l ? loaded : null);
    setLeaf('r', on.r ? loaded : null);
    // One flat picture lies on the left leaf alone, across both pages (see the style sheet).
    book!.classList.toggle('is-one', sheets[index]!.flat);
    lying = { sheet: index, url: loaded.url };
    // The book is out of sight until a picture lies on it: the first one, or the one of
    // a turn that was faster.
    root.classList.add('is-ready');
  }
  // ── what surrounds the pages ──────────────────────────────────
  // "Loading" and "did not load". The element is always there and only its words change,
  // so that a screen reader says them.
  function tell(message: string) {
    status!.textContent = message;
  }

  /** What a click or a tap at x does: on the first page it opens the book, on the last it goes back, else the half of the frame decides. */
  function aim(x: number): 1 | -1 {
    const list = stops();
    const at = indexOf(pos, list);
    if (at <= 0) return 1;
    if (at === list.length - 1) return -1;
    const box = view!.getBoundingClientRect();
    return x > box.left + box.width / 2 ? 1 : -1;
  }
  // With a mouse, a label at the pointer says what a click will do (the chip of
  // src/scripts/site.ts shows data-cursor). Side by side, each page has its own. Where one
  // page fills the frame, the half of it under the pointer decides, as for the click.
  let mouseX = -1; // where the mouse is over the book
  function labels() {
    const list = stops();
    const at = indexOf(pos, list);
    const first = at <= 0;
    const end = at === list.length - 1;
    if (narrow && mouseX >= 0) {
      leafL!.dataset.cursor = leafR!.dataset.cursor = aim(mouseX) < 0 ? '← Back' : first ? 'Open →' : 'Next →';
    } else {
      leafL!.dataset.cursor = first ? 'Open →' : '← Back';
      leafR!.dataset.cursor = end ? '← Back' : 'Next →';
    }
  }

  /**
   * The position of the book, the buttons and the counter follow a turn at once.
   * The page edges are only brought up to date once the sheet has landed.
   * `speak`: off while there is no picture yet (see the start).
   */
  function chrome({ stacks = true, speak = true } = {}) {
    const sheet = sheets[pos.sheet]!;
    const on = sides(pos.sheet);
    if (stacks) {
      const done = last ? pos.sheet / last : 0;
      stackL!.style.width = `${Math.round(2 + 9 * done)}px`;
      stackR!.style.width = `${Math.round(2 + 9 * (1 - done))}px`;
      stackL!.hidden = pos.sheet === 0;
      stackR!.hidden = pos.sheet === last;
    }
    // A closed book sits in the middle on its one page.
    book!.classList.toggle('is-closed-front', !on.l);
    book!.classList.toggle('is-closed-back', !on.r);
    book!.classList.toggle('is-flat', whole(pos.sheet));
    book!.dataset.view = pos.view;

    const list = stops();
    const at = indexOf(pos, list);
    const first = at <= 0;
    const end = at === list.length - 1;
    prev!.setAttribute('aria-disabled', String(first));
    next!.setAttribute('aria-disabled', String(end));
    labels();

    const page = pageAt(pos);
    const pair = pos.view === 'both' && !sheet.single;
    count!.textContent = `${pad(page)}${pair ? `–${pad(page + 1)}` : ''} / ${pad(pages)}`;
    // The description is of the whole picture. Where one page of two is in view, that is
    // said, and the description is not repeated for the page beside it.
    // A turn comes through here when the sheet lifts and when it lands: said once.
    const stop = `${pos.sheet} ${pos.view}`;
    if (!speak || stop === said) return;
    const half = pos.view !== 'both' && !sheet.single;
    const where = `${pair ? `Pages ${page} and ${page + 1}` : `Page ${page}`} of ${pages}`;
    const side = half ? `, the ${pos.view === 'l' ? 'left' : 'right'} page of two` : '';
    say!.textContent = `${where}${side}.${half && told === pos.sheet ? '' : ` ${sheet.label}`}`;
    said = stop;
    told = pos.sheet;
  }
  let said = ''; // the stop the sentence was written for
  let told = -1; // the picture that was described last

  /** Keep the place: in the address, so it can be passed on, and for coming back in the same visit. */
  function remember() {
    if (pos.view !== 'both' || !onSheet(kept, pos.sheet)) kept = pageAt(pos);
    const page = here();
    try {
      history.replaceState(history.state, '', `#page-${page}`);
      sessionStorage.setItem(store, String(page));
    } catch {
      // Private windows may refuse the storage. The book works without it.
    }
  }

  // ── turning ───────────────────────────────────────────────────
  async function step(to: Stop, speed: number) {
    const from = pos;
    if (to.sheet === from.sheet) {
      if (to.view === from.view) return;
      // The other page of the same spread: only the frame moves.
      const ms = calm.matches ? 0 : PAN_MS * speed;
      root.style.setProperty('--turn', `${ms}ms`);
      pos = to;
      // "Did not load" was about another page. This one is there.
      tell('');
      chrome();
      remember();
      await pause(ms);
      return;
    }

    const dir = to.sheet > from.sheet ? 1 : -1;
    const slow = window.setTimeout(() => tell('Loading…'), 250);
    timers.add(slow);
    // The wait for the picture ends when it is there, when it has failed, when the
    // reader asks for something else (letGo), or when it has taken too long.
    const got = await fetched(
      to.sheet,
      new Promise<'left'>((resolve) => {
        letGo = () => resolve('left');
      }),
    );
    letGo = null;
    window.clearTimeout(slow);
    timers.delete(slow);
    if (dead) return;
    if (got === 'left') return tell('');
    if (got === 'late' || got === 'failed') {
      queue.length = 0;
      tell(FAILED);
      return;
    }
    const nxt = got;
    tell('');

    if (calm.matches) {
      root.style.setProperty('--turn', '0ms');
      pos = to;
      place(to.sheet, nxt);
      chrome();
      remember();
      preload(to.sheet + dir);
      return;
    }

    // Forwards the right leaf turns over to the left, backwards the left one to the right.
    const turning: Side = dir > 0 ? 'r' : 'l';
    const other: Side = dir > 0 ? 'l' : 'r';
    const b = sides(to.sheet);

    // The shadows do not need every pixel of the screen.
    const box = view!.getBoundingClientRect();
    const W = box.width / (isNarrow() ? 1 : 2);
    const H = box.height;
    const s = Math.min(window.devicePixelRatio || 1, 2, CANVAS / (2 * W));
    flip!.width = Math.round(2 * W * s);
    flip!.height = Math.round(H * s);
    const ctx = flip!.getContext('2d');
    if (!ctx || W <= 0 || H <= 0) {
      pos = to;
      place(to.sheet, nxt);
      chrome();
      remember();
      return;
    }

    // The open pages stay as they are until the sheet has covered them. Over them lie
    // the page of the next spread that comes to light where the sheet has left, and the
    // page on the back of the sheet, as far as it has folded over. Either can be missing:
    // the back of a cover is blank paper, and where the book closes, nothing lies under
    // the sheet. There the page that turns is cut away itself.
    const below = b[turning] ? nxt[turning] : null;
    const back = b[other] ? nxt[other] : null;
    const leaf = leaves[turning];
    under.replaceChildren(...(below ? [below] : []));
    over.replaceChildren(...(back ? [back] : []), overShade);
    // the gutter lies on the side of the back page that meets it: its right edge forwards, its left backwards
    overShade.dataset.side = dir > 0 ? 'l' : 'r';
    under.style.left = turning === 'l' ? '0' : '50%';
    const percent = (value: number) => `${(value * 100).toFixed(4)}%`;
    // The shadow in the gutter belongs to two pages side by side. Where a turn starts or
    // ends on one flat picture, it comes or goes with the sheet.
    const shade0 = whole(from.sheet) ? 0 : 1;
    const shade1 = whole(to.sheet) ? 0 : 1;
    const draw = (t: number) => {
      const fold = foldAt(t, W, H);
      // The fold is worked out for a turn forwards. Backwards it is mirrored.
      const real = (x: number) => (dir > 0 ? x : 2 * W - x);
      const cut = (poly: Point[], left: number, width: number) =>
        poly.length > 2
          ? `polygon(${poly.map((p) => `${percent((real(p[0]) - left) / width)} ${percent(p[1] / H)}`).join(',')})`
          : 'polygon(0 0)';
      const edge = turning === 'l' ? 0 : W;
      if (below) under.style.clipPath = cut(fold.past, edge, W);
      else leaf.style.clipPath = cut(fold.kept, edge, W);
      // the page on the back goes over with the sheet (backOf)
      const flap = backOf(fold, dir, W);
      over.style.left = '0';
      over.style.width = '50%';
      over.style.transformOrigin = '0 0';
      over.style.transform = flap.matrix;
      over.style.clipPath = flap.clip.length > 2
        ? `polygon(${flap.clip.map((p) => `${percent(p[0] / W)} ${percent(p[1] / H)}`).join(',')})`
        : 'polygon(0 0)';
      overShade.style.opacity = (fold.e * shade1).toFixed(3);
      drawShade(ctx, dir, fold, W, H);
    };
    draw(0);
    under.hidden = !below;
    over.hidden = false;
    flip!.hidden = false;

    if (spine) spine.style.opacity = String(shade0);
    // While the sheet moves, the gutter's shadow lies under it, not over it, as it does at rest under the pages.
    book!.classList.add('is-turning');

    const duration = FLIP_MS * speed;
    root.style.setProperty('--turn', `${duration}ms`);
    pos = to;
    chrome({ stacks: false });
    remember();

    await new Promise<void>((resolve) => {
      // The sheet's progress is summed frame by frame, so a click that arrives mid-turn
      // speeds up the sheet already moving, not only the ones after it.
      let last = performance.now();
      let t = 0;
      const tick = (now: number) => {
        if (dead) return resolve();
        const pace = queue.length ? Math.min(speed, HURRY) : speed;
        t = clamp01(t + Math.max(0, now - last) / (FLIP_MS * pace));
        last = now;
        draw(t);
        if (spine) spine.style.opacity = (shade0 + (shade1 - shade0) * t).toFixed(3);
        if (t < 1) frame = requestAnimationFrame(tick);
        else resolve();
      };
      frame = requestAnimationFrame(tick);
    });
    if (dead) return;

    if (spine) spine.style.opacity = '';
    book!.classList.remove('is-turning');
    over.style.transform = '';
    place(to.sheet, nxt);
    leaf.style.clipPath = '';
    chrome();
    under.hidden = over.hidden = true;
    under.replaceChildren();
    over.replaceChildren();
    flip!.hidden = true;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, flip!.width, flip!.height);
    preload(to.sheet + dir);
  }

  // Clicks are queued: several taps turn several pages, one after another.
  interface Ask {
    /** One page on or back; 0 for a jump to a page. */
    delta: number;
    target: () => Stop | null;
  }
  const queue: Ask[] = [];
  let busy = false;
  let stale = false;
  let wantZoom = false;
  let running = 0; // direction of the turn that is on its way
  let letGo: (() => void) | null = null; // ends the wait of that turn for its pictures
  function ask(item: Ask) {
    queue.push(item);
    if (!busy) void run();
  }
  async function run() {
    busy = true;
    while (queue.length && !dead) {
      const item = queue.shift()!;
      const target = item.target();
      running = item.delta;
      if (target) await step(target, queue.length ? HURRY : 1);
      // A jump is over when it has arrived, failed or made way, not when the turns after
      // it are done. From here on its page can be asked for again.
      if (!item.delta && !queue.some((waiting) => !waiting.delta)) bound = 0;
    }
    running = 0;
    bound = 0;
    busy = false;
    if (dead) return;
    // The book rests. A jump that the address asked for (#page-N typed, or a plain link)
    // may not have happened: its picture failed, or it made way for the closer look. The
    // address then still names that page. It goes back to the open pages, and the same
    // address can be asked for again. An address that has changed since is left alone:
    // the book has not heard of it yet.
    if (named && named === fromHash() && named !== here()) remember();
    named = 0;
    if (stale) settle();
    if (wantZoom) {
      wantZoom = false;
      zoom.open(pos.sheet, pos.view);
    }
  }
  // On a phone the heading takes the top of the first screen, and the lower edge of the page
  // and the buttons lie below the window. A turn brings the book into place when part of it
  // is out of sight: below the window, or under the header after a tap on the buttons.
  // On a low screen the buttons are below the window on purpose: there the page alone
  // counts, and a tap on the buttons must not move them away.
  const low = matchMedia('(max-height: 34rem)');
  const length = (value: string) => parseFloat(value) || 0;
  /** Where the top of the book comes to rest under the header. */
  const rest = () =>
    length(getComputedStyle(document.documentElement).scrollPaddingTop) + length(getComputedStyle(root).scrollMarginTop);
  function bring() {
    const box = root.getBoundingClientRect();
    const fits = !low.matches && box.height <= window.innerHeight - rest() + 1;
    const below = (low.matches ? view!.getBoundingClientRect() : box).bottom > window.innerHeight + 1;
    const above = fits && box.top < rest() - 2;
    if (!below && !above) return;
    toBook(glide());
  }
  const glide = (): ScrollBehavior => (calm.matches ? 'auto' : 'smooth');
  /**
   * Move the window to the book: after a link to a page, a row of the contents, a change
   * of the address, and for a turn while part of the book is out of sight.
   */
  let own = 0; // until when a scroll of the window is this one, not the reader's (see the taps)
  function toBook(behavior: ScrollBehavior) {
    own = performance.now() + 1000;
    // Where the heading, the book and its buttons fit on the screen together, the window
    // goes to the top of the page. Under the header the book would cover the heading for nothing.
    const foot = root.getBoundingClientRect().bottom + window.scrollY;
    if (foot <= window.innerHeight) window.scrollTo({ top: 0, behavior });
    else root.scrollIntoView({ behavior, block: 'start' });
  }
  window.addEventListener('scrollend', () => (own = 0), { signal });
  /**
   * After a link to a page the focus goes to the book, without moving the window. Left on
   * the link, it is out of sight further down, and the next Tab would scroll the book away.
   */
  let parked = false; // the focus was put on the book and the reader has not moved it since
  function focusBook() {
    root.tabIndex = -1;
    root.focus({ preventScroll: true });
    parked = true;
  }
  for (const type of ['keydown', 'pointerdown']) {
    document.addEventListener(type, () => (parked = false), { signal, capture: true });
  }
  root.addEventListener(
    'blur',
    (event) => {
      // The window lost the focus, not the book.
      if (document.activeElement === root) return;
      // A browser that follows #page-N itself finds it in the hidden list and takes the
      // focus off the page, sometimes after this script has put it on the book. The next
      // Tab would then start below the book, so the focus goes back.
      if (parked && !event.relatedTarget) {
        window.setTimeout(() => {
          if (!dead && parked && (!document.activeElement || document.activeElement === document.body)) focusBook();
        });
        return;
      }
      // The book is not a stop for the keyboard otherwise.
      root.removeAttribute('tabindex');
    },
    { signal },
  );

  // The page keeps room above the book for its heading, so that heading, book and buttons
  // fit on one screen (--lead). It can only guess the height: a heading that wraps
  // further than it counted on is higher. So the real distance is measured and takes
  // the place of the guess.
  let putBack = returned; // the window was put where it had been, before the first measurement
  function measureLead() {
    const first = putBack;
    putBack = false;
    // No room is kept where the page sets none (one page at a time).
    if (!getComputedStyle(root).getPropertyValue('--lead').trim()) {
      root.style.removeProperty('--lead-measured');
      return;
    }
    const y = window.scrollY;
    const top = root.getBoundingClientRect().top + y;
    root.style.setProperty('--lead-measured', `${Math.max(0, top - rest()).toFixed(1)}px`);
    // After Back, Forward or a reload the window was put back in the layout of the guess,
    // to a place that was noted in the measured one. If the book now changes its height
    // and the reader was below it, the browser moves the window by the difference, to
    // hold on to what is in view. The place it was put back to is the right one.
    if (!first) return;
    void root.offsetHeight; // laid out now, so that the move has happened
    if (window.scrollY !== y) window.scrollTo({ top: y, behavior: 'instant' });
  }
  const leadWatch = new ResizeObserver(measureLead);
  if (root.previousElementSibling) leadWatch.observe(root.previousElementSibling);
  // The heading keeps its size when only the height of the window changes, but the page may start or stop keeping room.
  window.addEventListener('resize', measureLead, { signal });

  /** `held`: from a key that is kept down. It turns one page at a time and stops when it is let go. */
  let turnedAt = -1e9;
  function turn(delta: number, held = false) {
    // A key that is kept down waits for the turn that is running. Where turns are not
    // animated nothing is running, so it also keeps the pace of an animated turn:
    // otherwise the book is at its back cover within a second.
    const now = performance.now();
    if (held && (busy || now - turnedAt < FLIP_MS)) return;
    turnedAt = now;
    bring();
    // A turn the other way takes back one that is still waiting, instead of playing both.
    if (queue[queue.length - 1]?.delta === -delta) {
      queue.pop();
      return;
    }
    // The same for the turn that is on its way, as long as it only waits for its picture.
    if (!queue.length && letGo && running === -delta) return letGo();
    // A jump that only waits for its picture makes way: the press counts from the pages that are open.
    if (!queue.length && letGo && running === 0) letGo();
    if (queue.length < WAITING) ask({ delta, target: () => neighbour(delta) });
  }
  function goTo(page: number) {
    // A jump replaces the turns that have not started, and one that waits for its picture.
    queue.length = 0;
    letGo?.();
    bound = page;
    ask({
      delta: 0,
      target() {
        kept = Math.max(1, Math.min(pages, Math.round(page) || 1));
        return stopForPage(kept);
      },
    });
  }
  let bound = 0; // the page a jump is on its way to
  let named = 0; // the page the address asked for, until the book rests

  /** Without a turn: put the book on a picture as it is. */
  async function show(index: number) {
    const loaded = await load(index);
    if (!dead && pos.sheet === index) place(index, loaded);
  }

  /**
   * The closer look has moved the book to other pages. Their picture is put on the leaves
   * without a turn, and the wait for it is told like the wait of a turn. `closed`: the
   * reader is back at the book. If the picture does not come then, the book returns to
   * the pages that lie there and says so, as after a turn that failed; while the closer
   * look is open, that view reports it.
   */
  let cameFrom = 0; // the page the reader was on when the closer look left the picture that lies on the leaves
  let following = 0;
  async function follow(closed: boolean) {
    const index = pos.sheet;
    const mine = ++following;
    // Any message was about other pages.
    tell('');
    if (lying.sheet === index) return;
    const slow = window.setTimeout(() => tell('Loading…'), 250);
    timers.add(slow);
    const got = await fetched(index);
    window.clearTimeout(slow);
    timers.delete(slow);
    // A newer step of the closer look, or a turn, has taken over.
    if (dead || mine !== following || busy || pos.sheet !== index) return;
    if (got === 'late' || got === 'failed' || got === 'left') {
      tell('');
      if (!closed) return;
      if (lying.sheet >= 0) {
        // Back to the page the reader was on, which on a narrow screen can be the right one of two.
        kept = onSheet(cameFrom, lying.sheet) ? cameFrom : sheets[lying.sheet]!.first;
        pos = stopForPage(kept);
        chrome();
        remember();
      }
      return tell(FAILED);
    }
    place(index, got);
    tell('');
    preload(index + 1);
    preload(index - 1);
  }

  // ── size ──────────────────────────────────────────────────────
  // The style sheet sizes the book and decides when one page is shown (--mode).
  const isNarrow = () => getComputedStyle(root).getPropertyValue('--mode').trim() === 'single';
  function settle() {
    if (busy) {
      stale = true;
      return;
    }
    stale = false;
    const was = narrow;
    narrow = isNarrow();
    if (was !== narrow) {
      root.style.setProperty('--turn', '0ms');
      pos = stopForPage(here());
      chrome();
    }
    // A larger book may need a larger file.
    show(pos.sheet).catch(() => {});
  }
  let resizeTimer = 0;
  window.addEventListener(
    'resize',
    () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(settle, 150);
    },
    { signal },
  );

  // ── controls ──────────────────────────────────────────────────
  for (const [button, delta] of [
    [prev, -1],
    [next, 1],
  ] as const) {
    button.addEventListener('click', () => turn(delta), { signal });
    // Enter kept down would click the button thirty times a second.
    button.addEventListener(
      'keydown',
      (event) => {
        if (!event.repeat || event.key !== 'Enter') return;
        event.preventDefault();
        turn(delta, true);
      },
      { signal },
    );
  }

  // A tap on a page turns it. On touch screens a swipe does too.
  const tap = (x: number) => turn(aim(x));
  view.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerType !== 'mouse') return;
      mouseX = event.clientX;
      // Before the chip reads the label: its listener is on the document, further up.
      if (narrow) labels();
    },
    { signal },
  );
  view.addEventListener('pointerleave', () => (mouseX = -1), { signal });
  // Fingers and pens are read from the pointer itself: after a swipe some browsers
  // leave out the click of the next tap. The click that may follow is then skipped.
  let down: { x: number; y: number; at: number } | null = null;
  let touched = -1e9;
  let scrolled = -1e9;
  window.addEventListener(
    'scroll',
    (event) => {
      // Not while the window is on its way to the book: a second tap during that scroll is a tap.
      if (event.timeStamp > own) scrolled = event.timeStamp;
    },
    { passive: true, signal },
  );
  // While the page is pinched larger, a drag over the book has to move the page, sideways too.
  const pinched = () => (window.visualViewport?.scale ?? 1) > 1.02;
  const onPinch = () => root.classList.toggle('is-pinched', pinched());
  window.visualViewport?.addEventListener('resize', onPinch, { signal });
  onPinch();
  view.addEventListener(
    'pointerdown',
    (event) => {
      // Not the start of a tap or a swipe: a second finger, a touch that only stops the page
      // from scrolling on (the browser sends no click for it either), and anything on a pinched page.
      const plain = event.pointerType !== 'mouse' && event.isPrimary && !pinched() && event.timeStamp - scrolled > 150;
      down = plain ? { x: event.clientX, y: event.clientY, at: event.timeStamp } : null;
    },
    { signal },
  );
  view.addEventListener(
    'pointerup',
    (event) => {
      if (!down) return;
      const dx = event.clientX - down.x;
      const dy = event.clientY - down.y;
      const quick = event.timeStamp - down.at < 700;
      down = null;
      if (!quick) return;
      if (Math.abs(dx) > 36 && Math.abs(dx) > 1.5 * Math.abs(dy)) turn(dx < 0 ? 1 : -1);
      else if (Math.hypot(dx, dy) < 10 && (event.target as Element).closest('[data-leaf]')) tap(event.clientX);
      else return;
      touched = event.timeStamp;
    },
    { signal },
  );
  view.addEventListener('pointercancel', () => (down = null), { signal });
  view.addEventListener(
    'click',
    (event) => {
      if (event.timeStamp - touched < 800) return;
      if ((event.target as Element).closest('[data-leaf]')) tap(event.clientX);
    },
    { signal },
  );

  // The arrow keys turn pages while the book is on the screen.
  const seen = new IntersectionObserver((entries) => {
    for (const entry of entries) inView = entry.isIntersecting;
  });
  seen.observe(view);
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      if (!inView || document.querySelector('dialog[open]')) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      event.preventDefault();
      turn(event.key === 'ArrowRight' ? 1 : -1, event.repeat);
    },
    { signal },
  );

  // Links to a page, like the list of projects under the book. They are taken before the
  // router sees them: it would add a step to the history for every link, and turning a
  // page does not add one.
  const fromHash = () => Number(/^#page-(\d+)$/.exec(location.hash)?.[1]) || 0;
  document.addEventListener(
    'click',
    (event) => {
      const link = (event.target as Element | null)?.closest<HTMLElement>('[data-booklet-goto]');
      if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      goTo(Number(link.dataset.bookletGoto));
      toBook(glide());
      focusBook();
    },
    { signal, capture: true },
  );
  // The address was given another page: by hand, by going back or forward, or by a plain
  // link somewhere on the page.
  const onAddress = () => {
    const page = fromHash();
    if (!page) return;
    if (page !== here() && page !== bound) {
      zoom.close();
      named = page;
      goTo(page);
      toBook(glide());
    }
    // Also when the book is on its way already: a new address makes the browser take the
    // focus off the page, and in Chromium that happens between popstate and hashchange.
    if (!zoom.isOpen()) focusBook();
  };
  window.addEventListener('hashchange', onAddress, { signal });
  // The router takes a click on a plain link to #page-N and changes the address itself.
  // Then the browser sends no hashchange, only popstate.
  window.addEventListener('popstate', onAddress, { signal });

  // ── a closer look ─────────────────────────────────────────────
  const zoom = initZoom({
    count: () => sheets.length,
    current: () => pos.sheet,
    source(index) {
      const sheet = sheets[index]!;
      const two = !sheet.single;
      // It starts with the file that lies on the pages, which is there already.
      const file = lying.sheet === index ? lying.url : pick(sheet);
      const width = sheet.srcs.find(([, url]) => url === file)?.[0] ?? 0;
      const where = `${two ? `Pages ${sheet.first} and ${sheet.first + 1}` : `Page ${sheet.first}`} of ${pages}`;
      const jpeg = sheet.zoom;
      return {
        // The JPEG takes the place of the WebP of its size. Where the book itself shows
        // that WebP (a very large screen), it counts as a little smaller, so that the
        // JPEG is still asked for.
        files: jpeg ? [...sheet.srcs.filter(([size]) => size < jpeg[0]), jpeg] : sheet.srcs,
        small: [jpeg && width >= jpeg[0] ? jpeg[0] - 1 : width, file],
        label: sheet.label,
        pages: `${pad(sheet.first)}${two ? `–${pad(sheet.first + 1)}` : ''} / ${pad(pages)}`,
        // The book behind the dialog cannot be heard, so the description is said here.
        spoken: `${where}. ${sheet.label}`,
        ratio: sheet.ratio,
        flat: sheet.flat,
      };
    },
    go(index) {
      // The book follows without a turn, so it is on the same pages when the view closes.
      queue.length = 0;
      root.style.setProperty('--turn', '0ms');
      if (pos.sheet === lying.sheet) cameFrom = here();
      pos = stopForPage(sheets[index]!.first);
      chrome();
      remember();
      void follow(false);
    },
    onClose() {
      zoomButton?.focus();
      // The pages can be behind: their picture was slow, or it failed. One more try.
      if (lying.sheet !== pos.sheet) void follow(true);
    },
    signal,
  });
  zoomButton?.addEventListener(
    'click',
    () => {
      // During a turn the request waits until the page has landed. Turns that have not
      // started, or that wait for a picture, make way.
      if (busy) {
        wantZoom = true;
        queue.length = 0;
        letGo?.();
      } else {
        // "Did not load" was about a turn. The reader has moved on.
        tell('');
        zoom.open(pos.sheet, pos.view);
      }
    },
    { signal },
  );

  // ── start ─────────────────────────────────────────────────────
  narrow = isNarrow();
  let left = 0; // the page the reader was on earlier in this visit
  try {
    left = Number(sessionStorage.getItem(store)) || 0;
  } catch {
    // No storage, no memory of the place.
  }
  const asked = fromHash();
  // A link to a page brings the book into view. Coming back does not: then the browser
  // puts the window where it was.
  const linked = asked > 0 && !returned;
  kept = Math.max(1, Math.min(pages, Math.round(asked || left) || 1));
  pos = stopForPage(kept);
  // A page that was asked for in the address is the reader's place as well, turned or not.
  if (asked > 0) {
    try {
      sessionStorage.setItem(store, String(kept));
    } catch {
      // No storage, no memory of the place.
    }
  }
  root.style.setProperty('--turn', '0ms');
  measureLead();
  // The sentence for screen readers waits for the picture. Said now, "Loading…" would
  // come after it on a slow line and be the last thing heard.
  chrome({ speak: false });
  const first = pos.sheet;
  const slowStart = window.setTimeout(() => {
    if (!busy && lying.sheet < 0) tell('Loading…');
  }, 250);
  timers.add(slowStart);
  void fetched(first).then((got) => {
    window.clearTimeout(slowStart);
    timers.delete(slowStart);
    if (dead) return;
    if (got === 'late' || got === 'failed' || got === 'left') {
      // Without a first picture there is no book: the plain list takes over, and this
      // script lets go of the links and keys it was holding. Unless a turn has put a
      // picture on the pages in the meantime.
      if (lying.sheet >= 0) return;
      tell('');
      end();
      giveUp();
      return;
    }
    // The reader may have gone on while it was on its way. Then it does not belong on
    // the pages that are open now.
    if (pos.sheet === first && lying.sheet !== first) {
      place(first, got);
      chrome();
    }
    if (!busy && status.textContent === 'Loading…') tell('');
    preload(pos.sheet + 1);
    preload(pos.sheet - 1);
  });
  if (linked) {
    toBook('instant');
    // The keyboard starts at the book as well, not at the top of the page or below the book.
    focusBook();
  }

  const end = () => {
    if (dead) return;
    dead = true;
    control.abort();
    seen.disconnect();
    leadWatch.disconnect();
    cancelAnimationFrame(frame);
    window.clearTimeout(resizeTimer);
    timers.forEach((timer) => window.clearTimeout(timer));
    queue.length = 0;
    zoom.destroy();
  };
  return end;
}
