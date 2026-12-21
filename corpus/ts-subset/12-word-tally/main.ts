// 12-word-tally — count how often each word occurs in a fixed list.
// Own program (no external source): parallel arrays stand in for a map;
// a linear lookup finds each distinct word before counting it.
const WORDS: string[] = [
  "rust",
  "skott",
  "rust",
  "corpus",
  "skott",
  "rust",
  "check",
  "corpus",
  "skott",
];

function distinctWords(words: string[]): string[] {
  const distinct: string[] = [];
  for (let i: number = 0; i < words.length; i++) {
    let seen: boolean = false;
    for (let j: number = 0; j < distinct.length; j++) {
      if (words[i] === distinct[j]) {
        seen = true;
      }
    }
    if (!seen) {
      distinct.push(words[i]);
    }
  }
  return distinct;
}

function tallyFor(words: string[], wanted: string): number {
  let count: number = 0;
  for (let i: number = 0; i < words.length; i++) {
    if (words[i] === wanted) {
      count++;
    }
  }
  return count;
}

function mostFrequent(words: string[], distinct: string[]): string {
  let best: string = distinct[0];
  let bestCount: number = -1;
  for (let i: number = 0; i < distinct.length; i++) {
    const count: number = tallyFor(words, distinct[i]);
    if (count > bestCount) {
      bestCount = count;
      best = distinct[i];
    }
  }
  return best;
}

const distinct: string[] = distinctWords(WORDS);
for (let i: number = 0; i < distinct.length; i++) {
  console.log(distinct[i] + ": " + tallyFor(WORDS, distinct[i]));
}
console.log("distinct: " + distinct.length);
console.log("most frequent: " + mostFrequent(WORDS, distinct));
