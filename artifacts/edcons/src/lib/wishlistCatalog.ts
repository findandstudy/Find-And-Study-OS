import type { Program } from "@/pages/staff/CourseFinder";
import type { WishlistProgram } from "./studentWishlistView";
import { wishlistFee } from "./studentWishlistView";

// Use the existing role-filtered Course Finder projection. Bound requests to
// the visible/selected page instead of loading the whole catalogue.
export async function loadWishlistCatalog(
  ids: number[],
  load: (id: number) => Promise<Program | undefined>,
): Promise<Program[]> {
  if (ids.length > 100 || new Set(ids).size !== ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw Error("invalid_selection");
  const result: (Program | undefined)[] = new Array(ids.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, ids.length) }, async () => {
    while (next < ids.length) {
      const index = next++;
      const row = await load(ids[index]!);
      if (row && row.id !== ids[index]) throw Error("program_mismatch");
      result[index] = row;
    }
  }));
  return result.filter((row): row is Program => !!row);
}

export function wishlistCatalogRow(saved: WishlistProgram, catalog: Program | undefined, today: string): Program {
  const currentFee = wishlistFee(saved, today);
  return {
    ...(catalog ?? {}),
    id: saved.id,
    name: catalog?.name || saved.name,
    universityId: catalog?.universityId ?? 0,
    universityName: catalog?.universityName || saved.universityName || "—",
    universityLogoUrl: catalog?.universityLogoUrl || saved.universityLogo,
    universityCountry: catalog?.universityCountry || saved.universityCountry,
    universityCity: catalog?.universityCity || saved.universityCity,
    degree: catalog?.degree || saved.degree,
    duration: catalog?.duration || saved.duration,
    language: catalog?.language || saved.language,
    currency: catalog?.currency || saved.currency,
    // The saved projection includes price validity. Do not revive stale fees
    // through the richer public catalogue projection.
    tuitionFee: currentFee === null ? null : catalog?.tuitionFee ?? currentFee,
    discountedFee: currentFee === null ? null : catalog?.discountedFee ?? currentFee,
  };
}
