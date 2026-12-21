// 02-fibonacci — the first twenty Fibonacci numbers, built iteratively.
// Provenance: adapted from the Fibonacci examples in TheAlgorithms/TypeScript,
// https://github.com/TheAlgorithms/TypeScript/blob/master/src/maths/fibonacci.ts
// (MIT licence). Adapted: iterative table build with checks and a fixed driver.
const COUNT: number = 20;

function buildFibonacci(count: number): number[] {
  const table: number[] = [];
  for (let i: number = 0; i < count; i++) {
    if (i < 2) {
      table.push(i);
    } else {
      table.push(table[i - 1] + table[i - 2]);
    }
  }
  return table;
}

function printTable(table: number[]): void {
  for (let i: number = 0; i < table.length; i++) {
    console.log("fib(" + i + ") = " + table[i]);
  }
}

function everyThirdSum(table: number[]): number {
  let sum: number = 0;
  for (let i: number = 0; i < table.length; i += 3) {
    sum += table[i];
  }
  return sum;
}

function isConsistent(table: number[]): boolean {
  let ok: boolean = true;
  for (let i: number = 2; i < table.length; i++) {
    if (table[i] !== table[i - 1] + table[i - 2]) {
      ok = false;
    }
  }
  return ok;
}

const fib: number[] = buildFibonacci(COUNT);
printTable(fib);
console.log("every third sum: " + everyThirdSum(fib));
console.log("consistent: " + isConsistent(fib));
