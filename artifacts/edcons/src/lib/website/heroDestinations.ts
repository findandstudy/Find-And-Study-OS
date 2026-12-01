// Approximate centres on the decorative equirectangular map. ISO identities
// keep markers stable when the country title or localized URL changes.
const positions: Record<string, [number, number, number, number]> = {
  AZ: [63, 40, 76, 64], BY: [58, 33, 68, 12],
  CA: [23, 29, 18, 17], CN: [79, 42, 85, 30],
  CZ: [54, 35, 39, 62], EE: [57, 30, 69, 6],
  DE: [53, 34, 59, 21], HU: [55, 36, 46, 70],
  IT: [53, 38, 40, 80], LV: [57, 31, 78, 16],
  LT: [56, 32, 70, 23], MT: [54, 42, 51, 86],
  PL: [55, 34, 36, 37], ES: [49, 39, 30, 51],
  TR: [60, 39, 68, 35], US: [24, 41, 18, 51],
  GB: [49, 31, 40, 17], AU: [87, 72, 82, 85],
  AE: [65, 46, 72, 51],
};
const aliases: Record<string, string> = {
  azerbaijan: 'AZ', belarus: 'BY', canada: 'CA', china: 'CN',
  czechia: 'CZ', 'czech-republic': 'CZ', estonia: 'EE', germany: 'DE',
  hungary: 'HU', italy: 'IT', latvia: 'LV', lithuania: 'LT', malta: 'MT',
  poland: 'PL', spain: 'ES', turkey: 'TR', turkiye: 'TR',
  'united-states': 'US', 'united-states-of-america': 'US', usa: 'US', us: 'US',
  'united-kingdom': 'GB', uk: 'GB', australia: 'AU',
  uae: 'AE', 'united-arab-emirates': 'AE',
};
export function heroDestinationKey(path: string): string {
  return path.split('/').filter(Boolean).at(-1)?.toLowerCase() || '';
}
export function heroDestinationPosition(path: string, countryCode?: string) {
  const code = countryCode?.trim().toUpperCase();
  const p = positions[code || aliases[heroDestinationKey(path)]];
  return p ? { x: p[0], y: p[1], labelX: p[2], labelY: p[3] } : null;
}
type HeroDestination = { canonicalPath: string; universityCount?: number; showInHomeHero?: boolean; countryCode?: string; title?: string };
export function selectHeroDestinations<T extends HeroDestination>(destinations: T[]): T[] {
  const seen = new Set<string>();
  return destinations.filter(destination => {
    if (destination.showInHomeHero !== true || !Number.isFinite(destination.universityCount) || destination.universityCount! <= 0) return false;
    const p = heroDestinationPosition(destination.canonicalPath, destination.countryCode);
    if (!p) return false;
    const identity = `${p.x}:${p.y}`;
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}
export function layoutHeroDestinations<T extends HeroDestination>(destinations: T[]) {
  const selected = selectHeroDestinations(destinations).map(destination => ({ ...destination, mapPosition: heroDestinationPosition(destination.canonicalPath, destination.countryCode)! }));
  // Check small-screen label bounds too. Use two orderly callout columns when
  // neighbouring countries cannot retain readable labels at their map position.
  const crowded = selected.some(d => (d.title?.length || 0) > 32) || selected.length > 4 || selected.some((a, i) => selected.slice(i + 1).some(b => {
    const width = ((a.title?.length || 10) + (b.title?.length || 10)) * 7 / 2 + 32;
    return Math.abs(a.mapPosition.labelX - b.mapPosition.labelX) < width / 3.2 && Math.abs(a.mapPosition.labelY - b.mapPosition.labelY) < 14;
  }));
  if (crowded) {
    const byLongitude = [...selected].sort((a, b) => a.mapPosition.x - b.mapPosition.x);
    const split = Math.ceil(byLongitude.length / 2);
    [byLongitude.slice(0, split), byLongitude.slice(split)].forEach((column, side) => {
      column.sort((a, b) => a.mapPosition.y - b.mapPosition.y).forEach((destination, row) => {
        destination.mapPosition = { ...destination.mapPosition, labelX: side ? 77 : 23, labelY: 8 + row * 84 / Math.max(1, column.length - 1) };
      });
    });
  }
  return { destinations: selected, crowded, minHeight: crowded ? Math.max(280, Math.ceil(selected.length / 2) * Math.max(46, Math.ceil(Math.max(0, ...selected.map(d => d.title?.length || 0)) * 7 / 120) * 15 + 14) + 24) : undefined };
}

/** Stable ISO identity for flag assets, independent of translated titles/paths. */
export function heroDestinationCountryCode(path: string, countryCode?: string): string | undefined {
  const code = countryCode?.trim().toUpperCase() || aliases[heroDestinationKey(path)];
  return positions[code] ? code : undefined;
}

/** Fixed-size flag targets use distinct slots; names never change map geometry. */
export function layoutHeroFlags<T extends HeroDestination>(destinations: T[], availableWidth = 640) {
  const width = Number.isFinite(availableWidth) ? Math.max(160, availableWidth) : 640;
  const columns = Math.max(2, Math.min(8, Math.floor(width / 56)));
  const selected = selectHeroDestinations(destinations);
  const rows = Math.max(4, Math.ceil(selected.length / columns));
  const height = Math.max(280, rows * 56 + 24);
  const slots = Array.from({ length: columns * rows }, (_, index) => ({
    x: ((index % columns) + .5) * 100 / columns,
    y: (Math.floor(index / columns) + .5) * 100 / rows,
  }));
  const placed = new Map<string, { labelX: number; labelY: number }>();
  // Identity sorting keeps positions stable if the API changes result order.
  for (const destination of [...selected].sort((a, b) => (heroDestinationCountryCode(a.canonicalPath, a.countryCode) || '').localeCompare(heroDestinationCountryCode(b.canonicalPath, b.countryCode) || ''))) {
    const p = heroDestinationPosition(destination.canonicalPath, destination.countryCode)!;
    let best = 0, distance = Infinity;
    slots.forEach((slot, index) => {
      const score = ((slot.x - p.labelX) * width / 100) ** 2 + ((slot.y - p.labelY) * height / 100) ** 2;
      if (score < distance) { best = index; distance = score; }
    });
    const slot = slots.splice(best, 1)[0];
    placed.set(heroDestinationCountryCode(destination.canonicalPath, destination.countryCode)!, { labelX: slot.x, labelY: slot.y });
  }
  return { height, destinations: selected.map(destination => {
    const code = heroDestinationCountryCode(destination.canonicalPath, destination.countryCode)!;
    return { ...destination, countryCode: code, mapPosition: { ...heroDestinationPosition(destination.canonicalPath, code)!, ...placed.get(code)! } };
  }) };
}
