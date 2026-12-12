import contact from '../data/contact.json';

export const site = {
  name: 'SAMÍ',
  person: 'Samí Abdulnour',
  // New line for the home page. Sami's own words, not from the old site.
  tagline: 'Creative solutions for everything',
  email: contact.email,
  phone: contact.phone,
};

/** The current PDF portfolio, shown as a booklet on /portfolio/. From Dropbox: /01 WORK/02 PORTFOLIO/2026_AUSTRALIE 2. */
export const portfolio = {
  title: 'Samí Abdulnour, portfolio 2026',
  pdf: '/portfolio/sami-abdulnour-portfolio-2026.pdf',
};

export const nav = [
  { label: 'Works', href: '/' },
  { label: 'Portfolio', href: '/portfolio/' },
  { label: 'About', href: '/about/' },
  { label: 'Contact', href: '/contact/' },
];

/** "00420721202705" reads better as "+420 721 202 705". The number itself is unchanged. */
export function formatPhone(phone: string): string {
  const digits = phone.replace(/^00/, '+');
  const match = digits.match(/^(\+\d{3})(\d{3})(\d{3})(\d{3})$/);
  return match ? match.slice(1).join(' ') : phone;
}
