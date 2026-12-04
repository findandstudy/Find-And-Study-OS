type CityOption = { label: string };

const MUNICH_NAMES = ["munich", "munchen", "munih"];

function normalizeCityName(value: string): string {
  return value.trim().normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function filterUniversityCityOptions<T extends CityOption>(
  options: T[],
  search: string,
  countryCode?: string,
): T[] {
  const query = normalizeCityName(search);
  if (!query) return options;

  const isGermany = countryCode?.toUpperCase() === "DE";
  const matches: T[][] = [[], [], [], []];
  for (const option of options) {
    const label = normalizeCityName(option.label);
    if (label === query) matches[0].push(option);
    else if (label.startsWith(query)) matches[1].push(option);
    else if (isGermany && MUNICH_NAMES.includes(label) && MUNICH_NAMES.some(name => name.startsWith(query))) {
      matches[2].push(option);
    } else if (label.includes(query)) matches[3].push(option);
  }
  return matches.flat();
}
