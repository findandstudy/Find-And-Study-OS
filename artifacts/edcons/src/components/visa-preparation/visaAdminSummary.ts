import {
  publishedVisaVersion,
  visaSourceRoutes,
  visaEditableData,
  type VisaCatalogResponse,
} from "@workspace/api-zod";

/** Derived work, not a second editable copy of source approval or dates.
 * Include published and draft scopes; never hide the active version behind a draft. */
export function visaSourceMaintenance(current: VisaCatalogResponse, today: string) {
  const horizon = new Date(Date.parse(today + "T00:00:00Z") + 7 * 86400000).toISOString().slice(0,10);
  const records=Object.values(current.catalog.routes),byCode=new Map<string,number>(),impacts=new Map<string,Set<number>>();
  records.forEach((record,index)=>{
    const active=publishedVisaVersion(record);
    for(const route of [visaEditableData(record),...(active ? [active.data] : [])]){
      byCode.set(route.code,index);
      for(const code of new Set([...route.requirements.map(req=>req.sourceCode),...route.steps.map(step=>step.sourceCode)])){
        const linked=impacts.get(code)??new Set<number>();linked.add(index);impacts.set(code,linked);
      }
    }
  });
  return Object.values(current.catalog.sources).flatMap(record => {
    const active=publishedVisaVersion(record), editable=visaEditableData(record), source=active?.data ?? editable;
    const reasons = new Set<string>();
    if(!active || record.draft) reasons.add("visaPreparation.unapproved");
    if(source.conflict || editable.conflict) reasons.add("visaPreparation.sourceConflict");
    if(!source.text && !source.pdf || source.authorityType === "authorized_provider" && !source.authorizationUrl) reasons.add("visaPreparation.missing");
    // The current synthetic runtime requires today's source observation.
    if(source.checkedOn !== today || source.validThrough < today) reasons.add("visaPreparation.sourceIssue");
    const scopes = new Set([...visaSourceRoutes(editable),...(active ? visaSourceRoutes(active.data) : [])]);
    const linked=new Set(impacts.get(source.code)??[]);
    for(const code of scopes){const index=byCode.get(code);if(index!==undefined)linked.add(index);}
    const routes=[...linked].map(index=>records[index]!);
    const changedPins=routes.filter(row=>{
      const published=publishedVisaVersion(row);
      return active && published?.sourceVersions?.[source.code] !== undefined && published.sourceVersions[source.code] !== active.version;
    }).map(row=>visaEditableData(row).code);
    if(changedPins.length)reasons.add("visaPreparation.sourceIssue");
    if(!reasons.size && source.validThrough > horizon)return [];
    return [{code:source.code,institution:source.institution,checkedOn:source.checkedOn,
      reviewOn:source.validThrough,reasons:[...reasons],urgent:reasons.size>0,
      routes:routes.map(row=>visaEditableData(row).code).sort(),changedPins}];
  }).sort((a,b)=>Number(b.urgent)-Number(a.urgent) || a.reviewOn.localeCompare(b.reviewOn) || a.code.localeCompare(b.code));
}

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
