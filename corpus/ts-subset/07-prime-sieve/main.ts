// 07-prime-sieve — primes up to fifty by the sieve of Eratosthenes.
// Provenance: adapted from the sieve example in TheAlgorithms/TypeScript,
// https://github.com/TheAlgorithms/TypeScript/blob/master/src/maths/sieveOfEratosthenes.ts
// (MIT licence). Adapted: fixed bound, boolean-table form, printed report.
const LIMIT: number = 50;

function buildSieve(limit: number): boolean[] {
  const marked: boolean[] = [];
  for (let i: number = 0; i <= limit; i++) {
    marked.push(true);
  }
  marked[0] = false;
  marked[1] = false;
  for (let p: number = 2; p * p <= limit; p++) {
    if (marked[p]) {
      for (let multiple: number = p * p; multiple <= limit; multiple += p) {
        marked[multiple] = false;
      }
    }
  }
  return marked;
}

function collectPrimes(marked: boolean[]): number[] {
  const primes: number[] = [];
  for (let i: number = 0; i < marked.length; i++) {
    if (marked[i]) {
      primes.push(i);
    }
  }
  return primes;
}

function printPrimes(primes: number[]): void {
  let line: string = "primes:";
  for (let i: number = 0; i < primes.length; i++) {
    line = line + " " + primes[i];
  }
  console.log(line);
}

function twinPrimePairs(primes: number[]): number {
  let pairs: number = 0;
  for (let i: number = 1; i < primes.length; i++) {
    if (primes[i] - primes[i - 1] === 2) {
      pairs++;
    }
  }
  return pairs;
}

const marked: boolean[] = buildSieve(LIMIT);
const primes: number[] = collectPrimes(marked);
printPrimes(primes);
console.log("count: " + primes.length);
console.log("twin pairs: " + twinPrimePairs(primes));
console.log("largest: " + primes[primes.length - 1]);
