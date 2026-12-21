// MOCK seam fixture — site navigation + install strings (E06 milestone).
// Real values replace this module in Phase 2 hydration; routes never import it directly.

export interface NavItem { key: string; label: string; href: string; external?: boolean }
export interface FooterLink { label: string; href: string; external?: boolean }

export const install = {
  npm: 'npm i -g @skott-lang/cli',
  first: 'skott init hello && skott check',
} as const;

export const navItems: NavItem[] = [
  { key: 'home', label: 'Home', href: '/' },
  { key: 'docs', label: 'Docs', href: '/docs/' },
  { key: 'benchmark', label: 'Benchmark', href: '/benchmark/' },
  { key: 'jeeves-mcp', label: 'Jeeves & MCP', href: '/jeeves-mcp/' },
  { key: 'blog', label: 'Blog', href: '/blog/' },
  { key: 'github', label: 'GitHub', href: 'https://github.com/skott-lang/skott-lang', external: true },
];

export const footerLinks: FooterLink[] = [
  { label: 'About', href: '/about/' },
  { label: 'License', href: 'https://github.com/skott-lang/skott-lang/blob/main/LICENSE', external: true },
  { label: 'Docs', href: '/docs/' },
  { label: 'Benchmark', href: '/benchmark/' },
  { label: 'Blog', href: '/blog/' },
  { label: 'Credits', href: '/about/#credits' },
  { label: 'GitHub', href: 'https://github.com/skott-lang/skott-lang', external: true },
  { label: 'llms.txt', href: '/llms.txt' },
];
