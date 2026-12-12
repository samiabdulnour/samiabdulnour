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
// which reads badly), with a soft band of shadow at the crease. It is drawn frame by
// frame on one canvas laid over the book. The page underneath is swapped as soon as
// the sheet lifts, as in a real book.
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

/** One page of a loaded picture, as a region of its pixels. */
interface Page {
  img: HTMLImageElement;
  sx: number;
  sw: number;
  sh: number;
}

type Point = [number, number];

const FLIP_MS = 560; // one page turn
const PAN_MS = 380; // from the left page to the right one on a narrow screen
const TILT = (9 * Math.PI) / 180; // tilt of the fold at mid-turn (the top corner leads)
const HURRY = 0.55; // turns run faster while more are waiting
const KEEP = 8; // pictures kept ready
const PAPER = '#fff';

const calm = matchMedia('(prefers-reduced-motion: reduce)');
const none: Cleanup = () => {};

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const pad = (value: number) => String(value).padStart(2, '0');
const density = () => Math.min(window.devicePixelRatio || 1, 3);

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

function pathPoly(ctx: CanvasRenderingContext2D, poly: Point[]) {
  ctx.beginPath();
  poly.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.closePath();
}

/**
 * Draw one frame of the fold. Coordinates are CSS pixels over the whole book: the gutter
 * is at x = W, the right page spans [W, 2W]. For a turn backwards the geometry is
 * mirrored, but the pages are always drawn the right way round.
 * `front` is the page being turned, `back` the page that shows on its other side as it
 * folds over. Either can be missing, then it is blank paper.
 */
function drawFold(
  ctx: CanvasRenderingContext2D,
  dir: number,
  t: number,
  front: Page | null,
  back: Page | null,
  W: number,
  H: number,
) {
  const s = ctx.canvas.width / (2 * W);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(s, 0, 0, s, 0, 0);
  if (dir < 0) {
    // Mirror the geometry only.
    ctx.translate(2 * W, 0);
    ctx.scale(-1, 1);
  }

  const lift = Math.sin(Math.PI * t);
  const phi = TILT * lift;
  const fx = W * (1 - easeInOut(t)); // where the fold meets the top edge, counted from the gutter
  const T: Point = [W + fx, 0]; // a point on the fold
  const n: Point = [Math.cos(phi), -Math.sin(phi)]; // unit normal, pointing away from the gutter
  const sheet: Point[] = [
    [W, 0],
    [2 * W, 0],
    [2 * W, H],
    [W, H],
  ];
  const kept = clipPoly(sheet, T, n, false); // still lying flat, shows the front
  const past = clipPoly(sheet, T, n, true); // past the fold
  // Outline of the part that is folded over: the region past the fold, reflected across it.
  const folded = past.map((p): Point => {
    const d = (p[0] - T[0]) * n[0] + (p[1] - T[1]) * n[1];
    return [p[0] - 2 * d * n[0], p[1] - 2 * d * n[1]];
  });
  const band = W * (0.08 + 0.22 * lift); // width of the soft shading at the crease

  // Draw a page upright at x, `w` wide (undoing the mirror of the geometry if there is one).
  const drawPage = (page: Page | null, x: number, w = W) => {
    ctx.save();
    if (dir < 0) {
      ctx.translate(2 * x + w, 0);
      ctx.scale(-1, 1);
    }
    if (page) ctx.drawImage(page.img, page.sx, 0, page.sw, page.sh, x, 0, w, H);
    else {
      ctx.fillStyle = PAPER;
      ctx.fillRect(x, 0, w, H);
    }
    ctx.restore();
  };
  const shade = (from: Point, to: Point, a0: number, a1: number) => {
    const gradient = ctx.createLinearGradient(from[0], from[1], to[0], to[1]);
    gradient.addColorStop(0, `rgba(0,0,0,${a0})`);
    gradient.addColorStop(1, `rgba(0,0,0,${a1})`);
    return gradient;
  };

  // 1. The part of the sheet that still lies flat.
  if (kept.length) {
    ctx.save();
    pathPoly(ctx, kept);
    ctx.clip();
    drawPage(front, W);
    ctx.restore();
  }

  // 2. The soft shadow the lifted sheet casts on the page underneath.
  if (past.length) {
    ctx.save();
    pathPoly(ctx, past);
    ctx.clip();
    ctx.fillStyle = shade(T, [T[0] + n[0] * band, T[1] + n[1] * band], 0.16 * lift, 0);
    ctx.fillRect(W, 0, W, H);
    ctx.restore();
  }

  // 3. The part that is folded over: the next page comes in upright behind the crease.
  if (folded.length) {
    const edge = Math.min(...folded.map((p) => p[0])); // the moving edge of the sheet
    const far = Math.max(...folded.map((p) => p[0])); // how far the tilted crease reaches
    ctx.save();
    pathPoly(ctx, folded);
    ctx.save();
    ctx.shadowColor = `rgba(0,0,0,${0.22 * lift})`;
    ctx.shadowBlur = (14 * lift + 2) * s;
    ctx.shadowOffsetX = -6 * lift * (dir < 0 ? -1 : 1) * s;
    ctx.shadowOffsetY = 4 * lift * s;
    ctx.fillStyle = PAPER;
    ctx.fill();
    ctx.restore();
    ctx.clip();
    // Stretch the page over the whole folded shape, so the slanted crease never
    // reaches past the picture and shows the white behind it.
    const x0 = Math.max(0, Math.min(edge, W));
    drawPage(back, x0, Math.max(W, far - x0));
    // Paper curving at the crease: a little darker at the fold, fading out.
    ctx.fillStyle = shade(T, [T[0] - n[0] * band, T[1] - n[1] * band], 0.22 * lift, 0);
    ctx.fillRect(0, 0, 2 * W, H);
    ctx.restore();
  }
}

/**
 * A closer look at one picture: the largest file in a frame that scrolls. A click or
 * the buttons enlarge it, the mouse drags it around, touch screens scroll and pinch as usual.
 */
function initZoom(options: { count: () => number; current: () => number; source: (index: number) => { large: string; small: string; label: string; pages: string; ratio: number }; go: (index: number) => void; onClose: () => void }) {
  const LEVELS = [1, 1.5, 2, 3, 4];
  const dialog = document.createElement('dialog');
  dialog.className = 'booklet-zoom';
  dialog.setAttribute('aria-label', 'Pages, enlarged');
  dialog.innerHTML = `
    <div class="booklet-zoom__pan" tabindex="0"><img alt="" draggable="false" /></div>
    <div class="booklet-zoom__bar">
      <span class="booklet-zoom__count" aria-live="polite"></span>
      <button type="button" data-zoom-step="-1" aria-label="Previous pages">←</button>
      <button type="button" data-zoom-step="1" aria-label="Next pages">→</button>
      <button type="button" data-zoom-by="-1" aria-label="Smaller">−</button>
      <button type="button" data-zoom-by="1" aria-label="Larger">+</button>
      <button type="button" data-zoom-close aria-label="Close">✕</button>
    </div>`;
  document.body.append(dialog);

  const pan = dialog.querySelector<HTMLElement>('.booklet-zoom__pan')!;
  const image = pan.querySelector('img')!;
  const count = dialog.querySelector<HTMLElement>('.booklet-zoom__count')!;
  const smaller = dialog.querySelector<HTMLButtonElement>('[data-zoom-by="-1"]')!;
  const larger = dialog.querySelector<HTMLButtonElement>('[data-zoom-by="1"]')!;
  const before = dialog.querySelector<HTMLButtonElement>('[data-zoom-step="-1"]')!;
  const after = dialog.querySelector<HTMLButtonElement>('[data-zoom-step="1"]')!;
  let level = 0;

  /** Change the size and keep the point (fx, fy) of the frame, 0 to 1, where it is. */
  function scale(to: number, fx = 0.5, fy = 0.5) {
    const next = Math.max(0, Math.min(LEVELS.length - 1, to));
    const px = (pan.scrollLeft + pan.clientWidth * fx) / pan.scrollWidth;
    const py = (pan.scrollTop + pan.clientHeight * fy) / pan.scrollHeight;
    level = next;
    image.style.width = `${LEVELS[level]! * 100}%`;
    pan.scrollLeft = px * pan.scrollWidth - pan.clientWidth * fx;
    pan.scrollTop = py * pan.scrollHeight - pan.clientHeight * fy;
    smaller.disabled = level === 0;
    larger.disabled = level === LEVELS.length - 1;
    pan.classList.toggle('is-largest', level === LEVELS.length - 1);
  }

  function show(index: number) {
    const source = options.source(index);
    // The file that is on the pages already stands in until the large one has arrived.
    image.style.aspectRatio = String(source.ratio);
    image.style.backgroundImage = `url("${source.small}")`;
    image.src = source.large;
    image.alt = source.label;
    count.textContent = source.pages;
    before.disabled = index <= 0;
    after.disabled = index >= options.count() - 1;
  }

  dialog.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const step = target.closest<HTMLElement>('[data-zoom-step]')?.dataset.zoomStep;
    const by = target.closest<HTMLElement>('[data-zoom-by]')?.dataset.zoomBy;
    if (step) {
      const index = options.current() + Number(step);
      if (index < 0 || index >= options.count()) return;
      options.go(index);
      show(index);
      pan.scrollTo(0, 0);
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
    const frame = pan.getBoundingClientRect();
    const fx = (event.clientX - frame.left) / frame.width;
    const fy = (event.clientY - frame.top) / frame.height;
    if (level === LEVELS.length - 1) scale(0, fx, fy);
    else scale(level + 1, fx, fy);
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === '+' || event.key === '=') scale(level + 1);
    if (event.key === '-') scale(level - 1);
  });
  dialog.addEventListener('close', () => {
    document.documentElement.classList.remove('is-zoomed');
    options.onClose();
  });

  return {
    open(index: number) {
      show(index);
      document.documentElement.classList.add('is-zoomed');
      dialog.showModal();
      // Upright screens start with one page across, the others with the whole spread.
      level = 0;
      image.style.width = '100%';
      scale(pan.clientHeight > pan.clientWidth ? 2 : 0, 0, 0);
      pan.scrollTo(0, 0);
      pan.focus();
    },
    destroy() {
      document.documentElement.classList.remove('is-zoomed');
      dialog.remove();
    },
  };
}

export function initBooklet(root: HTMLElement): Cleanup {
  const find = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector);
  const view = find('[data-booklet-view]');
  const book = find('[data-booklet-book]');
  const leafL = find('[data-leaf="l"]');
  const leafR = find('[data-leaf="r"]');
  const stackL = find('[data-stack="l"]');
  const stackR = find('[data-stack="r"]');
  const flip = find<HTMLCanvasElement>('canvas[data-flip]');
  const deep = find('[data-spine-deep]');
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
    const single = Number(item.dataset.w) < Number(item.dataset.h);
    sheets.push({
      label: item.querySelector('img')?.alt ?? '',
      srcs: srcs.sort((a, b) => a[0] - b[0]),
      single,
      flat: !single && flat.has(index + 1),
      first: pages + 1,
      ratio: Number(item.dataset.w) / Number(item.dataset.h) || 1,
    });
    pages += single ? 1 : 2;
  });
  if (!sheets.length || sheets.some((sheet) => !sheet.srcs.length) || typeof Image.prototype.decode !== 'function') {
    root.classList.add('is-fallback');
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
  const indexOf = (stop: Stop, list = stops()) => list.findIndex((item) => item.sheet === stop.sheet && item.view === stop.view);
  function neighbour(delta: number): Stop | null {
    const list = stops();
    const at = indexOf(pos, list);
    return list[(at < 0 ? indexOf(stopForPage(pageAt(pos)), list) : at) + delta] ?? null;
  }

  // ── pictures ──────────────────────────────────────────────────
  const cache = new Map<string, Promise<Loaded>>();

  /** The smallest file that is still sharp at the size the book has now. */
  function pick(sheet: Sheet): string {
    const spread = book!.offsetWidth * density();
    const need = (sheet.single ? spread / 2 : spread) * 0.9;
    return (sheet.srcs.find(([width]) => width >= need) ?? sheet.srcs[sheet.srcs.length - 1]!)[1];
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
  function place(index: number, loaded: Loaded) {
    const on = sides(index);
    setLeaf('l', on.l ? loaded : null);
    setLeaf('r', on.r ? loaded : null);
  }
  function pageOf(loaded: Loaded, index: number, side: Side): Page | null {
    const img = loaded[side];
    if (!img) return null;
    const single = sheets[index]!.single;
    const sw = single ? img.naturalWidth : img.naturalWidth / 2;
    return { img, sx: single || side === 'l' ? 0 : sw, sw, sh: img.naturalHeight };
  }

  // ── what surrounds the pages ──────────────────────────────────
  function tell(message: string) {
    status!.textContent = message;
    status!.hidden = !message;
  }

  /**
   * The position of the book, the buttons and the counter follow a turn at once.
   * The page edges are only brought up to date once the sheet has landed.
   */
  function chrome({ stacks = true } = {}) {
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
    book!.classList.toggle('is-flat', sheet.flat || sheet.single);
    book!.dataset.view = pos.view;

    const list = stops();
    const at = indexOf(pos, list);
    const first = at <= 0;
    const end = at === list.length - 1;
    prev!.setAttribute('aria-disabled', String(first));
    next!.setAttribute('aria-disabled', String(end));
    leafL!.dataset.cursor = first ? 'Open →' : '← Back';
    leafR!.dataset.cursor = end ? '← Back' : 'Next →';

    const page = pageAt(pos);
    const pair = pos.view === 'both' && !sheet.single;
    count!.textContent = `${pad(page)}${pair ? `–${pad(page + 1)}` : ''} / ${pad(pages)}`;
    say!.textContent = `${pair ? `Pages ${page} and ${page + 1}` : `Page ${page}`} of ${pages}. ${sheet.label}`;
  }

  /** Keep the place: in the address, so it can be passed on, and for coming back in the same visit. */
  function remember() {
    const page = pageAt(pos);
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
      chrome();
      remember();
      await pause(ms);
      return;
    }

    const dir = to.sheet > from.sheet ? 1 : -1;
    const slow = window.setTimeout(() => tell('Loading…'), 250);
    timers.add(slow);
    let cur: Loaded;
    let nxt: Loaded;
    try {
      [cur, nxt] = await Promise.all([load(from.sheet), load(to.sheet)]);
    } catch {
      queue.length = 0;
      if (!dead) tell('This page did not load. Try again, or open the PDF.');
      return;
    } finally {
      window.clearTimeout(slow);
      timers.delete(slow);
    }
    if (dead) return;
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
    const a = sides(from.sheet);
    const b = sides(to.sheet);
    const front = a[turning] ? pageOf(cur, from.sheet, turning) : null;
    const back = b[other] ? pageOf(nxt, to.sheet, other) : null;

    const W = book!.offsetWidth / 2;
    const H = book!.offsetHeight;
    // The moving sheet does not need every pixel of a large screen.
    const s = Math.max(1, Math.min(density(), 2600 / (2 * W)));
    flip!.width = Math.round(2 * W * s);
    flip!.height = Math.round(H * s);
    const ctx = flip!.getContext('2d');
    if (!ctx) {
      pos = to;
      place(to.sheet, nxt);
      chrome();
      remember();
      return;
    }
    ctx.imageSmoothingQuality = 'high';
    drawFold(ctx, dir, 0, front, back, W, H);
    flip!.hidden = false;

    // Underneath the moving sheet lies the page of the spread we are turning to.
    // The other side keeps the current page until the sheet has landed on it.
    setLeaf(turning, b[turning] ? nxt : null);
    setLeaf(other, a[other] ? cur : null);

    const duration = FLIP_MS * speed;
    root.style.setProperty('--turn', `${duration}ms`);
    pos = to;
    chrome({ stacks: false });
    remember();

    await new Promise<void>((resolve) => {
      const t0 = performance.now();
      const tick = (now: number) => {
        if (dead) return resolve();
        const t = clamp01((now - t0) / duration);
        drawFold(ctx, dir, t, front, back, W, H);
        deep!.style.opacity = (0.8 * Math.sin(Math.PI * t)).toFixed(3);
        if (t < 1) frame = requestAnimationFrame(tick);
        else resolve();
      };
      frame = requestAnimationFrame(tick);
    });
    if (dead) return;

    deep!.style.opacity = '0';
    place(to.sheet, nxt);
    chrome();
    flip!.hidden = true;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, flip!.width, flip!.height);
    preload(to.sheet + dir);
  }

  // Clicks are queued: several taps turn several pages, one after another.
  const queue: Array<() => Stop | null> = [];
  let busy = false;
  let stale = false;
  function ask(target: () => Stop | null) {
    queue.push(target);
    if (!busy) void run();
  }
  async function run() {
    busy = true;
    while (queue.length && !dead) {
      const target = queue.shift()!();
      if (!target) {
        queue.length = 0;
        break;
      }
      await step(target, queue.length ? HURRY : 1);
    }
    busy = false;
    if (stale && !dead) settle();
  }
  const turn = (delta: number) => ask(() => neighbour(delta));
  const goTo = (page: number) => ask(() => stopForPage(page));

  /** Without a turn: put the book on a picture as it is. */
  async function show(index: number) {
    const loaded = await load(index);
    if (!dead && pos.sheet === index) place(index, loaded);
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
      pos = stopForPage(pageAt(pos));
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
  prev.addEventListener('click', () => turn(-1), { signal });
  next.addEventListener('click', () => turn(1), { signal });

  // A tap on a page turns it. On touch screens a swipe does too.
  function tap(x: number) {
    const list = stops();
    const at = indexOf(pos, list);
    const box = view!.getBoundingClientRect();
    // On the first page every tap opens the book, on the last one every tap goes back.
    if (at <= 0) turn(1);
    else if (at === list.length - 1) turn(-1);
    else turn(x > box.left + box.width / 2 ? 1 : -1);
  }
  // Fingers and pens are read from the pointer itself: after a swipe some browsers
  // leave out the click of the next tap. The click that may follow is then skipped.
  let down: { x: number; y: number; at: number } | null = null;
  let touched = -1e9;
  view.addEventListener(
    'pointerdown',
    (event) => {
      down = event.pointerType === 'mouse' ? null : { x: event.clientX, y: event.clientY, at: event.timeStamp };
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
      turn(event.key === 'ArrowRight' ? 1 : -1);
    },
    { signal },
  );

  // Links to a page, like the list of projects under the book.
  const fromHash = () => Number(/^#page-(\d+)$/.exec(location.hash)?.[1]) || 0;
  document.addEventListener(
    'click',
    (event) => {
      const link = (event.target as Element | null)?.closest<HTMLElement>('[data-booklet-goto]');
      if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      goTo(Number(link.dataset.bookletGoto));
      root.scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth', block: 'start' });
    },
    { signal },
  );
  window.addEventListener(
    'hashchange',
    () => {
      const page = fromHash();
      if (page && page !== pageAt(pos)) goTo(page);
    },
    { signal },
  );

  // ── a closer look ─────────────────────────────────────────────
  const zoom = initZoom({
    count: () => sheets.length,
    current: () => pos.sheet,
    source(index) {
      const sheet = sheets[index]!;
      return {
        large: sheet.srcs[sheet.srcs.length - 1]![1],
        small: pick(sheet),
        label: sheet.label,
        pages: `${pad(sheet.first)}${sheet.single ? '' : `–${pad(sheet.first + 1)}`} / ${pad(pages)}`,
        ratio: sheet.ratio,
      };
    },
    go(index) {
      // The book follows without a turn, so it is on the same pages when the view closes.
      queue.length = 0;
      root.style.setProperty('--turn', '0ms');
      pos = stopForPage(sheets[index]!.first);
      chrome();
      remember();
      show(index).catch(() => {});
    },
    onClose: () => zoomButton?.focus(),
  });
  zoomButton?.addEventListener(
    'click',
    () => {
      if (!busy) zoom.open(pos.sheet);
    },
    { signal },
  );

  // ── start ─────────────────────────────────────────────────────
  narrow = isNarrow();
  let start = fromHash();
  const linked = start > 0;
  if (!start) {
    try {
      start = Number(sessionStorage.getItem(store)) || 1;
    } catch {
      start = 1;
    }
  }
  pos = stopForPage(start);
  root.style.setProperty('--turn', '0ms');
  chrome();
  const slowStart = window.setTimeout(() => tell('Loading…'), 250);
  timers.add(slowStart);
  load(pos.sheet)
    .then((loaded) => {
      if (dead) return;
      place(pos.sheet, loaded);
      root.classList.add('is-ready');
      tell('');
      preload(pos.sheet + 1);
      preload(pos.sheet - 1);
    })
    .catch(() => {
      // Without the first picture there is no book. The plain list takes over.
      if (!dead) root.classList.add('is-fallback');
    })
    .finally(() => {
      window.clearTimeout(slowStart);
      timers.delete(slowStart);
    });
  if (linked) root.scrollIntoView({ behavior: 'instant', block: 'start' });

  return () => {
    dead = true;
    control.abort();
    seen.disconnect();
    cancelAnimationFrame(frame);
    window.clearTimeout(resizeTimer);
    timers.forEach((timer) => window.clearTimeout(timer));
    queue.length = 0;
    zoom.destroy();
  };
}
