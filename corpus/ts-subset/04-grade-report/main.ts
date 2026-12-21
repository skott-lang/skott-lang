// 04-grade-report — average marks and letter grades for a class.
// Own program (no external source): parallel name/score arrays, a grading
// ladder, and a printed report in fixed one-decimal precision.
const NAMES: string[] = ["Ada", "Ben", "Cleo", "Dev", "Erin", "Finn"];
const SCORES: number[] = [82, 47, 91, 63, 74, 58];

function averageOf(scores: number[]): number {
  let total: number = 0;
  for (let i: number = 0; i < scores.length; i++) {
    total += scores[i];
  }
  return total / scores.length;
}

function letterFor(mark: number): string {
  let letter: string = "F";
  if (mark >= 90) {
    letter = "A";
  } else if (mark >= 80) {
    letter = "B";
  } else if (mark >= 70) {
    letter = "C";
  } else if (mark >= 60) {
    letter = "D";
  }
  return letter;
}

function countByLetter(scores: number[], wanted: string): number {
  let count: number = 0;
  for (let i: number = 0; i < scores.length; i++) {
    if (letterFor(scores[i]) === wanted) {
      count++;
    }
  }
  return count;
}

function bestIndex(scores: number[]): number {
  let best: number = 0;
  for (let i: number = 1; i < scores.length; i++) {
    if (scores[i] > scores[best]) {
      best = i;
    }
  }
  return best;
}

for (let i: number = 0; i < NAMES.length; i++) {
  console.log(NAMES[i] + ": " + SCORES[i] + " (" + letterFor(SCORES[i]) + ")");
}
console.log("class average: " + averageOf(SCORES).toFixed(1));
console.log("passing: " + countByLetter(SCORES, "A") + " A grades, best is " + NAMES[bestIndex(SCORES)]);
