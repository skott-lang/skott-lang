// 08-matrix-add — add two fixed 3x3 matrices element by element.
// Own program (no external source): nested arrays and a nested loop build
// the sum; each row is assembled into one string before printing.
const LEFT: number[][] = [
  [1, 2, 3],
  [4, 5, 6],
  [7, 8, 9],
];
const RIGHT: number[][] = [
  [9, 8, 7],
  [6, 5, 4],
  [3, 2, 1],
];

function addMatrices(a: number[][], b: number[][]): number[][] {
  const result: number[][] = [];
  for (let row: number = 0; row < a.length; row++) {
    const outRow: number[] = [];
    for (let col: number = 0; col < a[row].length; col++) {
      outRow.push(a[row][col] + b[row][col]);
    }
    result.push(outRow);
  }
  return result;
}

function rowSum(matrix: number[][], row: number): number {
  let sum: number = 0;
  for (let col: number = 0; col < matrix[row].length; col++) {
    sum += matrix[row][col];
  }
  return sum;
}

function printMatrix(matrix: number[][]): void {
  for (let row: number = 0; row < matrix.length; row++) {
    let line: string = "";
    for (let col: number = 0; col < matrix[row].length; col++) {
      if (col > 0) {
        line = line + " ";
      }
      line = line + matrix[row][col];
    }
    console.log(line);
  }
}

const sum: number[][] = addMatrices(LEFT, RIGHT);
printMatrix(sum);
for (let row: number = 0; row < sum.length; row++) {
  console.log("row " + row + " sum: " + rowSum(sum, row));
}
