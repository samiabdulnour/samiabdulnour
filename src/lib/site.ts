import contact from '../data/contact.json';

export const site = {
  name: 'SAMÍ',
  person: 'Samí Abdulnour',
  // New line for the home page. Sami's own words, not from the old site.
  tagline: 'Creative solutions for everything',
  email: contact.email,
  phone: contact.phone,
};

export const nav = [
  { label: 'Works', href: '/' },
  { label: 'Portfolio', href: '/portfolio/' },
  { label: 'About', href: '/about/' },
  { label: 'Contact', href: '/contact/' },
];

/** The number as a link. "00" is only the international prefix in some countries, "+" works from everywhere. */
export function phoneHref(phone: string): string {
  return `tel:${phone.replace(/^00/, '+').replace(/[^\d+]/g, '')}`;
}

/** "00420721202705" reads better as "+420 721 202 705". The number itself is unchanged. */
export function formatPhone(phone: string): string {
  const digits = phone.replace(/^00/, '+');
  const match = digits.match(/^(\+\d{3})(\d{3})(\d{3})(\d{3})$/);
  return match ? match.slice(1).join(' ') : phone;
}
