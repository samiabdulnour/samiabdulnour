// The portfolio PDF as a booklet you page through.
//
// Ported from the specimen viewer in samiabdulnour/jine-pismo (book-viewer.js):
// two leaves either side of a spine shadow, stacked page edges on the outer
// sides whose depth shows how far into the book you are, and a page turn drawn
// as a fold seen flat from above. The corner is pulled across the spine, the
// sheet folds along a slightly tilted line, and the part past the fold shows the
// next page the right way round, with a soft band of shadow at the crease.
//
// Unlike the specimen, the PDF may hold single pages or spreads. Portrait pages
// are paired the way a printed book is (the cover alone on the right, then 2–3,
// 4–5, ...); a landscape page is taken as a spread and split down the middle.

import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

type PDFDoc = Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>;

/** One page of the book: a whole PDF page, or one half of a spread. */
interface Leaf {
  page: number;
  half: 'full' | 'l' | 'r';
}
/** What lies open: the left and the right leaf (either may be missing on a cover). */
interface View {
  l: Leaf | null;
  r: Leaf | null;
}
/** A rendered page image, in device pixels. */
interface Img {
  canvas: HTMLCanvasElement;
  sx: number;
  w: number;
  h: number;
}

const FLIP_MS = 560;
const TILT = (9 * Math.PI) / 180; // fold-line tilt at mid-turn (the top corner leads)
const calm = matchMedia('(prefers-reduced-motion: reduce)');

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const dpr = () => Math.min(window.devicePixelRatio || 1, 2);

type Pt = [number, number];

// Clip a convex polygon to the half-plane (p - T)·n >= 0 (Sutherland–Hodgman).
function clipPoly(poly: Pt[], T: Pt, n: Pt, keepPositive: boolean): Pt[] {
  const out: Pt[] = [];
  const d = (p: Pt) => ((p[0] - T[0]) * n[0] + (p[1] - T[1]) * n[1]) * (keepPositive ? 1 : -1);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const da = d(a);
    const db = d(b);
    if (da >= 0) out.push(a);
    if (da >= 0 !== db >= 0) {
      const k = da / (da - db);
      out.push([a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])]);
    }
  }
  return out;
}

function pathPoly(ctx: CanvasRenderingContext2D, poly: Pt[]) {
  ctx.beginPath();
  poly.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.closePath();
}

/** Pair the PDF pages into open views, from their shapes. */
function layout(shapes: boolean[]): View[] {
  // shapes[i] is true when page i + 1 is landscape, i.e. a spread
  const views: View[] = [];
  let pending: Leaf | null = null; // a portrait page waiting for its right-hand partner
  shapes.forEach((wide, i) => {
    const page = i + 1;
    if (wide) {
      if (pending) views.push({ l: pending, r: null });
      pending = null;
      views.push({ l: { page, half: 'l' }, r: { page, half: 'r' } });
    } else if (page === 1) {
      views.push({ l: null, r: { page, half: 'full' } }); // front cover
    } else if (pending) {
      views.push({ l: pending, r: { page, half: 'full' } });
      pending = null;
    } else {
      pending = { page, half: 'full' };
    }
  });
  if (pending) views.push({ l: pending, r: null }); // back cover
  return views;
}

export function initBooklet(root: HTMLElement): () => void {
  const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const $stage = q<HTMLElement>('[data-stage]');
  const $book = q<HTMLElement>('[data-book]');
  const $leafL = q<HTMLElement>('[data-leaf="l"]');
  const $leafR = q<HTMLElement>('[data-leaf="r"]');
  const $pgL = q<HTMLCanvasElement>('[data-leaf="l"] canvas');
  const $pgR = q<HTMLCanvasElement>('[data-leaf="r"] canvas');
  const $flip = q<HTMLCanvasElement>('[data-flip]');
  const $deep = q<HTMLElement>('[data-spine-deep]');
  const $stackL = q<HTMLElement>('[data-stack="l"]');
  const $stackR = q<HTMLElement>('[data-stack="r"]');
  const $prev = q<HTMLButtonElement>('[data-prev]');
  const $next = q<HTMLButtonElement>('[data-next]');
  const $status = q<HTMLElement>('[data-status]');
  const $count = q<HTMLElement>('[data-count]');
  const src = root.dataset.src ?? '';
  const key = `booklet:${src}`;

  let alive = true;
  let doc: PDFDoc | null = null;
  let views: View[] = [];
  let ratio = 280 / 220; // single page height / width, read from the PDF
  let at = 0; // index of the open view
  let halfW = 300; // display width of one page (CSS px)
  let flipping = false;
  const queue: number[] = [];
  const cache = new Map<string, HTMLCanvasElement>(); // `${page}:${halfW}` → rendered page

  root.classList.add('is-live');

  // ── geometry ──────────────────────────────────────────────────
  function measure() {
    const availW = $stage.clientWidth - 40;
    const availH = Math.max(320, window.innerHeight - 340);
    halfW = Math.floor(Math.max(120, Math.min(availW / 2, availH / ratio, 620)));
    $book.style.width = `${halfW * 2}px`;
    $book.style.height = `${Math.round(halfW * ratio)}px`;
  }

  // ── rendering ─────────────────────────────────────────────────
  async function render(n: number): Promise<HTMLCanvasElement> {
    const k = `${n}:${halfW}`;
    const hit = cache.get(k);
    if (hit) return hit;
    const page = await doc!.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const dispW = base.width > base.height ? halfW * 2 : halfW;
    const viewport = page.getViewport({ scale: (dispW * dpr()) / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport }).promise;
    cache.set(k, canvas);
    if (cache.size > 14) cache.delete(cache.keys().next().value!);
    return canvas;
  }

  async function imgOf(leaf: Leaf | null): Promise<Img | null> {
    if (!leaf) return null;
    const canvas = await render(leaf.page);
    const w = leaf.half === 'full' ? canvas.width : canvas.width / 2;
    return { canvas, sx: leaf.half === 'r' ? w : 0, w, h: canvas.height };
  }

  function blit(target: HTMLCanvasElement, img: Img) {
    target.width = Math.round(img.w);
    target.height = img.h;
    target.getContext('2d')!.drawImage(img.canvas, img.sx, 0, img.w, img.h, 0, 0, target.width, img.h);
  }

  async function paint(leafEl: HTMLElement, canvas: HTMLCanvasElement, leaf: Leaf | null) {
    const img = await imgOf(leaf);
    leafEl.hidden = !img;
    if (img) blit(canvas, img);
  }

  async function show(i: number) {
    const v = views[i]!;
    await Promise.all([paint($leafL, $pgL, v.l), paint($leafR, $pgR, v.r)]);
    chrome(i);
  }

  function pageLabel(v: View): string {
    const nums = [v.l, v.r].filter(Boolean).map((leaf) => leaf!.page);
    const uniq = [...new Set(nums)];
    return uniq.length > 1 ? `${uniq[0]}–${uniq[1]}` : `${uniq[0]}`;
  }

  // The buttons follow the turn at once; the page stacks only once the leaf has landed.
  function chrome(i: number, stacks = true) {
    const last = views.length - 1;
    if (stacks) {
      $stackL.style.width = `${Math.round(2 + 9 * (i / last))}px`;
      $stackR.style.width = `${Math.round(2 + 9 * ((last - i) / last))}px`;
      $stackL.hidden = !views[i]!.l;
      $stackR.hidden = !views[i]!.r;
    }
    $book.classList.toggle('closed-front', !views[i]!.l);
    $book.classList.toggle('closed-back', !views[i]!.r);
    $prev.disabled = i <= 0;
    $next.disabled = i >= last;
    $count.textContent = `${pageLabel(views[i]!)} / ${doc!.numPages}`;
    try {
      localStorage.setItem(key, String(i));
    } catch {}
  }

  // ── page turn ─────────────────────────────────────────────────
  // Coordinates are CSS px over the whole book: the spine is at x = W, the
  // right page spans [W, 2W]. A backward turn mirrors the geometry, but the
  // page images are always drawn the right way round.
  function drawFold(ctx: CanvasRenderingContext2D, dir: number, t: number, front: Img | null, back: Img | null) {
    const W = halfW;
    const H = Math.round(halfW * ratio);
    const s = ctx.canvas.width / (2 * W);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(s, 0, 0, s, 0, 0);
    if (dir < 0) {
      ctx.translate(2 * W, 0);
      ctx.scale(-1, 1);
    }

    const e = easeInOut(t);
    const lift = Math.sin(Math.PI * t);
    const phi = TILT * lift;
    const T: Pt = [W + W * (1 - e), 0]; // a point on the fold, on the top edge
    const n: Pt = [Math.cos(phi), -Math.sin(phi)]; // unit normal, away from the spine
    const page: Pt[] = [
      [W, 0],
      [2 * W, 0],
      [2 * W, H],
      [W, H],
    ];
    const kept = clipPoly(page, T, n, false); // still flat, shows the front
    const past = clipPoly(page, T, n, true); // past the fold
    const folded = past.map((p): Pt => {
      const d = (p[0] - T[0]) * n[0] + (p[1] - T[1]) * n[1];
      return [p[0] - 2 * d * n[0], p[1] - 2 * d * n[1]];
    });
    const band = W * (0.08 + 0.22 * lift);

    const drawImg = (img: Img | null, x: number, w = W) => {
      ctx.save();
      if (dir < 0) {
        ctx.translate(2 * x + w, 0);
        ctx.scale(-1, 1);
      }
      if (img) ctx.drawImage(img.canvas, img.sx, 0, img.w, img.h, x, 0, w, H);
      else {
        ctx.fillStyle = '#fff';
        ctx.fillRect(x, 0, w, H);
      }
      ctx.restore();
    };
    const grad = (from: Pt, to: Pt, a0: number, a1: number) => {
      const g = ctx.createLinearGradient(from[0], from[1], to[0], to[1]);
      g.addColorStop(0, `rgba(0,0,0,${a0})`);
      g.addColorStop(1, `rgba(0,0,0,${a1})`);
      return g;
    };

    // 1. the part of the sheet still lying flat
    if (kept.length) {
      ctx.save();
      pathPoly(ctx, kept);
      ctx.clip();
      drawImg(front, W);
      ctx.restore();
    }
    // 2. soft shadow the lifted sheet casts on the page being revealed
    if (past.length) {
      ctx.save();
      pathPoly(ctx, past);
      ctx.clip();
      ctx.fillStyle = grad(T, [T[0] + n[0] * band, T[1] + n[1] * band], 0.16 * lift, 0);
      ctx.fillRect(W, 0, W, H);
      ctx.restore();
    }
    // 3. the folded-over part: the next page slides in upright behind the crease
    if (folded.length) {
      const edge = Math.min(...folded.map((p) => p[0]));
      const far = Math.max(...folded.map((p) => p[0]));
      ctx.save();
      pathPoly(ctx, folded);
      ctx.save();
      ctx.shadowColor = `rgba(0,0,0,${0.22 * lift})`;
      ctx.shadowBlur = 14 * lift + 2;
      ctx.shadowOffsetX = -6 * lift * (dir < 0 ? -1 : 1);
      ctx.shadowOffsetY = 4 * lift;
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.restore();
      ctx.clip();
      const x0 = Math.max(0, Math.min(edge, W));
      drawImg(back, x0, Math.max(W, far - x0));
      ctx.fillStyle = grad(T, [T[0] - n[0] * band, T[1] - n[1] * band], 0.22 * lift, 0);
      ctx.fillRect(0, 0, 2 * W, H);
      ctx.restore();
    }
  }

  // Clicks are queued: several taps turn several pages, faster while more are waiting.
  function turn(dir: number) {
    if (!doc) return;
    queue.push(dir);
    if (!flipping) void runQueue();
  }

  async function runQueue() {
    flipping = true;
    while (queue.length && alive) {
      const dir = queue.shift()!;
      await turnOnce(dir, queue.length ? 0.55 : 1);
    }
    flipping = false;
  }

  async function turnOnce(dir: number, speed: number) {
    const to = at + dir;
    if (to < 0 || to >= views.length) {
      queue.length = 0;
      return;
    }
    const cur = views[at]!;
    const nxt = views[to]!;

    if (calm.matches) {
      at = to;
      await show(to);
      return;
    }

    // Under the moving sheet lies the destination's page on the turning side;
    // the other side keeps the current page until the sheet lands on it.
    let front: Img | null;
    let back: Img | null;
    if (dir > 0) {
      [front, back] = await Promise.all([imgOf(cur.r), imgOf(nxt.l)]);
      await paint($leafR, $pgR, nxt.r);
      $leafL.hidden = !cur.l;
    } else {
      [front, back] = await Promise.all([imgOf(cur.l), imgOf(nxt.r)]);
      await paint($leafL, $pgL, nxt.l);
      $leafR.hidden = !cur.r;
    }
    if (!alive) return;

    const H = Math.round(halfW * ratio);
    $flip.width = Math.round(2 * halfW * dpr());
    $flip.height = Math.round(H * dpr());
    const ctx = $flip.getContext('2d')!;
    $flip.hidden = false;
    at = to;
    chrome(to, false);

    const duration = FLIP_MS * speed;
    await new Promise<void>((resolve) => {
      const t0 = performance.now();
      const frame = (now: number) => {
        const t = clamp01((now - t0) / duration);
        drawFold(ctx, dir, t, front, back);
        $deep.style.opacity = (0.8 * Math.sin(Math.PI * t)).toFixed(3);
        if (t < 1 && alive) requestAnimationFrame(frame);
        else resolve();
      };
      requestAnimationFrame(frame);
    });

    $deep.style.opacity = '0';
    await show(to);
    $flip.hidden = true;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, $flip.width, $flip.height);
    prefetch(to + dir);
  }

  function prefetch(i: number) {
    const v = views[i];
    if (v) [v.l, v.r].forEach((leaf) => leaf && void render(leaf.page));
  }

  // ── input ─────────────────────────────────────────────────────
  const onPrev = () => turn(-1);
  const onNext = () => turn(1);
  const onKey = (ev: KeyboardEvent) => {
    const tag = (document.activeElement as HTMLElement | null)?.tagName ?? '';
    if (tag === 'TEXTAREA' || tag === 'INPUT') return;
    if (ev.key === 'ArrowRight') turn(1);
    if (ev.key === 'ArrowLeft') turn(-1);
  };
  // a swipe across the book turns a page, a tap on a leaf turns that leaf
  let downX: number | null = null;
  const onDown = (ev: PointerEvent) => (downX = ev.clientX);
  const onUp = (ev: PointerEvent) => {
    if (downX === null) return;
    const dx = ev.clientX - downX;
    downX = null;
    if (Math.abs(dx) > 40) return turn(dx < 0 ? 1 : -1);
    const r = $book.getBoundingClientRect();
    turn(ev.clientX > r.left + r.width / 2 ? 1 : -1);
  };
  let resizeTimer = 0;
  const onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (!doc || flipping) return;
      measure();
      void show(at);
    }, 200);
  };

  $prev.addEventListener('click', onPrev);
  $next.addEventListener('click', onNext);
  document.addEventListener('keydown', onKey);
  $book.addEventListener('pointerdown', onDown);
  $book.addEventListener('pointerup', onUp);
  window.addEventListener('resize', onResize);

  // ── loading ───────────────────────────────────────────────────
  const task = pdfjs.getDocument({ url: src });
  (async () => {
    try {
      doc = await task.promise;
      if (!alive) return;
      const shapes: boolean[] = [];
      for (let n = 1; n <= doc.numPages; n++) {
        const vp = (await doc.getPage(n)).getViewport({ scale: 1 });
        shapes.push(vp.width > vp.height);
        if (n === 1) {
          ratio = vp.width > vp.height ? vp.height / (vp.width / 2) : vp.height / vp.width;
        }
      }
      views = layout(shapes);
      let start = 0;
      try {
        start = parseInt(localStorage.getItem(key) ?? '0', 10) || 0;
      } catch {}
      at = Math.min(views.length - 1, Math.max(0, start));
      measure();
      await show(at);
      $status.hidden = true;
      $book.hidden = false;
      prefetch(at + 1);
    } catch (err) {
      if (!alive) return;
      $status.hidden = false;
      $status.dataset.state = 'error';
      console.error('Booklet: the PDF did not load', err);
    }
  })();

  return () => {
    alive = false;
    queue.length = 0;
    clearTimeout(resizeTimer);
    $prev.removeEventListener('click', onPrev);
    $next.removeEventListener('click', onNext);
    document.removeEventListener('keydown', onKey);
    $book.removeEventListener('pointerdown', onDown);
    $book.removeEventListener('pointerup', onUp);
    window.removeEventListener('resize', onResize);
    void task.destroy();
    cache.clear();
  };
}
