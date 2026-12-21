// 09-temperature-table — Fahrenheit to Celsius conversion table.
// Own program (no external source): one conversion function drives a
// stepped loop; values print with one decimal place and a summary line
// reports the endpoints of the range.
const START_F: number = 32;
const END_F: number = 212;
const STEP_F: number = 20;

function toCelsius(fahrenheit: number): number {
  return (fahrenheit - 32) * 5 / 9;
}

function printTable(): void {
  for (let f: number = START_F; f <= END_F; f += STEP_F) {
    console.log(f + "F = " + toCelsius(f).toFixed(1) + "C");
  }
}

function countAbove(freezingPoint: number): number {
  let count: number = 0;
  for (let f: number = START_F; f <= END_F; f += STEP_F) {
    if (toCelsius(f) > freezingPoint) {
      count++;
    }
  }
  return count;
}

function averageCelsius(): number {
  let total: number = 0;
  let rows: number = 0;
  for (let f: number = START_F; f <= END_F; f += STEP_F) {
    total += toCelsius(f);
    rows++;
  }
  return total / rows;
}

printTable();
console.log("rows above 50C: " + countAbove(50));
console.log("average: " + averageCelsius().toFixed(1) + "C");
