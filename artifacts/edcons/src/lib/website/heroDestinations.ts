// Approximate country centres on the decorative equirectangular world map.
// Labels use separate positions so neighbouring destinations remain readable.
const positions: Record<string, [number, number, number, number]> = {
  canada: [23, 29, 18, 17],
  'united-kingdom': [49, 31, 40, 17], uk: [49, 31, 40, 17],
  germany: [53, 34, 59, 21],
  turkey: [60, 39, 68, 35], turkiye: [60, 39, 68, 35],
  uae: [65, 46, 72, 51], 'united-arab-emirates': [65, 46, 72, 51],
  australia: [87, 72, 82, 85],
};

export function heroDestinationKey(path: string): string {
  return path.split('/').filter(Boolean).at(-1)?.toLowerCase() || '';
}

export function heroDestinationPosition(path: string) {
  const p = positions[heroDestinationKey(path)];
  return p ? { x: p[0], y: p[1], labelX: p[2], labelY: p[3] } : null;
}

export function selectHeroDestinations<T extends { canonicalPath: string; universityCount?: number }>(destinations: T[]): T[] {
  const seen = new Set<string>();
  return destinations.filter(destination => {
    if (!Number.isFinite(destination.universityCount) || destination.universityCount! <= 0) return false;
    const p = heroDestinationPosition(destination.canonicalPath);
    if (!p) return false;
    const identity = `${p.x}:${p.y}`;
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  }).slice(0, 6);
}
