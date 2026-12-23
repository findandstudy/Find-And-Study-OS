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
