// Everything interactive that is shared by all pages. Pages are swapped without a
// full reload (Astro's ClientRouter), so each feature is set up on every page load
// and hands back a function that takes it down again before the next swap.

type Cleanup = () => void;

const fine = matchMedia('(hover: hover) and (pointer: fine)');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const none: Cleanup = () => {};

/** Fade things in when they scroll into view. */
function initReveal(): Cleanup {
  const items = document.querySelectorAll<HTMLElement>('[data-reveal]');
  if (!items.length) return none;
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-in');
        observer.unobserve(entry.target);
      }
    },
    { rootMargin: '0px 0px -6% 0px' },
  );
  items.forEach((item) => observer.observe(item));
  return () => observer.disconnect();
}

/** Running bands. They move on their own and are pushed by the scroll, in both directions. */
function initMarquees(): Cleanup {
  const tracks = [...document.querySelectorAll<HTMLElement>('[data-marquee]')];
  if (!tracks.length || calm.matches) return none;

  const bands = tracks.map((el) => ({
    el,
    speed: Number(el.dataset.speed) || 90,
    x: 0,
    half: el.scrollWidth / 2,
    on: false,
    slow: 1,
  }));
  const seen = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const band = bands.find((b) => b.el === entry.target);
      if (band) band.on = entry.isIntersecting;
    }
  });
  bands.forEach((band) => seen.observe(band.el));

  const measure = () => bands.forEach((band) => (band.half = band.el.scrollWidth / 2));
  window.addEventListener('resize', measure);
  document.fonts?.ready.then(measure);

  let push = 0;
  let lastY = window.scrollY;
  const onScroll = () => {
    push += (window.scrollY - lastY) * 14;
    push = Math.max(-2400, Math.min(2400, push));
    lastY = window.scrollY;
  };
  window.addEventListener('scroll', onScroll, { passive: true });

  let frame = 0;
  let last = performance.now();
  const tick = (now: number) => {
    frame = requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    push *= Math.exp(-dt * 4);
    for (const band of bands) {
      if (!band.on || !band.half) continue;
      const hovered = fine.matches && band.el.parentElement?.matches(':hover');
      band.slow += ((hovered ? 0.2 : 1) - band.slow) * Math.min(1, dt * 6);
      const direction = Math.sign(band.speed) || 1;
      band.x -= (band.speed * band.slow + push * direction) * dt;
      band.x = ((band.x % band.half) - band.half) % band.half;
      band.el.style.transform = `translate3d(${band.x.toFixed(2)}px,0,0)`;
    }
  };
  frame = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(frame);
    seen.disconnect();
    window.removeEventListener('resize', measure);
    window.removeEventListener('scroll', onScroll);
  };
}

/** The nine cells of the mark change places when its link is hovered or focused. */
function initMarks(): Cleanup {
  const undo: Cleanup[] = [];
  document.querySelectorAll<SVGElement>('[data-mark]').forEach((mark) => {
    const host = mark.closest('a') ?? mark;
    const cells = [...mark.querySelectorAll<SVGGElement>(':scope > g')];
    const shuffle = () => {
      const slots = cells.map((_, i) => i);
      for (let i = slots.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [slots[i], slots[j]] = [slots[j]!, slots[i]!];
      }
      cells.forEach((cell, i) => {
        cell.style.setProperty('--x', String(slots[i]! % 3));
        cell.style.setProperty('--y', String(Math.floor(slots[i]! / 3)));
      });
    };
    host.addEventListener('pointerenter', shuffle);
    host.addEventListener('focus', shuffle);
    undo.push(() => {
      host.removeEventListener('pointerenter', shuffle);
      host.removeEventListener('focus', shuffle);
    });
  });
  return () => undo.forEach((fn) => fn());
}

/** A label that follows the pointer over anything with data-cursor. Mouse only. */
function initCursorChip(): Cleanup {
  const chip = document.querySelector<HTMLElement>('[data-cursor-chip]');
  if (!chip || !fine.matches) return none;

  const onMove = (event: PointerEvent) => {
    const target = (event.target as Element | null)?.closest<HTMLElement>('[data-cursor]');
    if (!target || event.pointerType !== 'mouse') {
      chip.classList.remove('is-on');
      return;
    }
    const text = target.dataset.cursorNow ?? target.dataset.cursor ?? '';
    if (chip.textContent !== text) chip.textContent = text;
    const flip = event.clientX + 24 + chip.offsetWidth > window.innerWidth;
    chip.style.setProperty('--cx', `${flip ? event.clientX - 14 - chip.offsetWidth : event.clientX + 16}px`);
    chip.style.setProperty('--cy', `${event.clientY + 18}px`);
    chip.classList.add('is-on');
  };
  const hide = () => chip.classList.remove('is-on');

  document.addEventListener('pointermove', onMove);
  document.addEventListener('scroll', hide, { passive: true });
  document.documentElement.addEventListener('pointerleave', hide);
  return () => {
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('scroll', hide);
    document.documentElement.removeEventListener('pointerleave', hide);
  };
}

/** With a mouse, a click on the address copies it. On touch the link opens the mail app as usual. */
function initCopy(): Cleanup {
  const undo: Cleanup[] = [];
  document.querySelectorAll<HTMLAnchorElement>('[data-copy]').forEach((link) => {
    const onClick = (event: MouseEvent) => {
      if (!fine.matches || !navigator.clipboard) return;
      event.preventDefault();
      navigator.clipboard.writeText(link.dataset.copy ?? '').then(() => {
        link.dataset.cursorNow = 'Copied :)';
        link.classList.add('is-copied');
        const chip = document.querySelector('[data-cursor-chip]');
        if (chip) chip.textContent = 'Copied :)';
        window.setTimeout(() => {
          delete link.dataset.cursorNow;
          link.classList.remove('is-copied');
        }, 1600);
      });
    };
    link.addEventListener('click', onClick);
    undo.push(() => link.removeEventListener('click', onClick));
  });
  return () => undo.forEach((fn) => fn());
}

/** Tiles with a film play it silently while the pointer or the focus is on them. */
function initPreviews(): Cleanup {
  const undo: Cleanup[] = [];
  document.querySelectorAll<HTMLVideoElement>('video[data-preview]').forEach((video) => {
    const tile = video.closest('a');
    if (!tile || calm.matches) return;
    const play = () => {
      video.play().then(
        () => video.classList.add('is-playing'),
        () => {},
      );
    };
    const stop = () => {
      video.pause();
      video.classList.remove('is-playing');
    };
    tile.addEventListener('pointerenter', play);
    tile.addEventListener('pointerleave', stop);
    tile.addEventListener('focus', play);
    tile.addEventListener('blur', stop);
    undo.push(() => {
      tile.removeEventListener('pointerenter', play);
      tile.removeEventListener('pointerleave', stop);
      tile.removeEventListener('focus', play);
      tile.removeEventListener('blur', stop);
    });
  });
  return () => undo.forEach((fn) => fn());
}

/** The list on /cooperation/: the picture of the hovered row follows the pointer. */
function initHoverList(): Cleanup {
  const list = document.querySelector<HTMLElement>('[data-hover-list]');
  const frame = document.querySelector<HTMLElement>('[data-hover-frame]');
  if (!list || !frame || !fine.matches) return none;

  const pictures = [...frame.querySelectorAll<HTMLElement>('[data-hover-picture]')];
  const onMove = (event: PointerEvent) => {
    const row = (event.target as Element | null)?.closest<HTMLElement>('[data-hover-row]');
    frame.classList.toggle('is-on', Boolean(row));
    if (!row) return;
    pictures.forEach((picture) => picture.classList.toggle('is-on', picture.dataset.hoverPicture === row.dataset.hoverRow));
    // The picture stays on the side with more room, so it does not run off the screen.
    frame.classList.toggle('is-flipped', event.clientX > window.innerWidth * 0.55);
    frame.style.setProperty('--hx', `${event.clientX}px`);
    frame.style.setProperty('--hy', `${event.clientY}px`);
  };
  const hide = () => frame.classList.remove('is-on');
  list.addEventListener('pointermove', onMove);
  list.addEventListener('pointerleave', hide);
  return () => {
    list.removeEventListener('pointermove', onMove);
    list.removeEventListener('pointerleave', hide);
  };
}

/** The headline of the hero gets wider as the pointer moves to the right. */
function initStretch(): Cleanup {
  const hero = document.querySelector<HTMLElement>('[data-hero]');
  if (!hero || !fine.matches || calm.matches) return none;
  const onMove = (event: PointerEvent) => {
    const t = event.clientX / window.innerWidth;
    hero.style.setProperty('--wdth', (75 + t * 14).toFixed(1));
  };
  hero.addEventListener('pointermove', onMove);
  return () => hero.removeEventListener('pointermove', onMove);
}

let cleanups: Cleanup[] = [];
// Counts the starts, so a part that arrives late can tell that its page is no longer the current one.
let round = 0;

function start() {
  // A page can be announced twice (a click before the first page has finished loading does that).
  stop();
  const mine = ++round;
  cleanups = [initReveal(), initMarquees(), initMarks(), initCursorChip(), initCopy(), initPreviews(), initHoverList(), initStretch()];

  // The heavier parts are only loaded on the pages that use them.
  const canvas = document.querySelector<HTMLCanvasElement>('[data-architecton]');
  if (canvas) {
    import('./architecton').then(({ initArchitecton }) => {
      if (mine === round && canvas.isConnected) cleanups.push(initArchitecton(canvas));
    });
  }
  const gallery = document.querySelectorAll<HTMLAnchorElement>('a[data-lightbox]');
  if (gallery.length) {
    import('./lightbox').then(({ initLightbox }) => {
      if (mine === round && gallery[0]!.isConnected) cleanups.push(initLightbox([...gallery]));
    });
  }
  const booklet = document.querySelector<HTMLElement>('[data-booklet]');
  if (booklet) {
    import('./booklet').then(({ initBooklet }) => {
      if (mine === round && booklet.isConnected) cleanups.push(initBooklet(booklet));
    });
  }
}

function stop() {
  round++;
  cleanups.forEach((fn) => fn());
  cleanups = [];
}

document.addEventListener('astro:page-load', start);
document.addEventListener('astro:before-swap', stop);
