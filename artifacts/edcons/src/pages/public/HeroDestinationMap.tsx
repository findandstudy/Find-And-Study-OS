import type { CSSProperties } from "react";
import { ArrowRight } from "lucide-react";
import { layoutHeroDestinations } from "@/lib/website/heroDestinations";

type Destination = { canonicalPath: string; title: string; countryCode?: string; universityCount: number; showInHomeHero: boolean; flagEmoji?: string };
export function HeroDestinationMap({ destinations }: { destinations: Destination[] }) {
  const layout = layoutHeroDestinations(destinations);
  return <div className="home-world-map">
    <div className={`home-world-map-stage${layout.crowded ? " is-crowded" : ""}`} style={{ minHeight: layout.minHeight }}>
      <div className="home-world-map-land" aria-hidden="true" />
      <svg className="home-world-map-routes" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {layout.destinations.map(d => <line key={d.canonicalPath} x1={d.mapPosition.x} y1={d.mapPosition.y} x2={d.mapPosition.labelX} y2={d.mapPosition.labelY} />)}
      </svg>
      <div className="home-world-map-points" aria-hidden="true">{layout.destinations.map((d, i) => <i key={d.canonicalPath} className="home-world-map-pin" style={{ "--pin-x": `${d.mapPosition.x}%`, "--pin-y": `${d.mapPosition.y}%`, "--pin-delay": `${i * -.55}s` } as CSSProperties} />)}</div>
      <div className="home-world-map-labels">{layout.destinations.map(d => <a key={d.canonicalPath} href={d.canonicalPath} title={d.title} className="home-world-map-destination" style={{ "--label-x": `${d.mapPosition.labelX}%`, "--label-y": `${d.mapPosition.labelY}%` } as CSSProperties}>
        <span className="home-world-map-label">{d.flagEmoji ? <i aria-hidden="true">{d.flagEmoji}</i> : null}<span>{d.title}</span><ArrowRight aria-hidden="true" /></span>
      </a>)}</div>
    </div>
    {!layout.destinations.length ? <div className="home-world-map-other-destinations">{destinations.filter(d => d.showInHomeHero === true && Number.isFinite(d.universityCount) && d.universityCount > 0).map(d => <a key={d.canonicalPath} href={d.canonicalPath}>{d.title}</a>)}</div> : null}
  </div>;
}
