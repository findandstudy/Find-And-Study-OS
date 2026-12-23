export function navigationHref(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim() || value.length > 2048
    || /[\u0000-\u001f\u007f\\]/.test(value)) return null;
  const href = value.trim();
  const local = href.startsWith("/") && !href.startsWith("//");
  if (!local && !/^https:\/\//i.test(href)) return null;
  try {
    const url = new URL(href, "https://findandstudy.com");
    if (url.username || url.password) return null;
    const path = decodeURIComponent(url.pathname);
    if (/[\\%?#\u0000-\u001f\u007f]/.test(path) || path.includes("//")) return null;
    if (/^\/(?:[a-z]{2}\/)?study-resources(?:\/|$)/i.test(path)) return null;
    const firstParty = ["findandstudy.com", "www.findandstudy.com", "staging.findandstudy.com"].includes(url.hostname);
    return local || firstParty ? url.pathname + url.search + url.hash : url.href;
  } catch {
    return null;
  }
}

export function navigationLocalizations(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries: [string, { label?: string; url?: string }][] = [];
  for (const [locale, copy] of Object.entries(value)) {
    if (!/^[a-z]{2}$/.test(locale) || !copy || typeof copy !== "object" || Array.isArray(copy)) return null;
    const label = "label" in copy && typeof copy.label === "string" ? copy.label.trim() : "";
    const url = "url" in copy ? navigationHref(copy.url) : null;
    if (label.length > 120 || ("url" in copy && !url)) return null;
    if (label || url) entries.push([locale, { ...(label && { label }), ...(url && { url }) }]);
  }
  return Object.fromEntries(entries);
}

type HeaderRow = {
  active: boolean; id: number | null; parentId: number | null;
  label: string | null; url: string | null; pageId: number | null;
  pageSlug: string | null; target: string | null; localizations: unknown;
};

type PublicHeaderItem = {
  id: number; label: string; href: string; localizedPage: boolean; target: string;
  localizations: NonNullable<ReturnType<typeof navigationLocalizations>>;
  children: PublicHeaderItem[];
};

export function projectHeaderNavigation(rows: readonly HeaderRow[]): PublicHeaderItem[] {
  const byParent = new Map<number | null, HeaderRow[]>();
  for (const row of rows) {
    if (!row.active || row.id === null || !row.label?.trim() || (row.pageId !== null && !row.pageSlug)) continue;
    const siblings = byParent.get(row.parentId) ?? [];
    siblings.push(row);
    byParent.set(row.parentId, siblings);
  }
  function children(parent: number | null, depth: number): PublicHeaderItem[] {
    if (depth > 3) return [];
    return (byParent.get(parent) ?? []).flatMap(row => {
      const pagePath = row.pageSlug === "home" ? "/" : row.pageSlug && `/${row.pageSlug}`;
      const href = navigationHref(pagePath ?? row.url);
      if (!href || row.id === null || !row.label) return [];
      return [{
        id: row.id, label: row.label.trim().slice(0, 120), href,
        localizedPage: Boolean(row.pageSlug), target: row.target === "_blank" ? "_blank" : "_self",
        localizations: navigationLocalizations(row.localizations) ?? {},
        children: children(row.id, depth + 1),
      }];
    });
  }
  return children(null, 1);
}
