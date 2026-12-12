// Full-screen viewer for the pictures of a project. Without JavaScript the
// thumbnails are plain links to the large files, this only takes those links over.

export function initLightbox(links: HTMLAnchorElement[]): () => void {
  const dialog = document.createElement('dialog');
  dialog.className = 'lightbox';
  dialog.setAttribute('aria-label', 'Picture viewer');
  dialog.innerHTML = `
    <img class="lightbox__image" alt="" />
    <div class="lightbox__bar">
      <span class="lightbox__count" aria-live="polite"></span>
      <button type="button" data-step="-1" aria-label="Previous picture">←</button>
      <button type="button" data-step="1" aria-label="Next picture">→</button>
      <button type="button" data-close aria-label="Close">✕</button>
    </div>`;
  document.body.append(dialog);

  const image = dialog.querySelector<HTMLImageElement>('.lightbox__image')!;
  const count = dialog.querySelector<HTMLElement>('.lightbox__count')!;
  let current = 0;

  function show(index: number) {
    current = (index + links.length) % links.length;
    const link = links[current]!;
    image.src = link.href;
    image.alt = link.querySelector('img')?.alt ?? '';
    count.textContent = `${String(current + 1).padStart(2, '0')} / ${String(links.length).padStart(2, '0')}`;
    // Have the next one ready.
    const next = links[(current + 1) % links.length];
    if (next && links.length > 1) new Image().src = next.href;
  }

  const onLink = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    show(links.indexOf(event.currentTarget as HTMLAnchorElement));
    dialog.showModal();
  };
  links.forEach((link) => link.addEventListener('click', onLink));

  dialog.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const step = target.closest<HTMLElement>('[data-step]')?.dataset.step;
    if (step) show(current + Number(step));
    else if (target === dialog || target.closest('[data-close]')) dialog.close();
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') show(current + 1);
    if (event.key === 'ArrowLeft') show(current - 1);
  });
  // Back on the page, the thumbnail that was last shown gets the focus.
  dialog.addEventListener('close', () => links[current]?.focus());

  return () => {
    links.forEach((link) => link.removeEventListener('click', onLink));
    dialog.remove();
  };
}
