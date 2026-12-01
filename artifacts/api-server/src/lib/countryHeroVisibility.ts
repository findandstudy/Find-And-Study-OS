export function readCountryHeroVisibility(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new Error("showInHomeHero must be a boolean");
  return value;
}
