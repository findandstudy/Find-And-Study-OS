export function validSatTotal(value: unknown): value is number {
  return typeof value === "number" && value >= 400 && value <= 1600 && value % 10 === 0;
}
