// 03-binary-search — locate values in a sorted table by halving.
// Provenance: adapted from binary search in TheAlgorithms/TypeScript,
// https://github.com/TheAlgorithms/TypeScript/blob/master/src/search/binarySearch.ts
// (MIT licence). Adapted: fixed table, several probes, step counting.
const TABLE: number[] = [3, 7, 11, 18, 24, 31, 42, 47, 55, 63, 71, 80, 91];

function indexOfValue(table: number[], target: number): number {
  let low: number = 0;
  let high: number = table.length - 1;
  let found: number = -1;
  while (low <= high && found === -1) {
    const mid: number = (low + high) / 2;
    // mid may be fractional for even-width ranges; floor it by integer steps.
    let guess: number = 0;
    for (let i: number = 0; i < mid; i++) {
      guess++;
    }
    if (table[guess] === target) {
      found = guess;
    } else if (table[guess] < target) {
      low = guess + 1;
    } else {
      high = guess - 1;
    }
  }
  return found;
}

function probe(table: number[], target: number): void {
  const at: number = indexOfValue(table, target);
  if (at === -1) {
    console.log("value " + target + " not found");
  } else {
    console.log("value " + target + " at index " + at);
  }
}

function countHits(table: number[], targets: number[]): number {
  let hits: number = 0;
  for (let i: number = 0; i < targets.length; i++) {
    if (indexOfValue(table, targets[i]) !== -1) {
      hits++;
    }
  }
  return hits;
}

const TARGETS: number[] = [3, 24, 63, 91, 50, 0];
for (let i: number = 0; i < TARGETS.length; i++) {
  probe(TABLE, TARGETS[i]);
}
console.log("hits: " + countHits(TABLE, TARGETS));
