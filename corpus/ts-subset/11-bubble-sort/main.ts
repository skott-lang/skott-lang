// 11-bubble-sort — sort fixed tables with adjacent swaps.
// Provenance: adapted from bubble sort in TheAlgorithms/TypeScript,
// https://github.com/TheAlgorithms/TypeScript/blob/master/src/sorts/bubbleSort.ts
// (MIT licence). Adapted: in-place sort with a swap counter and a driver
// that prints both the input order and the sorted result.
function bubbleSort(values: number[]): number {
  let swaps: number = 0;
  let swapped: boolean = true;
  while (swapped) {
    swapped = false;
    for (let i: number = 0; i + 1 < values.length; i++) {
      if (values[i] > values[i + 1]) {
        const hold: number = values[i];
        values[i] = values[i + 1];
        values[i + 1] = hold;
        swaps++;
        swapped = true;
      }
    }
  }
  return swaps;
}

function printValues(label: string, values: number[]): void {
  let line: string = label;
  for (let i: number = 0; i < values.length; i++) {
    line = line + " " + values[i];
  }
  console.log(line);
}

function isSorted(values: number[]): boolean {
  let ok: boolean = true;
  for (let i: number = 1; i < values.length; i++) {
    if (values[i] < values[i - 1]) {
      ok = false;
    }
  }
  return ok;
}

const FIRST: number[] = [9, 3, 7, 1, 8, 2];
const SECOND: number[] = [5, 5, 4, 6, 4];
printValues("before:", FIRST);
console.log("swaps: " + bubbleSort(FIRST));
printValues("after:", FIRST);
console.log("sorted: " + isSorted(FIRST));
printValues("second before:", SECOND);
console.log("swaps: " + bubbleSort(SECOND));
printValues("second after:", SECOND);
