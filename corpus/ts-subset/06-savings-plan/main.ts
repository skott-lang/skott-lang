// 06-savings-plan — monthly deposits growing at a fixed rate.
// Own program (no external source): compounding done with an explicit
// multiplication loop, balances printed to two decimal places.
const START_BALANCE: number = 500;
const MONTHLY_DEPOSIT: number = 150;
const MONTHS: number = 12;
const RATE_PER_MONTH: number = 0.005;

function grow(balance: number, months: number, rate: number, deposit: number): number[] {
  const history: number[] = [];
  let current: number = balance;
  for (let month: number = 0; month < months; month++) {
    current = current + current * rate + deposit;
    history.push(current);
  }
  return history;
}

function printHistory(history: number[]): void {
  for (let i: number = 0; i < history.length; i++) {
    console.log("month " + (i + 1) + ": " + history[i].toFixed(2));
  }
}

function totalDeposited(months: number, deposit: number): number {
  let total: number = 0;
  for (let month: number = 0; month < months; month++) {
    total += deposit;
  }
  return total;
}

function interestEarned(balance: number, finalBalance: number, deposited: number): number {
  return finalBalance - balance - deposited;
}

const history: number[] = grow(
  START_BALANCE,
  MONTHS,
  RATE_PER_MONTH,
  MONTHLY_DEPOSIT,
);
printHistory(history);
const deposited: number = totalDeposited(MONTHS, MONTHLY_DEPOSIT);
const finalBalance: number = history[history.length - 1];
console.log("deposited: " + deposited.toFixed(2));
console.log("interest: " + interestEarned(START_BALANCE, finalBalance, deposited).toFixed(2));
console.log("final: " + finalBalance.toFixed(2));
