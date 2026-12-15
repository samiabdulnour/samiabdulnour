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
    // A laptop with a touch screen has a mouse too: the finger gets the mail app, since the label
    // that says "Copied" only follows a mouse.
    let pointer = '';
    const onDown = (event: PointerEvent) => {
      pointer = event.pointerType;
    };
    const onClick = (event: MouseEvent) => {
      // detail is 0 when the click comes from the keyboard or from assistive technology.
      if (!fine.matches || !navigator.clipboard || event.detail === 0 || pointer !== 'mouse') return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigator.clipboard.writeText(link.dataset.copy ?? '').then(
        () => {
          link.dataset.cursorNow = 'Copied :)';
          const chip = document.querySelector<HTMLElement>('[data-cursor-chip]');
          if (chip) {
            chip.textContent = 'Copied :)';
            // After a scroll the label is hidden until the pointer moves: show it where the click was.
            if (!chip.classList.contains('is-on')) {
              chip.style.setProperty('--cx', `${event.clientX + 16}px`);
              chip.style.setProperty('--cy', `${event.clientY + 18}px`);
              chip.classList.add('is-on');
            }
          }
          window.setTimeout(() => delete link.dataset.cursorNow, 1600);
        },
        () => {
          window.location.href = link.href;
        },
      );
    };
    link.addEventListener('pointerdown', onDown);
    link.addEventListener('click', onClick);
    undo.push(() => {
      link.removeEventListener('pointerdown', onDown);
      link.removeEventListener('click', onClick);
    });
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
 * A film that starts by itself costs megabytes nobody asked for. True when the browser says
 * that the visitor wants to save data or that the connection is a slow one (Chrome and its
 * relatives say; Safari and Firefox do not, there the film plays).
 */
function sparing(): boolean {
  const net = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return Boolean(net && (net.saveData || /2g|3g/.test(net.effectiveType ?? '')));
}

/**
 * The films of a project page run silently in a loop while they are on screen, as on the
 * old site. The controls stay, so anyone can stop them. Nothing starts for a visitor who
 * asked for less motion or less data, on a slow connection or in a tab that is not shown,
 * and nothing of a film is fetched before it plays (preload="none" in ProjectPage.astro).
 */
function initFilms(): Cleanup {
  const films = [...document.querySelectorAll<HTMLVideoElement>('video[data-film]')];
  if (!films.length) return none;
  // Chrome starts a film on a click on its picture only once it has fetched some of it, and
  // with preload="none" it has not. So a click that the browser left alone starts the film.
  // The strip at the bottom is the browser's bar: its buttons do their own work.
  const onClick = (event: MouseEvent) => {
    const film = event.currentTarget as HTMLVideoElement;
    if (film.getBoundingClientRect().bottom - event.clientY < 80) return;
    setTimeout(() => {
      if (film.paused && film.readyState === 0) film.play().catch(() => {});
    });
  };
  films.forEach((film) => film.addEventListener('click', onClick));
  const quiet = () => films.forEach((film) => film.removeEventListener('click', onClick));
  if (calm.matches) return quiet;
  // Once the visitor has used the controls, the film is theirs.
  const taken = new WeakSet<HTMLVideoElement>();
  const onScreen = new Set<HTMLVideoElement>();
  const sync = () => {
    const run = !isStill() && !document.hidden && !sparing();
    for (const film of films) {
      if (taken.has(film)) continue;
      if (run && onScreen.has(film)) {
        film.muted = true;
        film.loop = true;
        film.play().catch(() => {});
      } else if (!film.paused) {
        film.pause();
      }
    }
  };
  const seen = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const film = entry.target as HTMLVideoElement;
        if (entry.isIntersecting) onScreen.add(film);
        else onScreen.delete(film);
      }
      sync();
    },
    { threshold: 0.35 },
  );
  // The film that the pointer now down has just taken.
  let fresh: HTMLVideoElement | null = null;
  const onPointer = (event: Event) => {
    const film = event.currentTarget as HTMLVideoElement;
    if (event.type === 'pointerdown') fresh = taken.has(film) ? null : film;
    taken.add(film);
  };
  // A finger that goes down on a film and then scrolls the page has not used the film. The
  // browser calls that touch off, and the film is given back, or it would play on out of sight.
  const onCancel = (event: Event) => {
    if (!fresh || fresh !== event.currentTarget) return;
    taken.delete(fresh);
    fresh = null;
    sync();
  };
  films.forEach((film) => {
    seen.observe(film);
    film.addEventListener('pointerdown', onPointer);
    film.addEventListener('pointercancel', onCancel);
    film.addEventListener('keydown', onPointer);
  });
  // The button in the footer, and the tab going out of sight and coming back.
  document.addEventListener('site:motion', sync);
  document.addEventListener('visibilitychange', sync);
  return () => {
    quiet();
    seen.disconnect();
    document.removeEventListener('site:motion', sync);
    document.removeEventListener('visibilitychange', sync);
    films.forEach((film) => {
      film.removeEventListener('pointerdown', onPointer);
      film.removeEventListener('pointercancel', onCancel);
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

// How the reader came to the page: by a link, or by going back, forward or reloading.
// In the second case the browser puts the window where it was, and nothing should scroll.
let arrival = '';
document.addEventListener('astro:before-preparation', (event) => {
  arrival = (event as Event & { navigationType?: string }).navigationType ?? 'push';
});
function returned(): boolean {
  if (arrival) return arrival === 'traverse';
  const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  return entry?.type === 'reload' || entry?.type === 'back_forward';
}

/**
 * The plain list of the booklet's pages takes over from the book. A link to a page
 * (#page-N) still has to arrive there: the browser looked for it while the list was hidden.
 */
function showList(booklet: HTMLElement) {
  booklet.classList.add('is-fallback');
  // "Loading…" was about the book.
  const status = booklet.querySelector('[data-booklet-status]');
  if (status) status.textContent = '';
  if (/^#page-\d+$/.test(location.hash)) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

function start() {
  // A page is announced more than once: this file starts the first one as soon as it runs
  // and the next ones after the swap, and the router announces each of them again later.
  if (live) return;
  live = true;
  const mine = ++round;
  // The page waited four seconds for this script, gave up and shows itself as without JavaScript (Base.astro).
  const late = !document.documentElement.classList.contains('js');
  // "js" hides what is revealed later. "is-live" tells the page that this script did arrive.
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
    import('./architecton')
      .then(({ initArchitecton }) => {
        if (mine === round && canvas.isConnected) cleanups.push(initArchitecton(canvas));
      })
      // Without it the hero is the still drawing it starts as.
      .catch(() => {});
  }
  const gallery = document.querySelectorAll<HTMLAnchorElement>('a[data-lightbox]');
  if (gallery.length) {
    import('./lightbox')
      .then(({ initLightbox }) => {
        if (mine === round && gallery[0]!.isConnected) cleanups.push(initLightbox([...gallery]));
      })
      // Without it the pictures are plain links to the large files.
      .catch(() => {});
  }
  const booklet = document.querySelector<HTMLElement>('[data-booklet]');
  if (booklet && late) {
    // The plain list of pages is on screen and its pictures are on their way: it stays.
    // The page that gave up has gone to the linked page already (Base.astro), and the
    // reader may have scrolled on since.
    booklet.classList.add('is-fallback');
  } else if (booklet) {
    const back = returned();
    // Until the viewer has arrived the stage is an empty black box. After a moment it says
    // why. When the viewer fails, or has not come for as long as the book waits for a
    // picture, the plain list of pages takes over; a viewer that comes later is left out.
    const status = booklet.querySelector('[data-booklet-status]');
    let listed = false;
    const list = () => {
      if (listed || mine !== round || !booklet.isConnected) return;
      listed = true;
      showList(booklet);
    };
    const slow = window.setTimeout(() => {
      if (status) status.textContent = 'Loading…';
    }, 250);
    const limit = window.setTimeout(list, 20000);
    const settle = () => {
      window.clearTimeout(slow);
      window.clearTimeout(limit);
    };
    cleanups.push(settle);
    import('./booklet')
      .then(({ initBooklet }) => {
        settle();
        if (!listed && mine === round && booklet.isConnected) cleanups.push(initBooklet(booklet, { returned: back, showList }));
      })
      .catch(() => {
        settle();
        list();
      });
  }
}

function stop() {
  live = false;
  round++;
  cleanups.forEach((fn) => fn());
  cleanups = [];
}

// The router announces a page ("astro:page-load") late: the first one when the window has
// loaded, which waits for every picture, and a page it swaps in when the scripts of that
// page have arrived. On the portfolio that is the viewer of the booklet: until it came,
// the heading stayed hidden and nothing said why, and when it never came, for good.
// Nothing here needs either, so a page starts as soon as it is there: the first one when
// the document is parsed (last line), the next ones right after the swap.
document.addEventListener('astro:after-swap', start);
document.addEventListener('astro:page-load', start);
document.addEventListener('astro:before-swap', stop);
// The router gives <html> the attributes of the page it swaps in, and those have no classes.
// "js" and "is-live" go onto the new page before the swap, so that the router puts the
// window back (Back, Forward) in the layout that will be shown: with the classes added
// afterwards, the book appeared above the place and pushed it down. This has to live here
// and not in the inline script of Base.astro: if this file never ran, nothing reveals
// what "js" hides, and the next pages must not be hidden either.
document.addEventListener('astro:before-swap', (event) => {
  (event as Event & { newDocument?: Document }).newDocument?.documentElement.classList.add('js', 'is-live');
});
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
