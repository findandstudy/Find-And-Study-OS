/** Preserve the database's exact CAS version behind the API's millisecond date. */
export function exactApplicationVersion(expected: Date, observed: Date | undefined, exact: string | undefined): string {
  return exact && observed?.getTime() === expected.getTime() ? exact : expected.toISOString();
}
