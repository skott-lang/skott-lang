// 05-vowel-count — classify the characters of fixed words.
// Own program (no external source): a character loop using charAt, with a
// helper to test vowel membership against a fixed string.
const WORDS: string[] = ["skott", "translator", "rust", "corpus", "fizzbuzz"];

function isVowel(ch: string): boolean {
  const vowels: string = "aeiouAEIOU";
  let found: boolean = false;
  for (let i: number = 0; i < vowels.length; i++) {
    if (ch === vowels.charAt(i)) {
      found = true;
    }
  }
  return found;
}

function countVowels(word: string): number {
  let count: number = 0;
  for (let i: number = 0; i < word.length; i++) {
    if (isVowel(word.charAt(i))) {
      count++;
    }
  }
  return count;
}

function countConsonants(word: string): number {
  let count: number = 0;
  for (let i: number = 0; i < word.length; i++) {
    if (!isVowel(word.charAt(i))) {
      count++;
    }
  }
  return count;
}

function totalVowels(words: string[]): number {
  let total: number = 0;
  for (let i: number = 0; i < words.length; i++) {
    total += countVowels(words[i]);
  }
  return total;
}

for (let i: number = 0; i < WORDS.length; i++) {
  console.log(
    WORDS[i] + ": vowels=" + countVowels(WORDS[i]) + " consonants=" + countConsonants(WORDS[i]),
  );
}
console.log("total vowels: " + totalVowels(WORDS));
