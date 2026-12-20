// MOCK seam fixture — baked proof samples (stand-ins for `bakedProofs.json`, E06-S03).
// Every row carries mock:true until the real bake replaces this module.

export interface BakedProof {
  id: string;
  statement: string;
  status: 'proved' | 'failed';
  checker: 'Rattle';
  rev7?: string;
  date?: string;
  mock: true;
}

export interface ProofSample {
  id: string;
  lang: 'skott';
  code: string;
  /** line index -> proof id */
  ticks: Record<number, string>;
  failedLines: number[];
  mock: true;
}

export const bakedProofs: BakedProof[] = [
  { id: 'bank-requires', statement: '`requires amount > 0`', status: 'proved', checker: 'Rattle', rev7: '3f9a2c1', date: '2026-12-20', mock: true },
  { id: 'bank-ensures', statement: '`ensures Cents: this.Total() == old(this.Total()) + amount`', status: 'proved', checker: 'Rattle', rev7: '3f9a2c1', date: '2026-12-20', mock: true },
  { id: 'transfer-ensures', statement: '`ensures Cents: this.Total() == old(this.Total())`', status: 'proved', checker: 'Rattle', rev7: '3f9a2c1', date: '2026-12-20', mock: true },
];

export const proofSamples: ProofSample[] = [
  {
    id: 'bank-hero',
    lang: 'skott',
    mock: true,
    code: [
      'record Account { Id: u32, Owner: String, Cents: u64 }',
      '',
      'impl Bank {',
      '  mut fn Deposit(id: u32, amount: u64): Result<(), BankError>',
      '    requires amount > 0;',
      '    ensures Cents: this.Total() == old(this.Total()) + amount;',
      '  {',
      '    this.AccountMut(id)?.Cents += amount;',
      '    Ok(())',
      '  }',
      '}',
    ].join('\n'),
    ticks: { 4: 'bank-requires', 5: 'bank-ensures' },
    failedLines: [],
  },
  {
    id: 'transfer',
    lang: 'skott',
    mock: true,
    code: [
      'mut fn Transfer(from: u32, to: u32, amount: u64): Result<(), BankError>',
      '    requires amount > 0;',
      '    ensures Cents: this.Total() == old(this.Total());',
      '  { this.AccountMut(from)?.Cents -= amount; this.AccountMut(to)?.Cents += amount; Ok(()) }',
    ].join('\n'),
    ticks: {},
    failedLines: [],
  },
  {
    id: 'deposit',
    lang: 'skott',
    mock: true,
    code: [
      'mut fn Deposit(id: u32, amount: u64): Result<(), BankError>',
      '    ensures Cents: this.Total() == old(this.Total()) + amount;',
    ].join('\n'),
    ticks: { 1: 'bank-ensures' },
    failedLines: [],
  },
];

export const proofFieldStatements: string[] = [
  '`requires amount > 0` holds for every call.',
  '`ensures Cents == old(Cents) + amount` holds for every call.',
  '`ensures Cents: this.Total() == old(this.Total())` is unchanged across the transfer.',
];

/** Popover statement for a baked proof id (bare contract text; the island appends the claim tail). */
export const depositStatement = '`ensures Cents: this.Total() == old(this.Total()) + amount`';
