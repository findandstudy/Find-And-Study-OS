import assert from "node:assert/strict";
import test from "node:test";
import { isHeaderDestinationGroup, matchHeaderDestination, mergeHeaderDestinations } from "../src/lib/website/headerDestinations";

const country = (countryCode: string, name: string, canonicalPath: string) => ({
  id: null, name, country: name, countryCode, canonicalPath, universityCount: 0, programCount: 0, isFeatured: false,
});
const countries = { key: "countries", href: "/tr/countries", label: "Ülkeler" };
const exam = { key: "exam", href: "/tr/yos/", label: "TR-YÖS" };
const turkey = { key: "turkey", href: "/en/countries/turkey", label: "Türkiye’de Eğitim", children: [exam] };

test("uses the existing countries index as the destination group signal", () => {
  assert.equal(isHeaderDestinationGroup({ href: "/countries", children: [countries, turkey] }), true);
  assert.equal(isHeaderDestinationGroup({ href: "/services", children: [countries] }), false);
});

test("merges countries by route, retains curated guides and uses only safe catalogue links", () => {
  const links = mergeHeaderDestinations(
    [countries, turkey, { key: "inactive", href: "/en/countries/brazil", label: "Inactive" }],
    [
      country("TR", "Turkey", "/tr/countries/turkey"),
      country("TR", "Turkey", "/tr/countries/turkey"),
      country("GB", "United Kingdom", ""),
      country("AU", "Australia", "/tr/countries/australia"),
      country("CA", "Canada", "/tr/study-resources/"),
      country("US", "United States", "https://other.example/en/countries/united-states"),
      country("FR", "France", ""),
    ],
    [country("gb", "United Kingdom", "/en/countries/united-kingdom"),
      country("FR", "France", "//other.example/en/countries/france"),
      country("NZ", "New Zealand", "/en/countries/new-zealand")],
    "tr",
  );
  assert.deepEqual(links.map(link => [link.label, link.href]), [
    ["Ülkeler", "/tr/countries"], ["Türkiye’de Eğitim", "/tr/countries/turkey"],
    ["Avustralya", "/tr/countries/australia"], ["Birleşik Krallık", "/en/countries/united-kingdom"],
  ]);
  assert.deepEqual(links[1]?.children, [exam]);
  assert.equal(links[2]?.countryCode, "AU");
});

test("country search handles accents, codes and route slugs", () => {
  const link = { ...turkey, href: "/tr/countries/turkey", countryCode: "TR" };
  for (const query of ["Turkiye", "turkey", "TR"]) assert.equal(matchHeaderDestination(link, query), true);
  assert.equal(matchHeaderDestination(link, "france"), false);
});

test("known locale gaps use stable country labels and preserve English route fallback", () => {
  const active = [country("US", "United States", ""), country("CA", "Canada", "/ne/countries/canada")];
  const english = [country("US", "United States", "/en/countries/united-states")];
  for (const [locale, expected] of [
    ["ne", "संयुक्त राज्य"], ["tg", "Иёлоти Муттаҳида"], ["uz", "Amerika Qo‘shma Shtatlari"],
  ]) {
    const result = mergeHeaderDestinations([], active, english, locale);
    const link = result.find(item => item.countryCode === "US");
    assert.equal(link?.label, expected);
    assert.equal(link?.href, "/en/countries/united-states");
  }
});
