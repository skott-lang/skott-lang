// 01-fizzbuzz — substitution sequence for the numbers 1..30.
// Provenance: adapted from the fizz-buzz example in TheAlgorithms/TypeScript,
// https://github.com/TheAlgorithms/TypeScript/blob/master/src/strings/fizz-buzz.ts
// (MIT licence). Adapted: bounded range, extracted helper functions, fixed output.
const FIRST: number = 1;
const LAST: number = 30;

function fizzBuzzValue(n: number): string {
  let value: string = "";
  if (n % 15 === 0) {
    value = "FizzBuzz";
  } else if (n % 3 === 0) {
    value = "Fizz";
  } else if (n % 5 === 0) {
    value = "Buzz";
  } else {
    value = "" + n;
  }
  return value;
}

function printRange(first: number, last: number): void {
  for (let n: number = first; n <= last; n++) {
    console.log(fizzBuzzValue(n));
  }
}

function countMatches(first: number, last: number): number {
  let count: number = 0;
  for (let n: number = first; n <= last; n++) {
    if (n % 3 === 0 || n % 5 === 0) {
      count++;
    }
  }
  return count;
}

printRange(FIRST, LAST);
console.log("multiples of 3 or 5: " + countMatches(FIRST, LAST));
