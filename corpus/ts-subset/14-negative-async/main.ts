// 14-negative-async — NEGATIVE case: uses `async`/`await` and `Promise`,
// which are outside the documented subset (see docs/ts-subset.md).
// The program still runs under Node so its output can be pinned.
const SCORES: number[] = [10, 25, 7, 40];

function doubled(value: number): Promise<number> {
  return Promise.resolve(value * 2);
}

async function totalDoubled(scores: number[]): Promise<number> {
  let total: number = 0;
  for (let i: number = 0; i < scores.length; i++) {
    total += await doubled(scores[i]);
  }
  return total;
}

async function countAbove(scores: number[], threshold: number): Promise<number> {
  let count: number = 0;
  for (let i: number = 0; i < scores.length; i++) {
    const value: number = await doubled(scores[i]);
    if (value > threshold) {
      count++;
    }
  }
  return count;
}

async function largestDoubled(scores: number[]): Promise<number> {
  let largest: number = 0;
  for (let i: number = 0; i < scores.length; i++) {
    const value: number = await doubled(scores[i]);
    if (value > largest) {
      largest = value;
    }
  }
  return largest;
}

async function report(): Promise<void> {
  for (let i: number = 0; i < SCORES.length; i++) {
    const value: number = await doubled(SCORES[i]);
    console.log("score " + SCORES[i] + " doubled: " + value);
  }
  console.log("total doubled: " + (await totalDoubled(SCORES)));
  console.log("above 30: " + (await countAbove(SCORES, 30)));
  console.log("largest doubled: " + (await largestDoubled(SCORES)));
}

report();
console.log("report started");
