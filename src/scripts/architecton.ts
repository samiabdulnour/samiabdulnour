// The hero of the home page: architectons in the spirit of Sami's Digital Malevich (2018).
// Boxes are composed at random, drawn with flat colours that depend only on the
// direction a face looks in, and they keep changing: now and then a box moves on,
// a click rebuilds everything. A tiny software rasteriser with a depth buffer draws
// them at a low resolution, the canvas is then scaled up with hard pixels.

type Vec3 = [number, number, number];

interface Box {
  c: Vec3; // centre
  h: Vec3; // half size
  r: number; // turn around the vertical axis
  tc: Vec3; // where it is heading
  th: Vec3;
  tr: number;
  pace: number; // every box moves at its own speed
}

// One entry is black, the colour of the background: faces that look that way read as
// holes, as in the film. The list is turned on every rebuild, so the hole moves around.
const PALETTE = ['#eaff00', '#47ffb9', '#ff4747', '#000000', '#5b2bff', '#ef8633', '#ee8a99', '#ffffff'];
const TURNS = [0, 0, 0, 0, Math.PI / 2, Math.PI / 4, -Math.PI / 6, Math.PI / 12];
const BOXES = 38;
const DISTANCE = 7;

// Corner order: bit 0 is x, bit 1 is y, bit 2 is z.
const FACES: { corners: [number, number, number, number]; normal: Vec3 }[] = [
  { corners: [1, 3, 7, 5], normal: [1, 0, 0] },
  { corners: [0, 4, 6, 2], normal: [-1, 0, 0] },
  { corners: [2, 6, 7, 3], normal: [0, 1, 0] },
  { corners: [0, 1, 5, 4], normal: [0, -1, 0] },
  { corners: [4, 5, 7, 6], normal: [0, 0, 1] },
  { corners: [0, 2, 3, 1], normal: [0, 0, -1] },
];

const rand = (min: number, max: number) => min + Math.random() * (max - min);
const pick = <T,>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)]!;
const sign = () => (Math.random() < 0.5 ? -1 : 1);

/** Hex colour to the 32-bit value an ImageData buffer expects (little endian ABGR). */
function abgr(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return (0xff000000 | ((n & 0xff) << 16) | (n & 0xff00) | (n >> 16)) >>> 0;
}

/** A random place for box number `i`. The first ones are the big masses, then bars, then thin slabs. */
function place(i: number, tall: boolean): Pick<Box, 'tc' | 'th' | 'tr'> {
  const axis = Math.floor(Math.random() * 3);
  let th: Vec3;
  let tc: Vec3;

  if (i === 0) {
    // The spine: a tower or a long low block.
    th = tall ? [rand(0.3, 0.5), rand(1.1, 1.6), rand(0.3, 0.5)] : [rand(1.2, 1.7), rand(0.28, 0.45), rand(0.4, 0.6)];
    tc = [0, 0, 0];
    return { tc, th, tr: 0 };
  }

  if (i < 9) {
    // Masses that lean on the spine.
    th = [rand(0.18, 0.5), rand(0.18, 0.5), rand(0.18, 0.5)];
    th[axis] = rand(0.5, 1.1);
    tc = [rand(-0.7, 0.7), rand(-0.9, 0.9), rand(-0.7, 0.7)];
  } else if (i < 30) {
    // Thin bars.
    th = [rand(0.03, 0.11), rand(0.03, 0.11), rand(0.03, 0.11)];
    th[axis] = rand(0.3, 1.3);
    tc = [rand(-1.3, 1.3), rand(-1.4, 1.4), rand(-1.3, 1.3)];
  } else {
    // Flat planes further out.
    th = [rand(0.3, 0.85), rand(0.3, 0.85), rand(0.3, 0.85)];
    th[axis] = 0.015;
    tc = [rand(-1.3, 1.3), rand(-1.1, 1.1), rand(-1.3, 1.3)];
    tc[axis] = sign() * rand(0.5, 1.5);
  }
  return { tc, th, tr: pick(TURNS) };
}

export function initArchitecton(canvas: HTMLCanvasElement): () => void {
  const hero = canvas.closest<HTMLElement>('[data-hero]') ?? canvas;
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};

  // Nothing moves by itself for a visitor who asked for less motion, in the system
  // settings or with the button in the footer (site.ts). Dragging still works.
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const root = document.documentElement;
  let still = calm || root.classList.contains('is-still');
  const colours = PALETTE.map(abgr);
  let shift = Math.floor(Math.random() * colours.length);
  let tall = Math.random() < 0.5;

  const boxes: Box[] = Array.from({ length: BOXES }, (_, i) => ({
    c: [0, 0, 0],
    h: [0, 0, 0],
    r: 0,
    ...place(i, tall),
    pace: rand(2.2, 6),
  }));

  // Drawing buffers, rebuilt on resize.
  let W = 0;
  let H = 0;
  let image: ImageData | undefined;
  let pixels = new Uint32Array(0);
  let depth = new Float32Array(0);
  let cellSize = 4;

  function resize() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    cellSize = rect.width >= 900 ? 5 : 3;
    W = Math.max(1, Math.round(rect.width / cellSize));
    H = Math.max(1, Math.round(rect.height / cellSize));
    canvas.width = W;
    canvas.height = H;
    image = ctx!.createImageData(W, H);
    pixels = new Uint32Array(image.data.buffer);
    depth = new Float32Array(W * H);
    // A new size empties the canvas. Fill it again before this frame is painted.
    if (frame) {
      dirty = false;
      draw();
    } else {
      dirty = true;
    }
  }

  // Camera.
  let yaw = 0.6;
  let pitch = 0.48; // seen from above
  let lookX = 0; // small parallax from the pointer
  let lookY = 0;
  let lookTX = 0;
  let lookTY = 0;
  let spin = 0; // leftover speed after a drag

  // Squares that light up under the pointer.
  const trail: { x: number; y: number; life: number; colour: number }[] = [];

  let dirty = true;

  function triangle(x0: number, y0: number, w0: number, x1: number, y1: number, w1: number, x2: number, y2: number, w2: number, colour: number) {
    const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (area === 0) return;
    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
    const inv = 1 / area;
    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const a = ((x1 - px) * (y2 - py) - (x2 - px) * (y1 - py)) * inv;
        const b = ((x2 - px) * (y0 - py) - (x0 - px) * (y2 - py)) * inv;
        const c = 1 - a - b;
        if (a < 0 || b < 0 || c < 0) continue;
        const w = a * w0 + b * w1 + c * w2;
        const i = y * W + x;
        if (w > depth[i]!) {
          depth[i] = w;
          pixels[i] = colour;
        }
      }
    }
  }

  // Corners of the current box: on screen (sx, sy, 1/depth) and in camera space (vx, vy, vz).
  const sx = new Float32Array(8);
  const sy = new Float32Array(8);
  const sw = new Float32Array(8);
  const vx = new Float32Array(8);
  const vy = new Float32Array(8);
  const vz = new Float32Array(8);

  function draw() {
    if (!image) return;
    pixels.fill(0);
    depth.fill(0);

    const wide = W > H * 1.1;
    const originX = W * (wide ? 0.72 : 0.5);
    const originY = H * (wide ? 0.4 : 0.3);
    const unit = wide ? Math.min(W * 0.115, H * 0.19) : Math.min(W * 0.24, H * 0.14);
    const focal = unit * DISTANCE;

    const cy = Math.cos(yaw + lookX);
    const sy_ = Math.sin(yaw + lookX);
    const cp = Math.cos(pitch + lookY);
    const sp = Math.sin(pitch + lookY);

    for (const box of boxes) {
      if (box.h[0] < 0.002 && box.h[1] < 0.002) continue;
      const cr = Math.cos(box.r);
      const sr = Math.sin(box.r);
      let behind = false;

      for (let k = 0; k < 8; k++) {
        const lx = k & 1 ? box.h[0] : -box.h[0];
        const ly = k & 2 ? box.h[1] : -box.h[1];
        const lz = k & 4 ? box.h[2] : -box.h[2];
        // Turn of the box, then its place in the world.
        const wx = lx * cr + lz * sr + box.c[0];
        const wy = ly + box.c[1];
        const wz = -lx * sr + lz * cr + box.c[2];
        // Camera: turn around the vertical axis, then tilt so the tops come into view.
        const x1 = wx * cy + wz * sy_;
        const z1 = -wx * sy_ + wz * cy;
        const y2 = wy * cp + z1 * sp;
        const z2 = -wy * sp + z1 * cp + DISTANCE;
        if (z2 < 0.5) behind = true;
        vx[k] = x1;
        vy[k] = y2;
        vz[k] = z2;
        sx[k] = originX + (focal * x1) / z2;
        sy[k] = originY - (focal * y2) / z2;
        sw[k] = 1 / z2;
      }
      if (behind) continue;

      for (const face of FACES) {
        const [a, b, c, d] = face.corners;
        // Where the face looks, in the world and then as the camera sees it.
        const nx = face.normal[0] * cr + face.normal[2] * sr;
        const ny = face.normal[1];
        const nz = -face.normal[0] * sr + face.normal[2] * cr;
        const nz1 = -nx * sy_ + nz * cy;
        const cnx = nx * cy + nz * sy_;
        const cny = ny * cp + nz1 * sp;
        const cnz = -ny * sp + nz1 * cp;
        // Faces that look away from the camera are skipped. The camera sits at the origin.
        if (cnx * (vx[a]! + vx[c]!) + cny * (vy[a]! + vy[c]!) + cnz * (vz[a]! + vz[c]!) >= 0) continue;
        // The colour depends only on where the face looks.
        let index: number;
        if (ny !== 0) {
          index = ny > 0 ? 0 : 5;
        } else {
          const sector = Math.round(((Math.atan2(nz, nx) + Math.PI) / (Math.PI * 2)) * 24) % 24;
          index = 1 + (sector % (colours.length - 1));
        }
        const colour = colours[(index + shift) % colours.length]!;
        triangle(sx[a]!, sy[a]!, sw[a]!, sx[b]!, sy[b]!, sw[b]!, sx[c]!, sy[c]!, sw[c]!, colour);
        triangle(sx[a]!, sy[a]!, sw[a]!, sx[c]!, sy[c]!, sw[c]!, sx[d]!, sy[d]!, sw[d]!, colour);
      }
    }

    // The trail sits on top of everything, on a coarse grid.
    const cell = 3;
    for (const dot of trail) {
      const size = dot.life > 0.25 ? cell : cell - 1;
      for (let y = dot.y; y < dot.y + size && y < H; y++) {
        for (let x = dot.x; x < dot.x + size && x < W; x++) {
          if (x >= 0 && y >= 0) pixels[y * W + x] = dot.colour;
        }
      }
    }

    ctx!.putImageData(image, 0, 0);
  }

  function rebuild() {
    tall = !tall;
    shift = (shift + 1 + Math.floor(Math.random() * (colours.length - 1))) % colours.length;
    boxes.forEach((box, i) => Object.assign(box, place(i, tall)));
    if (still) settle();
    dirty = true;
  }

  /** Jump to the targets, for visitors who asked for less motion. */
  function settle() {
    for (const box of boxes) {
      box.c = [...box.tc];
      box.h = [...box.th];
      box.r = box.tr;
    }
  }

  // Pointer: move to look around a little, drag to turn, click to rebuild.
  let dragging = false;
  let pointer = -1; // the one pointer that drags
  let moved = 0;
  let lastX = 0;
  let lastY = 0;
  let lastMove = 0;

  let last = 0;
  let nextChange = 2.5;
  let frame = 0;
  let visible = true;

  function tick(now: number) {
    frame = requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
    last = now;
    if (!visible || document.hidden) return;

    if (!still) {
      // The structure never stays as it is: one box at a time moves on.
      nextChange -= dt;
      if (nextChange <= 0) {
        nextChange = rand(0.9, 2.2);
        const i = 1 + Math.floor(Math.random() * (BOXES - 1));
        Object.assign(boxes[i]!, place(i, tall));
      }
      for (const box of boxes) {
        const k = 1 - Math.exp(-dt * box.pace);
        for (let a = 0; a < 3; a++) {
          box.c[a]! += (box.tc[a]! - box.c[a]!) * k;
          box.h[a]! += (box.th[a]! - box.h[a]!) * k;
        }
        box.r += (box.tr - box.r) * k;
      }
      if (!dragging) {
        yaw += dt * 0.09 + spin * dt;
        spin *= Math.exp(-dt * 2.5);
      }
      const ease = 1 - Math.exp(-dt * 5);
      lookX += (lookTX - lookX) * ease;
      lookY += (lookTY - lookY) * ease;
      dirty = true;
    }

    for (let i = trail.length - 1; i >= 0; i--) {
      trail[i]!.life -= dt;
      if (trail[i]!.life <= 0) trail.splice(i, 1);
      dirty = true;
    }

    if (dirty) {
      dirty = false;
      draw();
    }
  }

  function onDown(event: PointerEvent) {
    if ((event.target as Element).closest('a')) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (dragging) {
      // A second finger: that is a pinch, not a drag.
      dragging = false;
      return;
    }
    dragging = true;
    pointer = event.pointerId;
    moved = 0;
    lastX = event.clientX;
    lastY = event.clientY;
    spin = 0;
  }

  function onMove(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    // The release of the button can happen where the page does not hear it.
    if (dragging && event.pointerType === 'mouse' && event.buttons === 0) dragging = false;
    if (dragging) {
      if (event.pointerId !== pointer) return;
      const dx = event.clientX - lastX;
      const dy = event.clientY - lastY;
      moved += Math.abs(dx) + Math.abs(dy);
      yaw += dx * 0.006;
      pitch = Math.min(1.3, Math.max(-0.4, pitch + dy * 0.004));
      const now = performance.now();
      spin = (dx * 0.006) / Math.max(0.008, (now - lastMove) / 1000);
      spin = Math.max(-4, Math.min(4, spin));
      lastMove = now;
      lastX = event.clientX;
      lastY = event.clientY;
    } else if (event.pointerType === 'mouse') {
      lookTX = ((event.clientX - rect.left) / rect.width - 0.5) * 0.5;
      lookTY = ((event.clientY - rect.top) / rect.height - 0.5) * 0.3;
    }
    if (event.pointerType === 'mouse' && !still) {
      const cell = 3;
      const x = Math.floor((event.clientX - rect.left) / cellSize / cell) * cell + Math.round(rand(-2, 2)) * cell;
      const y = Math.floor((event.clientY - rect.top) / cellSize / cell) * cell + Math.round(rand(-2, 2)) * cell;
      trail.push({ x, y, life: rand(0.25, 0.7), colour: pick(colours) });
      if (trail.length > 90) trail.shift();
    }
    dirty = true;
  }

  function onUp(event: PointerEvent) {
    if (!dragging || event.pointerId !== pointer) return;
    dragging = false;
    if (event.type === 'pointercancel') return;
    if (moved < 6 && !(event.target as Element).closest('a')) rebuild();
    if (performance.now() - lastMove > 120) spin = 0;
  }

  function onLeave() {
    lookTX = 0;
    lookTY = 0;
  }

  function onMotion() {
    still = calm || root.classList.contains('is-still');
    if (still) {
      settle();
      trail.length = 0;
    }
    dirty = true;
  }

  hero.addEventListener('pointerdown', onDown);
  hero.addEventListener('pointermove', onMove);
  hero.addEventListener('pointerleave', onLeave);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  document.addEventListener('site:motion', onMotion);

  const sizes = new ResizeObserver(resize);
  sizes.observe(canvas);
  const seen = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? true;
  });
  seen.observe(canvas);

  resize();
  if (still) settle();
  frame = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(frame);
    sizes.disconnect();
    seen.disconnect();
    hero.removeEventListener('pointerdown', onDown);
    hero.removeEventListener('pointermove', onMove);
    hero.removeEventListener('pointerleave', onLeave);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    document.removeEventListener('site:motion', onMotion);
  };
}
