import { type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import { Globe2 } from "lucide-react";
import { CountryFlag, countryNameToIso } from "@/components/CountryFlag";
import { layoutHeroFlags } from "@/lib/website/heroDestinations";

type Destination = { canonicalPath: string; title: string; countryCode?: string; universityCount: number; showInHomeHero: boolean; flagEmoji?: string };
function Flag({ destination }: { destination: Destination }) {
  const code = destination.countryCode || countryNameToIso(destination.title);
  return <><span className="home-world-map-label">{code ? <CountryFlag code={code} size="xl" alt="" /> : <Globe2 aria-hidden="true" />}</span><span className="home-world-map-country-name" aria-hidden="true">{destination.title}</span></>;
}
export function HeroDestinationMap({ destinations }: { destinations: Destination[] }) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useLayoutEffect(() => {
    if (!container.current) return;
    const measure = () => { const value = container.current?.getBoundingClientRect().width; if (value && value > 0) setWidth(Math.round(value)); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  const layout = layoutHeroFlags(destinations, width);
  return <div className="home-world-map" ref={container}>
    <div className="home-world-map-stage is-flag-map" style={{ height: layout.height }}>
      <div className="home-world-map-land" aria-hidden="true" />
      <svg className="home-world-map-routes" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {layout.destinations.map(d => <line key={d.canonicalPath} x1={d.mapPosition.x} y1={d.mapPosition.y} x2={d.mapPosition.labelX} y2={d.mapPosition.labelY} />)}
      </svg>
      <div className="home-world-map-points" aria-hidden="true">{layout.destinations.map((d, i) => <i key={d.canonicalPath} className="home-world-map-pin" style={{ "--pin-x": `${d.mapPosition.x}%`, "--pin-y": `${d.mapPosition.y}%`, "--pin-delay": `${i * -.55}s` } as CSSProperties} />)}</div>
      <div className="home-world-map-labels">{layout.destinations.map(d => <a key={d.canonicalPath} href={d.canonicalPath} title={d.title} aria-label={d.title} className="home-world-map-destination" data-label-edge={d.mapPosition.labelX < 30 ? "start" : d.mapPosition.labelX > 70 ? "end" : "center"} data-label-top={d.mapPosition.labelY < 25 || undefined} style={{ "--label-x": `${d.mapPosition.labelX}%`, "--label-y": `${d.mapPosition.labelY}%` } as CSSProperties}>
        <Flag destination={d} />
      </a>)}</div>
    </div>
    {!layout.destinations.length ? <div className="home-world-map-other-destinations is-flag-fallback">{destinations.filter(d => d.showInHomeHero === true && Number.isFinite(d.universityCount) && d.universityCount > 0).map(d => <a key={d.canonicalPath} href={d.canonicalPath} title={d.title} aria-label={d.title}><Flag destination={d} /></a>)}</div> : null}
  </div>;
}
