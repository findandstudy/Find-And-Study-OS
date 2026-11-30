export type WishlistProgram = {
  id: number;
  name: string;
  degree?: string | null;
  language?: string | null;
  duration?: string | null;
  tuitionFee?: number | string | null;
  discountedFee?: number | string | null;
  currency?: string | null;
  priceValidFrom?: string | null;
  priceValidUntil?: string | null;
  universityName?: string | null;
  universityCountry?: string | null;
  universityCity?: string | null;
  universityLogo?: string | null;
};
export type WishlistSort =
  | "manual"
  | "name"
  | "university"
  | "country"
  | "feeAsc"
  | "feeDesc";
export function wishlistFee(program: WishlistProgram, today: string) {
  if (
    (program.priceValidFrom && program.priceValidFrom.slice(0, 10) > today) ||
    (program.priceValidUntil && program.priceValidUntil.slice(0, 10) < today)
  )
    return null;
  const number = (value: unknown) =>
    value === null ||
    value === undefined ||
    (typeof value === "string" && !value.trim())
      ? null
      : Number.isFinite(Number(value)) && Number(value) >= 0
        ? Number(value)
        : null;
  const tuition = number(program.tuitionFee),
    discounted = number(program.discountedFee);
  return discounted !== null && (tuition === null || discounted < tuition)
    ? discounted
    : tuition;
}
export function wishlistOrder(
  programs: WishlistProgram[],
  stored: string,
): number[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    parsed = [];
  }
  const ids = new Set(programs.map((row) => row.id));
  return [
    ...new Set(
      [
        ...(Array.isArray(parsed) ? parsed : []),
        ...programs.map((row) => row.id),
      ].filter((id): id is number => Number.isSafeInteger(id) && ids.has(id)),
    ),
  ];
}
export function filterWishlist(
  programs: WishlistProgram[],
  search: string,
  country: string,
  sort: WishlistSort,
  order: number[],
  locale: string,
  today: string,
) {
  const term = search.trim().toLocaleLowerCase(locale),
    rank = new Map(order.map((id, index) => [id, index]));
  const compare = (a: unknown, b: unknown) =>
    String(a ?? "").localeCompare(String(b ?? ""), locale, {
      numeric: true,
      sensitivity: "base",
    });
  return programs
    .filter(
      (row) =>
        (country === "all" || row.universityCountry === country) &&
        [
          row.name,
          row.universityName,
          row.universityCountry,
          row.universityCity,
          row.degree,
          row.language,
        ]
          .join(" ")
          .toLocaleLowerCase(locale)
          .includes(term),
    )
    .sort((a, b) => {
      if (sort === "manual")
        return (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity);
      if (sort === "feeAsc" || sort === "feeDesc") {
        const af = wishlistFee(a, today),
          bf = wishlistFee(b, today);
        if (af === null || bf === null)
          return af === bf ? compare(a.name, b.name) : af === null ? 1 : -1;
        return (
          compare(a.currency ?? "USD", b.currency ?? "USD") ||
          (sort === "feeAsc" ? af - bf : bf - af) ||
          compare(a.name, b.name)
        );
      }
      return (
        compare(
          sort === "university"
            ? a.universityName
            : sort === "country"
              ? a.universityCountry
              : a.name,
          sort === "university"
            ? b.universityName
            : sort === "country"
              ? b.universityCountry
              : b.name,
        ) ||
        compare(a.name, b.name) ||
        a.id - b.id
      );
    });
}
export function moveWishlist(
  order: number[],
  visible: number[],
  id: number,
  direction: -1 | 1,
) {
  const index = visible.indexOf(id),
    other = visible[index + direction];
  if (index < 0 || other === undefined) return order;
  const result = [...order],
    from = result.indexOf(id),
    to = result.indexOf(other);
  if (from < 0 || to < 0) return order;
  [result[from], result[to]] = [result[to]!, result[from]!];
  return result;
}
export async function runWishlistBatch(
  ids: number[],
  execute: (id: number) => Promise<unknown>,
) {
  if (
    !ids.length ||
    ids.length > 100 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !Number.isSafeInteger(id) || id <= 0)
  )
    throw Error("invalid_selection");
  const done: number[] = [];
  for (const [index, id] of ids.entries()) {
    try {
      await execute(id);
      done.push(id);
    } catch {
      return { done, failed: id, pending: ids.slice(index + 1) };
    }
  }
  return { done, failed: undefined, pending: [] as number[] };
}
export function wishlistCsv(programs: WishlistProgram[], today: string) {
  const cell = (value: unknown) => {
    let text = String(value ?? "");
    if (/^[\s\uFEFF]*[=+@-]/u.test(text) || /^[\t\r\n]/.test(text))
      text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return (
    "\uFEFF" +
    [
      [
        "Program",
        "University",
        "Country",
        "City",
        "Study level",
        "Language",
        "Tuition",
        "Currency",
      ],
      ...programs.map((p) => [
        p.name,
        p.universityName,
        p.universityCountry,
        p.universityCity,
        p.degree,
        p.language,
        wishlistFee(p, today),
        p.currency ?? "USD",
      ]),
    ]
      .map((row) => row.map(cell).join(","))
      .join("\r\n")
  );
}
