// 15-negative-arrow-callbacks — NEGATIVE case: uses arrow functions and
// array callbacks (`map`/`filter`), which are outside the documented
// subset (see docs/ts-subset.md). The program still runs under Node so
// its output can be pinned.
const VALUES: number[] = [3, 8, 5, 12, 7, 20];

const doubled: (value: number) => number = (value: number): number => value * 2;
const isLarge: (value: number) => boolean = (value: number): boolean => value > 10;
const describe: (value: number) => string = (value: number): string => "value " + value;

function printAll(label: string, values: number[]): void {
  for (let i: number = 0; i < values.length; i++) {
    console.log(label + " " + describe(values[i]));
  }
}

function sumWith(values: number[], add: (a: number, b: number) => number): number {
  return values.reduce(add, 0);
}

const addTogether: (a: number, b: number) => number = (a: number, b: number): number => a + b;
const expanded: number[] = VALUES.map(doubled);
const large: number[] = VALUES.filter(isLarge);
const largeDoubled: number[] = VALUES.filter(isLarge).map(doubled);
printAll("doubled:", expanded);
printAll("large:", large);
printAll("large doubled:", largeDoubled);
console.log("doubled count: " + expanded.length);
console.log("first doubled: " + (expanded[0] ?? -1));
console.log("sum: " + sumWith(VALUES, addTogether));
console.log("sum of doubled: " + sumWith(expanded, addTogether));
