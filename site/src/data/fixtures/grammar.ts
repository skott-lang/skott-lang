// MOCK seam fixture — grammar coverage rows (stand-in for docs/grammar-coverage.md, E06-S06).

export type GrammarStatus = 'lowered' | 'passthrough' | 'rejected';

export interface GrammarRow {
  construct: string;
  form: string;
  status: GrammarStatus;
  notes: string;
  mock?: true;
}

export const grammarRows: GrammarRow[] = [
  { construct: 'record', form: 'record Account { Id: u32 }', status: 'lowered', notes: 'Lowered to a Rattle record.' },
  { construct: 'switch expression', form: 'switch x { A => 1 }', status: 'lowered', notes: 'Lowered to a Rattle match.' },
  { construct: 'in / ref borrows', form: 'fn F(in a: T, ref b: T)', status: 'lowered', notes: 'Borrows carry into the lowered form.' },
  { construct: 'mut fn', form: 'mut fn Deposit(id: u32): Result<(), BankError>', status: 'lowered', notes: 'Mutable function, lowered with its contracts.' },
  { construct: 'requires / ensures', form: 'requires amount > 0;', status: 'lowered', notes: 'Contracts are checked by Rattle.' },
  { construct: 'rt { ... } escape hatch', form: 'rt { ... }', status: 'passthrough', notes: 'Passed through to .rt unchanged.' },
  { construct: 'trait declarations', form: 'trait Shape { }', status: 'rejected', notes: 'Outside the subset; the build stops with a diagnostic.', mock: true },
];
