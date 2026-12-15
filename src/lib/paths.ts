const base = import.meta.env.BASE_URL.replace(/\/$/, '');

/** Prefix a root-relative path with the base path (previews run under a sub-path). */
export function withBase(path: string): string {
  return `${base}${path}`;
}

/** True for links that leave the site. */
export function isExternal(href: string): boolean {
  return /^(https?:)?\/\//.test(href);
}
