// 13-negative-class — NEGATIVE case: uses a class, `new`, and `this`,
// which are outside the documented subset (see docs/ts-subset.md).
// The program still runs under Node so its output can be pinned.
class Rectangle {
  width: number;
  height: number;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }

  area(): number {
    return this.width * this.height;
  }

  perimeter(): number {
    return 2 * (this.width + this.height);
  }

  describe(): string {
    return "rectangle " + this.width + "x" + this.height;
  }
}

function printAll(rect: Rectangle): void {
  console.log(rect.describe());
  console.log("area: " + rect.area());
  console.log("perimeter: " + rect.perimeter());
}

const first: Rectangle = new Rectangle(4, 3);
const second: Rectangle = new Rectangle(10, 2);
printAll(first);
printAll(second);
console.log("total area: " + (first.area() + second.area()));
