// Everything interactive that is shared by all pages. Pages are swapped without a
// full reload (Astro's ClientRouter), so each feature is set up on every page load
// and hands back a function that takes it down again before the next swap.

type Cleanup = () => void;

const fine = matchMedia('(hover: hover) and (pointer: fine)');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const none: Cleanup = () => {};

// The visitor can stop everything that moves by itself (the button in the footer).
// The choice is kept, and the class tells every moving part about it.
const STILL = 'is-still';
const isStill = () => document.documentElement.classList.contains(STILL);
function readStill(): boolean {
  try {
    return localStorage.getItem('motion') === 'off';
  } catch {
    return false;
  }
}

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
    const still = isStill();
    for (const band of bands) {
      if (!band.on || !band.half) continue;
      const link = band.el.parentElement;
      const held = (fine.matches && link?.matches(':hover')) || link?.matches(':focus-visible');
      band.slow += ((still ? 0 : held ? 0.2 : 1) - band.slow) * Math.min(1, dt * 6);
      const direction = Math.sign(band.speed) || 1;
      band.x -= (band.speed * band.slow + (still ? 0 : push * direction)) * dt;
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
    // Only on a link: an <svg> with a focus listener of its own becomes a stop for the Tab key.
    const link = host instanceof HTMLAnchorElement ? host : null;
    link?.addEventListener('focus', shuffle);
    undo.push(() => {
      host.removeEventListener('pointerenter', shuffle);
      link?.removeEventListener('focus', shuffle);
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
    const below = event.clientY + 18 + chip.offsetHeight <= window.innerHeight;
    chip.style.setProperty('--cy', `${below ? event.clientY + 18 : event.clientY - 12 - chip.offsetHeight}px`);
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

/**
 * With a mouse, a click on the address copies it and the label at the pointer says so.
 * From the keyboard and on touch the link opens the mail app as usual, and so does a click
 * when the browser will not let the page write to the clipboard.
 */
function initCopy(): Cleanup {
  const undo: Cleanup[] = [];
  document.querySelectorAll<HTMLAnchorElement>('[data-copy]').forEach((link) => {
    const onClick = (event: MouseEvent) => {
      // detail is 0 when the click comes from the keyboard or from assistive technology.
      if (!fine.matches || !navigator.clipboard || event.detail === 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigator.clipboard.writeText(link.dataset.copy ?? '').then(
        () => {
          link.dataset.cursorNow = 'Copied :)';
          const chip = document.querySelector('[data-cursor-chip]');
          if (chip) chip.textContent = 'Copied :)';
          window.setTimeout(() => delete link.dataset.cursorNow, 1600);
        },
        () => {
          window.location.href = link.href;
        },
      );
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
    // Mouse only: a finger that starts a scroll on the tile would fetch the clip for nothing.
    const enter = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') play();
    };
    const focus = () => {
      if (tile.matches(':focus-visible')) play();
    };
    tile.addEventListener('pointerenter', enter);
    tile.addEventListener('pointerleave', stop);
    tile.addEventListener('focus', focus);
    tile.addEventListener('blur', stop);
    undo.push(() => {
      tile.removeEventListener('pointerenter', enter);
      tile.removeEventListener('pointerleave', stop);
      tile.removeEventListener('focus', focus);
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
  let x = -1;
  let y = -1;
  const place = (target: Element | null) => {
    const row = target?.closest<HTMLElement>('[data-hover-row]');
    frame.classList.toggle('is-on', Boolean(row));
    if (!row) return;
    pictures.forEach((picture) => picture.classList.toggle('is-on', picture.dataset.hoverPicture === row.dataset.hoverRow));
    // The picture stays on the side with more room, so it does not run off the screen.
    frame.classList.toggle('is-flipped', x > window.innerWidth * 0.55);
    frame.style.setProperty('--hx', `${x}px`);
    frame.style.setProperty('--hy', `${y}px`);
  };
  const onMove = (event: PointerEvent) => {
    x = event.clientX;
    y = event.clientY;
    place(event.target as Element | null);
  };
  // No pointer event arrives when the rows move under a pointer that stays where it is.
  const onScroll = () => {
    if (x < 0 || !frame.classList.contains('is-on')) return;
    const under = document.elementFromPoint(x, y);
    place(under && list.contains(under) ? under : null);
  };
  const hide = () => {
    x = -1;
    frame.classList.remove('is-on');
  };
  list.addEventListener('pointermove', onMove);
  list.addEventListener('pointerleave', hide);
  window.addEventListener('scroll', onScroll, { passive: true });
  return () => {
    list.removeEventListener('pointermove', onMove);
    list.removeEventListener('pointerleave', hide);
    window.removeEventListener('scroll', onScroll);
  };
}

/** The headline of the hero gets wider as the pointer moves to the right. */
function initStretch(): Cleanup {
  const hero = document.querySelector<HTMLElement>('[data-hero]');
  if (!hero || !fine.matches || calm.matches) return none;
  // In a narrower window the wide headline needs a third line and the whole block would jump.
  const roomy = matchMedia('(min-width: 72rem)');
  const onMove = (event: PointerEvent) => {
    if (!roomy.matches || isStill()) {
      hero.style.removeProperty('--wdth');
      return;
    }
    const t = event.clientX / window.innerWidth;
    hero.style.setProperty('--wdth', (75 + t * 14).toFixed(1));
  };
  hero.addEventListener('pointermove', onMove);
  return () => hero.removeEventListener('pointermove', onMove);
}

/**
 * The films of a project page run silently in a loop while they are on screen, as on the
 * old site. The controls stay, so anyone can stop them; nothing starts for a visitor who
 * asked for less motion.
 */
function initFilms(): Cleanup {
  const films = [...document.querySelectorAll<HTMLVideoElement>('video[data-film]')];
  if (!films.length || calm.matches) return none;
  // Once the visitor has used the controls, the film is theirs.
  const taken = new WeakSet<HTMLVideoElement>();
  const byHand = new WeakSet<HTMLVideoElement>();
  const seen = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const film = entry.target as HTMLVideoElement;
        if (taken.has(film)) continue;
        if (entry.isIntersecting && !isStill()) {
          film.muted = true;
          film.loop = true;
          byHand.delete(film);
          film.play().catch(() => {});
        } else if (!film.paused) {
          byHand.delete(film);
          film.pause();
        }
      }
    },
    { threshold: 0.35 },
  );
  const onPointer = (event: Event) => taken.add(event.currentTarget as HTMLVideoElement);
  films.forEach((film) => {
    seen.observe(film);
    film.addEventListener('pointerdown', onPointer);
    film.addEventListener('keydown', onPointer);
  });
  const onMotion = () => {
    if (!isStill()) return;
    films.forEach((film) => {
      if (!taken.has(film)) film.pause();
    });
  };
  document.addEventListener('site:motion', onMotion);
  return () => {
    seen.disconnect();
    document.removeEventListener('site:motion', onMotion);
    films.forEach((film) => {
      film.removeEventListener('pointerdown', onPointer);
      film.removeEventListener('keydown', onPointer);
    });
  };
}

/** The button in the footer that stops and starts everything that moves by itself. */
function initMotion(): Cleanup {
  const root = document.documentElement;
  root.classList.toggle(STILL, readStill());
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-motion]')];
  const label = () =>
    buttons.forEach((button) => {
      button.textContent = isStill() ? button.dataset.play ?? 'Play motion' : button.dataset.pause ?? 'Pause motion';
    });
  const onClick = () => {
    const still = !isStill();
    root.classList.toggle(STILL, still);
    try {
      localStorage.setItem('motion', still ? 'off' : 'on');
    } catch {
      // The choice then lasts for this page only.
    }
    label();
    document.dispatchEvent(new CustomEvent('site:motion'));
  };
  label();
  buttons.forEach((button) => button.addEventListener('click', onClick));
  return () => buttons.forEach((button) => button.removeEventListener('click', onClick));
}

let cleanups: Cleanup[] = [];
// Counts the starts, so a part that arrives late can tell that its page is no longer the current one.
let round = 0;
let live = false;

function start() {
  // A page is announced more than once: this file starts it as soon as it runs, the router
  // announces it again when the window has loaded, and once more if a link was clicked before that.
  if (live) return;
  live = true;
  const mine = ++round;
  // "js" hides what is revealed later. "is-live" tells the page that this script did arrive (see Base.astro).
  document.documentElement.classList.add('js', 'is-live');
  cleanups = [
    initMotion(),
    initReveal(),
    initMarquees(),
    initMarks(),
    initCursorChip(),
    initCopy(),
    initPreviews(),
    initFilms(),
    initHoverList(),
    initStretch(),
  ];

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
  live = false;
  round++;
  cleanups.forEach((fn) => fn());
  cleanups = [];
}

// The router announces the first page only when the window has loaded, which waits for every
// picture. Nothing here needs them, so the first page starts as soon as the document is parsed.
document.addEventListener('astro:page-load', start);
document.addEventListener('astro:before-swap', stop);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
