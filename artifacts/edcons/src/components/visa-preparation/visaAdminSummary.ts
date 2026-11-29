import {
  publishedVisaVersion,
  visaSourceRoutes,
  visaEditableData,
  type VisaCatalogResponse,
} from "@workspace/api-zod";

/** A country entry is not evidence that every nationality/residence route is supported. */
export function visaDestinationSummary(
  current: VisaCatalogResponse,
  today: string,
) {
  const countries = new Set([
    ...(current.availableDestinations ?? []).map((row) => row.country),
    ...Object.keys(current.catalog.destinations ?? {}),
    ...Object.values(current.catalog.routes).flatMap((row) => [
      visaEditableData(row).destination,
      ...(publishedVisaVersion(row)
        ? [publishedVisaVersion(row)!.data.destination]
        : []),
    ]),
  ]);
  return [...countries].sort().map((country) => {
    const entry = current.catalog.destinations?.[country];
    const routes = Object.values(current.catalog.routes).filter(
      (row) =>
        visaEditableData(row).destination === country ||
        publishedVisaVersion(row)?.data.destination === country,
    );
    const routeCodes = new Set(routes.map((row) => visaEditableData(row).code));
    const sources = Object.values(current.catalog.sources).filter((row) =>
      visaSourceRoutes(visaEditableData(row)).some((code) =>
        routeCodes.has(code),
      ),
    );
    const approved = routes.filter((row) => {
      const active = publishedVisaVersion(row);
      return (
        active &&
        active.data.destination === country &&
        !(
          current.activeSourceChecks?.[active.data.code] ??
          current.sourceChecks[active.data.code] ?? ["unapproved"]
        ).length
      );
    }).length;
    const attention = sources.filter((row) => {
      const source = publishedVisaVersion(row)?.data;
      return (
        !source ||
        source.conflict ||
        row.draft?.data.conflict ||
        source.checkedOn > today ||
        source.validThrough < today ||
        (!source.text && !source.pdf) ||
        (source.authorityType === "authorized_provider" &&
          !source.authorizationUrl)
      );
    }).length;
    return {
      country,
      availability: current.availableDestinations?.find(
        (row) => row.country === country,
      ),
      entry,
      routes: routes.length,
      approved: entry?.data.paused ? 0 : approved,
      sources: sources.length,
      attention,
      requirements: routes.reduce(
        (n, row) => n + visaEditableData(row).requirements.length,
        0,
      ),
      steps: routes.reduce(
        (n, row) => n + visaEditableData(row).steps.length,
        0,
      ),
    };
  });
}
