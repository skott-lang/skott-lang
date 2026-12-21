// 10-reverse-string — reverse fixed words character by character.
// Provenance: adapted from the reverse-string exercise in the Exercism
// TypeScript track, https://exercism.org/tracks/typescript/exercises/reverse-string
// (MIT licence; track repository https://github.com/exercism/typescript).
// Adapted: standalone functions over fixed inputs with a printed report.
const WORDS: string[] = ["skott", "translator", "rust", "level", "kata"];

function reversed(word: string): string {
  let out: string = "";
  for (let i: number = word.length - 1; i >= 0; i--) {
    out = out + word.charAt(i);
  }
  return out;
}

function isPalindrome(word: string): boolean {
  return word === reversed(word);
}

function printReversed(words: string[]): void {
  for (let i: number = 0; i < words.length; i++) {
    console.log(words[i] + " -> " + reversed(words[i]));
  }
}

function countPalindromes(words: string[]): number {
  let count: number = 0;
  for (let i: number = 0; i < words.length; i++) {
    if (isPalindrome(words[i])) {
      count++;
    }
  }
  return count;
}

function longestReversedLength(words: string[]): number {
  let longest: number = 0;
  for (let i: number = 0; i < words.length; i++) {
    if (words[i].length > longest) {
      longest = words[i].length;
    }
  }
  return longest;
}

printReversed(WORDS);
console.log("palindromes: " + countPalindromes(WORDS));
console.log("longest word length: " + longestReversedLength(WORDS));
