// MOCK seam fixture — blog posts + changelog (E06-S09 replaces with real content pipeline).
// The reserved slug `changelog` is rejected for posts.

export type PostBlock =
  | { type: 'h2'; id: string; text: string }
  | { type: 'p'; html: string }
  | { type: 'code'; lang: string; code: string; label?: string };

export interface Post {
  slug: string;
  title: string;
  date: string;
  type: 'Release' | 'Post';
  excerpt: string;
  body: PostBlock[];
  version?: string;
  mock: true;
}

export interface ChangelogEntry {
  version: string;
  date: string;
  bullets: string[];
  githubUrl: string;
  mock: true;
}

export const posts: Post[] = [
  {
    slug: 'skott-0-1-preview',
    title: 'Skott 0.1 preview',
    date: '2026-12-20',
    type: 'Release',
    version: 'v0.1.0',
    excerpt: 'What the 0.x preview ships, what is still experimental, and how to check every claim yourself.',
    mock: true,
    body: [
      { type: 'h2', id: 'what-ships', text: 'What ships' },
      { type: 'p', html: 'The preview ships the Skott syntax subset lowered to <code>.rt</code>, <code>skott check</code> with diagnostics mapped back to your <code>.skott</code> lines, and <code>skott mcp</code> with the tools listed on the Jeeves &amp; MCP page. The grammar coverage table lists every construct Skott lowers, passes through or rejects.' },
      { type: 'h2', id: 'what-is-experimental', text: 'What is experimental' },
      { type: 'p', html: 'Jeeves duties are labelled Experimental until their gate passes. Syntax may change in the 0.x line, and the first benchmark run is still pending — no measured numbers are published yet.' },
      { type: 'h2', id: 'check-it-yourself', text: 'Check it yourself' },
      { type: 'p', html: 'Install the CLI, create a project and run the checker on your own code. Every claim on this site can be rerun locally from the pinned commands.' },
      { type: 'code', lang: 'bash', code: 'skott init hello && skott check', label: 'First check' },
    ],
  },
];

export const changelog: ChangelogEntry[] = [
  {
    version: 'v0.1.0',
    date: '2026-12-20',
    githubUrl: 'https://github.com/skott-lang/skott-lang/releases/tag/v0.1.0',
    mock: true,
    bullets: [
      'Skott syntax subset lowered to .rt; see the grammar coverage table.',
      '`skott check` with diagnostics mapped back to your .skott lines.',
      '`skott mcp` with the tools listed on the Jeeves & MCP page.',
      'Jeeves duties are labelled Experimental until their gate passes.',
    ],
  },
];
