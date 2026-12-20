// MOCK seam fixture — docs pages (content owned by E06-S06; structure frozen here).
// Paragraph `html` is trusted fixture markup rendered inside ArticleSurface prose.

export type Block =
  | { type: 'h2'; id: string; text: string }
  | { type: 'p'; html: string }
  | { type: 'code'; lang: string; code: string; label?: string; mock?: true }
  | { type: 'callout'; title: string; body: string }
  | { type: 'proofCode'; sampleId: string }
  | { type: 'proofList'; statements: string[] }
  | { type: 'grammarTable' };

export interface DocPage {
  slug: string;
  title: string;
  group: string;
  order: number;
  lede: string;
  headings: { id: string; label: string }[];
  blocks: Block[];
  mock: true;
}

export const docs: DocPage[] = [
  {
    slug: 'getting-started',
    title: 'Getting started',
    group: 'Getting started',
    order: 1,
    lede: 'Install the CLI, create a project and watch your first contract get proved.',
    mock: true,
    headings: [
      { id: 'requirements', label: 'Requirements' },
      { id: 'install', label: 'Install' },
      { id: 'first-project', label: 'First project' },
      { id: 'check-it', label: 'Check it' },
      { id: 'hover-a-proof', label: 'Hover a proof' },
      { id: 'next-steps', label: 'Next steps' },
    ],
    blocks: [
      { type: 'h2', id: 'requirements', text: 'Requirements' },
      { type: 'p', html: '<strong>x86-64 Linux + AVX2.</strong> The first compiler build takes 4–6 h and 32 GiB of RAM; macOS runs via remote mode over ssh.' },
      { type: 'h2', id: 'install', text: 'Install' },
      { type: 'code', lang: 'bash', code: 'npm i -g @skott-lang/cli', label: 'Install the CLI' },
      { type: 'h2', id: 'first-project', text: 'First project' },
      { type: 'code', lang: 'bash', code: 'skott init hello && skott check', label: 'Create and check a project' },
      { type: 'h2', id: 'check-it', text: 'Check it' },
      { type: 'p', html: 'Output:' },
      { type: 'code', lang: 'bash', code: 'checking hello/main.skott … 2 contracts: 2 proved  (checked by Rattle on the generated .rt)', label: 'Check output' },
      { type: 'h2', id: 'hover-a-proof', text: 'Hover a proof' },
      { type: 'p', html: 'Hover, focus or tap the check tick on an <code>ensures</code> line to see why it holds.' },
      { type: 'proofCode', sampleId: 'deposit' },
      { type: 'callout', title: 'Measure yours:', body: 'Illustrative numbers never replace your own workload. Run <code>skott check</code> on your project and keep the output.' },
      { type: 'h2', id: 'next-steps', text: 'Next steps' },
      { type: 'p', html: 'Read the <a href="/docs/syntax/">syntax reference</a>, then rerun the <a href="/benchmark/">benchmark</a> yourself.' },
    ],
  },
  {
    slug: 'syntax',
    title: 'Syntax reference',
    group: 'Language',
    order: 2,
    lede: 'Every construct Skott lowers, passes through or rejects, generated from the grammar coverage table.',
    mock: true,
    headings: [
      { id: 'constructs', label: 'Constructs' },
      { id: 'out-of-subset', label: 'Out-of-subset diagnostic' },
    ],
    blocks: [
      { type: 'h2', id: 'constructs', text: 'Constructs' },
      { type: 'grammarTable' },
      { type: 'h2', id: 'out-of-subset', text: 'Out-of-subset diagnostic' },
      { type: 'p', html: 'A construct outside the subset stops the build and points at your <code>.skott</code> line.' },
      {
        type: 'code',
        lang: 'plaintext',
        label: 'Diagnostic (proposed)',
        mock: true,
        code: [
          'error: construct `trait` is outside the Skott subset',
          '  --> hello/main.skott:12:1',
          '   |',
          '12 | trait Shape { }',
          '   = help: remove the construct, or rewrite it inside the subset',
        ].join('\n'),
      },
    ],
  },
];
