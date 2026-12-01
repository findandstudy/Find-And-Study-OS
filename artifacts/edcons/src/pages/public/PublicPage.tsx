import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { CountryDirectory } from "./CountryDirectory";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { ArrowLeft, ArrowRight, BookOpen, Building2, Compass, FileText, Globe2, GraduationCap, Map, MessageCircle, Plane, Search, ShieldCheck, Sparkles, Star, Users } from "lucide-react";
import { Link } from "wouter";

import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";
import { SITE_NAME, SITE_URL, useJsonLd } from "@/hooks/use-json-ld";
import { useSeo } from "@/hooks/use-seo";
import type { Language } from "@/lib/i18n";
import { sanitizePublicHtmlContent, sanitizePublicRichText } from "@/lib/publicHtmlSanitizer";
import { catalogLayoutClass } from "@/lib/website/catalogPresentation";
import { resolveCmsValue, type CmsTextVariableValues } from "@/lib/website/cmsTextVariables";
import { ABOUT_SECTION_VARIANTS } from "@/lib/website/independentAboutSections";
import { ReusableEditorialSection } from "./ReusableEditorialSection";
import { ContactWorkspaceSection } from "./Contact";
import { ServiceEditorialSection, ContactMapSection } from "./ServiceEditorialSection";
import { SERVICE_PRESET_VARIANTS } from "@/lib/website/studentServices";
import { hydrateManagedHomeDestinations, hydrateManagedHomeUniversities, type HomeDestination, type HomeUniversity } from "@/lib/website/homeDestinationCards";
import { layoutHeroDestinations } from "@/lib/website/heroDestinations";
import "./cmsEditorial.css";
import "./homeVistaraParity.css";

export type PageBlock = {
  blockType: string;
  content: Record<string, unknown>;
  settings: Record<string, unknown>;
  sortOrder: number;
};

export type PageResponse = {
  data: {
    id: number;
    title: string;
    slug: string;
    versionNumber: number;
    publishedAt: string;
    blocks: PageBlock[];
    seo?: Record<string, string | boolean>;
  };
  meta: {
    title: string;
    description: string;
    indexable: boolean;
    canonicalPath: string;
    alternatePaths: Partial<Record<Language, string>>;
  };
};

type CmsStyle = CSSProperties & Record<`--cms-${string}`, string>;
function safeColor(value: unknown): string | null { const color = text(value, 32); return /^#[0-9a-f]{6}$/i.test(color) ? color : null; }
function colorLuminance(color: string): number {
  const channels = color.slice(1).match(/.{2}/g)?.map(channel => Number.parseInt(channel, 16) / 255) || [0, 0, 0];
  return channels.reduce((sum, channel, index) => {
    const linear = channel <= .03928 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    return sum + linear * [.2126, .7152, .0722][index];
  }, 0);
}
function contrastRatio(first: string, second: string): number {
  const [lighter, darker] = [colorLuminance(first), colorLuminance(second)].sort((a, b) => b - a);
  return (lighter + .05) / (darker + .05);
}
function safeHeroTextColor(start: string, end: string, requested: string | null): string {
  const score = (candidate: string) => Math.min(contrastRatio(candidate, start), contrastRatio(candidate, end));
  if (requested && score(requested) >= 4.5) return requested;
  return ["#ffffff", "#071321"].sort((first, second) => score(second) - score(first))[0];
}
function safeSurfaceTextColor(background: string, requested: string | null): string {
  if (requested && contrastRatio(requested, background) >= 4.5) return requested;
  return ["#ffffff", "#071321"].sort((first, second) => contrastRatio(second, background) - contrastRatio(first, background))[0];
}
function safeNumberToken(value: unknown, minimum: number, maximum: number): string | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= minimum && parsed <= maximum ? String(parsed) : null;
}
function themeStyle(tokens: Record<string, string> | undefined): CmsStyle {
  const colors: Record<string, string> = { "colors.primary": "--cms-blue", "colors.secondary": "--cms-secondary", "colors.accent": "--cms-accent", "colors.background": "--cms-paper", "colors.card": "--cms-white", "colors.border": "--cms-line", "colors.text": "--cms-ink", "colors.muted": "--cms-muted", "colors.heroStart": "--cms-hero-start", "colors.heroEnd": "--cms-hero-end", "colors.heroText": "--cms-hero-text", "colors.heroOverlay": "--cms-hero-overlay", "buttons.primaryBg": "--cms-button-bg", "buttons.primaryText": "--cms-button-text" };
  const style: CmsStyle = {};
  for (const [key, variable] of Object.entries(colors)) {
    const value = safeColor(tokens?.[key]);
    if (value) style[variable as `--cms-${string}`] = value;
  }
  const heroStart = safeColor(tokens?.["colors.heroStart"]);
  const heroEnd = safeColor(tokens?.["colors.heroEnd"]);
  const requestedHeroText = safeColor(tokens?.["colors.heroText"]);
  if (heroStart || heroEnd || requestedHeroText) {
    style["--cms-hero-text"] = safeHeroTextColor(heroStart || "#081727", heroEnd || "#102b48", requestedHeroText);
  }
  const secondary = safeColor(tokens?.["colors.secondary"]);
  if (secondary) style["--cms-secondary-text"] = safeSurfaceTextColor(secondary, null);
  const accent = safeColor(tokens?.["colors.accent"]);
  if (accent) style["--cms-accent-text"] = safeSurfaceTextColor(accent, null);
  const buttonBackground = safeColor(tokens?.["buttons.primaryBg"]);
  const requestedButtonText = safeColor(tokens?.["buttons.primaryText"]);
  if (buttonBackground || requestedButtonText) {
    style["--cms-button-text"] = safeSurfaceTextColor(buttonBackground || "#174a7e", requestedButtonText);
  }
  const allowedFonts = new Set(["Inter", "Poppins", "Roboto", "Open Sans", "Lato", "Montserrat", "Playfair Display", "Merriweather", "Nunito", "Raleway", "Source Sans Pro", "DM Sans"]);
  const headingFont = text(tokens?.["typography.headingFont"], 40);
  const bodyFont = text(tokens?.["typography.bodyFont"], 40);
  if (allowedFonts.has(headingFont)) style["--cms-heading-font"] = `"${headingFont}"`;
  if (allowedFonts.has(bodyFont)) style["--cms-body-font"] = `"${bodyFont}"`;
  const numeric: Array<[string, `--cms-${string}`, number, number, string]> = [
    ["typography.fontScale", "--cms-font-scale", .75, 1.5, ""],
    ["buttons.borderRadius", "--cms-button-radius", 0, 9999, "px"],
    ["buttons.fontWeight", "--cms-button-weight", 300, 900, ""],
    ["spacing.sectionPadding", "--cms-default-section-padding", 0, 160, "px"],
    ["spacing.cardPadding", "--cms-card-padding", 0, 96, "px"],
    ["spacing.containerMax", "--cms-container-max", 640, 1920, "px"],
    ["spacing.gridGap", "--cms-grid-gap", 0, 80, "px"],
  ];
  for (const [key, variable, min, max, unit] of numeric) {
    const value = safeNumberToken(tokens?.[key], min, max);
    if (value) style[variable] = `${value}${unit}`;
  }
  return style;
}
function blockStyle(block: PageBlock): CmsStyle {
  const style: CmsStyle = {};
  const appearance = { ...block.content, ...block.settings };
  if (block.blockType === "cta_banner" && appearance.useThemeColors !== false && !ABOUT_SECTION_VARIANTS.has(String(block.content.variant||""))) {
    style["--cms-section-bg"] = "linear-gradient(125deg, var(--cms-hero-start), var(--cms-hero-end))";
    style["--cms-section-text"] = "#ffffff";
  }
  if (appearance.useThemeColors === false) {
    const pairs: Array<[string, unknown]> = [["--cms-section-bg", appearance.sectionBackgroundColor], ["--cms-section-text", appearance.sectionTextColor], ["--cms-section-accent", appearance.sectionAccentColor], ["--cms-card-bg", appearance.cardBackgroundColor], ["--cms-section-border", appearance.sectionBorderColor], ["--cms-section-button-bg", appearance.sectionButtonColor], ["--cms-section-button-text", appearance.sectionButtonTextColor]];
    Object.assign(style, Object.fromEntries(pairs.flatMap(([key, value]) => safeColor(value) ? [[key, safeColor(value)!]] : [])));
    const width = text(appearance.sectionWidth, 16);
    if (["760px", "960px", "1260px", "100%"].includes(width)) style["--cms-section-max"] = width;
    const padding = Number(appearance.sectionPadding);
    if (Number.isFinite(padding)) style["--cms-section-padding"] = `${Math.min(160, Math.max(0, padding))}px`;
    if (block.blockType === "cta_banner") {
      const background = safeColor(appearance.sectionBackgroundColor);
      const buttonBackground = safeColor(appearance.sectionButtonColor);
      if (background) style["--cms-section-text"] = safeSurfaceTextColor(background, safeColor(appearance.sectionTextColor));
      if (buttonBackground) style["--cms-section-button-text"] = safeSurfaceTextColor(buttonBackground, safeColor(appearance.sectionButtonTextColor));
    }
  }
  if (!["hero", "home_fallback_hero"].includes(block.blockType)) return style;
  if (appearance.useThemeColors !== false) return appearance.overlay === false ? { ...style, "--cms-hero-overlay-opacity": "0" } : style;
  const heroStart = safeColor(appearance.backgroundColor) || "#071321";
  const heroEnd = safeColor(appearance.gradientColor) || "#0b2a44";
  const heroText = safeHeroTextColor(heroStart, heroEnd, safeColor(appearance.textColor));
  const pairs: Array<[string, unknown]> = [["--cms-hero-start", heroStart], ["--cms-hero-end", heroEnd], ["--cms-hero-text", heroText], ["--cms-hero-overlay", appearance.overlayColor], ["--cms-button-bg", appearance.primaryButtonColor], ["--cms-button-text", appearance.primaryButtonTextColor]];
  Object.assign(style, Object.fromEntries(pairs.flatMap(([key, value]) => safeColor(value) ? [[key, safeColor(value)!]] : [])));
  const opacity = appearance.overlay === false ? 0 : Number(appearance.overlayOpacity);
  if (Number.isFinite(opacity)) style["--cms-hero-overlay-opacity"] = String(Math.min(100, Math.max(0, opacity)) / 100);
  return style;
}
export function CmsPageCanvas({ children, className = "" }: { children: ReactNode; className?: string }) {
  const query = useQuery<{ tokens: Record<string, string> }>({ queryKey: ["public-cms-theme"], queryFn: () => customFetch("/api/public/web/theme"), staleTime: 30_000, retry: false });
  return <main className={`public-cms-page ${className}`.trim()} style={themeStyle(query.data?.tokens)}>{children}</main>;
}
export function CmsBlock({ block, index, variables, preview = false }: { block: PageBlock; index: number; variables?: CmsTextVariableValues; preview?: boolean }) {
  const { lang: uiLanguage } = useUiLanguage();
  const resolved = variables ? { ...block, content: resolveCmsValue(block.content, variables) } : block;
  const variant=String(resolved.content.variant||"");
  const about=ABOUT_SECTION_VARIANTS.has(variant);
  const customAbout=about&&!['about-team','about-offices','about-logos'].includes(variant);
  const home=String(resolved.content.sectionPreset||"").startsWith("home-");
  const collection=about&&["team_grid","office_list"].includes(resolved.blockType)&&resolved.content.dataMode==="live";
  const service=SERVICE_PRESET_VARIANTS.has(variant);
  const body=<div className="cms-editorial-block" data-section-preset={resolved.content.sectionPreset?String(resolved.content.sectionPreset):about||service?variant:undefined} data-cms-block={resolved.blockType} data-cms-index={index} style={blockStyle(resolved)}>{variant==="contact-workspace"?<ContactWorkspaceSection content={resolved.content} preview={preview}/>:variant==="contact-map"?<ContactMapSection content={resolved.content} preview={preview}/>:service?<ServiceEditorialSection variant={variant} content={resolved.content}/>:customAbout?<ReusableEditorialSection variant={variant} content={resolved.content} preview={preview}/>:about?<div className="about-reference">{collection?<EditorialCollectionBody block={resolved} index={index}/>:<Block block={resolved} index={index}/>}</div>:home?<HomePresetBody block={resolved} index={index}/>:<Block block={resolved} index={index} />}</div>;
  return String(resolved.content.sectionPreset||"").startsWith("home-")?<div className="home-future-page cms-reusable-home">{body}</div>:body;
}
function HomePresetBody({block,index}:{block:PageBlock;index:number}) {
  const {lang}=useI18n();const live=block.content.dataMode==="live";
  const destinations=useQuery<HomeDestination[]>({queryKey:["home-featured-destinations",lang],queryFn:()=>customFetch(`/api/public/destinations?locale=${encodeURIComponent(lang)}`,{cache:"no-store"}),enabled:live,staleTime:30000,refetchOnWindowFocus:"always",retry:false});
  const universities=useQuery<{data:HomeUniversity[]}>({queryKey:["home-featured-universities"],queryFn:()=>customFetch("/api/public/home-universities"),enabled:live&&block.blockType==="logo_grid",staleTime:300000,retry:false});
  const enriched=live?hydrateManagedHomeUniversities(hydrateManagedHomeDestinations([{...block,isVisible:true}],destinations.data||[]),universities.data?.data||[],destinations.data||[],lang)[0]:block;
  return <Block block={enriched} index={index}/>;
}
function EditorialCollectionBody({block,index}:{block:PageBlock;index:number}) {
  const {lang}=useI18n();
  const team=block.blockType==="team_grid";
  const key=team?"team-members":"offices";
  const query=useQuery<Record<string,unknown>[]>({queryKey:[`cms-${key}`,lang],queryFn:()=>customFetch(`/api/cms/${key}?lang=${encodeURIComponent(lang)}`),staleTime:300000,retry:false});
  const content=team?{...block.content,members:(query.data||[]).map(m=>({name:m.name,role:m.title,bio:m.bio,photo:m.photoUrl}))}:{...block.content,offices:(query.data||[]).map(o=>({...o,city:[o.city,o.country].filter(Boolean).join(", ")}))};
  return <Block block={{...block,content}} index={index}/>;
}

function text(value: unknown, maximum = 2_000): string {
  return String(typeof value === "string" || typeof value === "number" ? value : "")
    .slice(0, maximum)
    .trim();
}

function items(value: unknown, maximum = 24): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.slice(0, maximum).filter((item): item is Record<string, unknown> => (
      item !== null && typeof item === "object" && !Array.isArray(item)
    ))
    : [];
}

function safeUrl(value: unknown): string | null {
  const url = text(value, 2_048);
  if (!url || /[\u0000-\u001f\u007f]/.test(url)) return null;
  if (url.startsWith("/") && !url.startsWith("//") && !url.includes("..")) return url;
  if (url.startsWith("#")) return url;
  try {
    return ["https:", "mailto:", "tel:"].includes(new URL(url).protocol) ? url : null;
  } catch {
    return null;
  }
}

function safeImageUrl(value: unknown): string | null {
  const url = safeUrl(value);
  return url && !url.startsWith("mailto:") && !url.startsWith("tel:") && !url.startsWith("#")
    ? url
    : null;
}

function spacerHeightClass(value: unknown): string {
  // Literal classes keep all supported sizes in the generated stylesheet.
  // Match the SSR renderer without requiring inline styles in its strict CSP.
  const classes = [
    "h-[8px]", "h-[16px]", "h-[24px]", "h-[32px]", "h-[40px]",
    "h-[48px]", "h-[56px]", "h-[64px]", "h-[72px]", "h-[80px]",
    "h-[88px]", "h-[96px]", "h-[104px]", "h-[112px]", "h-[120px]",
    "h-[128px]", "h-[136px]", "h-[144px]", "h-[152px]", "h-[160px]",
  ];
  const requestedHeight = Number(value);
  const height = Math.min(160, Math.max(8, Number.isFinite(requestedHeight) ? requestedHeight : 48));
  return classes[Math.round(height / 8) - 1];
}

function responsiveColumns(value: unknown): string {
  const columns = text(value, 8);
  if (columns === "2") return "sm:grid-cols-2";
  if (columns === "4") return "sm:grid-cols-2 lg:grid-cols-4";
  return "sm:grid-cols-2 lg:grid-cols-3";
}

function progressValue(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(100, Math.max(0, parsed)) : 0;
}

function ActionLink({ href, label, secondary = false }: { href: unknown; label: unknown; secondary?: boolean }) {
  const safeHref = safeUrl(href);
  const safeLabel = text(label, 200);
  if (!safeHref || !safeLabel) return null;
  return (
    <a
      href={safeHref}
      rel={safeHref.startsWith("http") ? "noopener noreferrer" : undefined}
      className={secondary
        ? "inline-flex rounded-full border border-current px-6 py-3 font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
        : "inline-flex rounded-full bg-primary px-6 py-3 font-semibold text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"}
    >
      {safeLabel}
    </a>
  );
}

function UniversityCountrySlider({ content }: { content: Record<string, unknown> }) {
  const { t: sliderText } = useUiLanguage();
  const trackRef = useRef<HTMLDivElement>(null);
  const [isPointerPaused, setIsPointerPaused] = useState(false);
  const logos = useMemo(() => items(content.logos, 2_000), [content.logos]);
  const tabs = useMemo(() => {
    const availableKeys = new Set(logos.flatMap(logo => {
      const key = text(logo.countryKey, 160) || text(logo.country, 160).toLocaleLowerCase("en-US");
      return key ? [key] : [];
    }));
    const configured = items(content.countryTabs, 128).flatMap(tab => {
      const key = text(tab.key, 160);
      const label = text(tab.label, 160);
      return key && label ? [{ key, label }] : [];
    });
    if (configured.length) return configured.filter(tab => availableKeys.has(tab.key));
    return logos.flatMap(logo => {
      const key = text(logo.countryKey, 160) || text(logo.country, 160).toLocaleLowerCase("en-US");
      const label = text(logo.country, 160);
      return key && label ? [{ key, label }] : [];
    }).filter((tab, index, all) => all.findIndex(candidate => candidate.key === tab.key) === index);
  }, [content.countryTabs, logos]);
  const [activeKey, setActiveKey] = useState(() => tabs[0]?.key || "");
  const activeTab = tabs.find(tab => tab.key === activeKey) || tabs[0];
  const activeLogos = activeTab
    ? logos.filter(logo => (text(logo.countryKey, 160) || text(logo.country, 160).toLocaleLowerCase("en-US")) === activeTab.key)
    : logos;

  useEffect(() => {
    if (!tabs.length) return;
    if (!tabs.some(tab => tab.key === activeKey)) setActiveKey(tabs[0].key);
  }, [activeKey, tabs]);

  useEffect(() => {
    trackRef.current?.scrollTo({ left: 0, behavior: "auto" });
  }, [activeTab?.key]);

  const move = (direction: 1 | -1) => {
    const track = trackRef.current;
    if (!track) return;
    const distance = Math.max(260, Math.round(track.clientWidth * .78));
    const atEnd = track.scrollLeft + track.clientWidth >= track.scrollWidth - 12;
    const atStart = track.scrollLeft <= 12;
    if (direction === 1 && atEnd) track.scrollTo({ left: 0, behavior: "smooth" });
    else if (direction === -1 && atStart) track.scrollTo({ left: track.scrollWidth, behavior: "smooth" });
    else track.scrollBy({ left: distance * direction, behavior: "smooth" });
  };

  useEffect(() => {
    if (isPointerPaused || activeLogos.length < 2 || typeof window === "undefined"
      || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => move(1), 4_000);
    return () => window.clearInterval(timer);
  }, [activeTab?.key, activeLogos.length, isPointerPaused]);

  if (!logos.length || !tabs.length) return null;
  return (
    <section
      className="home-university-wall"
      onMouseEnter={() => setIsPointerPaused(true)}
      onMouseLeave={() => setIsPointerPaused(false)}
    >
      {content.eyebrow ? <p className="home-section-kicker text-center">{text(content.eyebrow, 200)}</p> : null}
      <h2 className="text-center text-3xl font-bold">{text(content.title, 500)}</h2>
      {content.subtitle ? <p className="home-university-wall-subtitle">{text(content.subtitle, 2_000)}</p> : null}
      <div className="home-university-tabs" role="tablist" aria-label={sliderText('catalogPage.countriesTitle')}>
        {tabs.map(tab => <button key={tab.key} type="button" role="tab" aria-selected={tab.key === activeTab?.key} onClick={() => setActiveKey(tab.key)}>{tab.label}</button>)}
      </div>
      <div className="home-university-slider-shell">
        <button className="home-university-slider-control is-previous" type="button" onClick={() => move(-1)} aria-label={sliderText('common.previous')}><ArrowLeft aria-hidden="true" /></button>
        <div ref={trackRef} className="home-university-slider-track" role="tabpanel" aria-label={sliderText('catalogPage.universitiesTitle')}>
          {activeLogos.length ? activeLogos.map((logo, index) => {
            const image = safeImageUrl(logo.imageUrl);
            const href = safeUrl(logo.linkUrl);
            const visual = <>{image ? <img src={image} alt="" loading="lazy" /> : <span className="home-university-placeholder"><Building2 aria-hidden="true" /></span>}<div><strong>{text(logo.name, 200)}</strong>{logo.country ? <span>{text(logo.country, 120)}</span> : null}</div><ArrowRight className="home-university-card-arrow" aria-hidden="true" /></>;
            return href ? <a key={text(logo.id, 64) || index} href={href} rel={href.startsWith("http") ? "noopener noreferrer" : undefined}>{visual}</a> : <div key={text(logo.id, 64) || index}>{visual}</div>;
          }) : <p className="home-university-empty">No active institutions are listed for this country yet.</p>}
        </div>
        <button className="home-university-slider-control is-next" type="button" onClick={() => move(1)} aria-label={sliderText('common.next')}><ArrowRight aria-hidden="true" /></button>
      </div>
    </section>
  );
}

export function Block({ block, index }: { block: PageBlock; index: number }) {
  const { lang: uiLanguage } = useUiLanguage();
  const content = block.content;
  switch (block.blockType) {
    case "home_fallback_hero": {
      const primaryHref = safeUrl(content.ctaUrl);
      const secondaryHref = safeUrl(content.secondaryUrl);
      const signals = items(content.signals, 5);
      const journeySignals = signals.length ? signals : [
        { label: "University admissions", detail: "Program and institution guidance" },
        { label: "Student visa assistance", detail: "Documentation and preparation" },
        { label: "Scholarship guidance", detail: "Funding and eligibility context" },
        { label: "Pre-departure support", detail: "Arrival and accommodation planning" },
      ];
      const serviceIcons = [GraduationCap, Plane, Star, Compass];
      const heroTitle = text(content.title, 500);
      const titleWords = heroTitle.split(/\s+/).filter(Boolean);
      const titleAccent = text(content.titleAccent, 240) || titleWords.slice(0, Math.min(3, titleWords.length)).join(" ");
      const titleRemainder = text(content.titleRemainder, 320) || titleWords.slice(Math.min(3, titleWords.length)).join(" ");
      const destinations = items(content.heroDestinations, 128).map(visual => ({
        title: text(visual.title, 120),
        countryCode: text(visual.countryCode, 2),
        showInHomeHero: visual.showInHomeHero === true,
        universityCount: typeof visual.universityCount === "number" ? visual.universityCount : 0,
        canonicalPath: safeUrl(visual.canonicalPath) || "",
        flagEmoji: text(visual.flagEmoji, 16),
      })).filter(visual => visual.title && visual.canonicalPath && visual.universityCount > 0 && visual.showInHomeHero);
      const mapLayout = layoutHeroDestinations(destinations);
      const mapDestinations = mapLayout.destinations;
      return (
        <section className="home-future-hero relative overflow-hidden">
          <div className="home-future-aurora" aria-hidden="true" />
          <div className="home-future-hero-grid relative z-10 mx-auto grid max-w-7xl items-center gap-14 px-4 py-20 sm:px-6 lg:grid-cols-[1.08fr_.92fr] lg:px-8 lg:py-28">
            <div className="home-future-hero-copy">
              {content.badge ? <div className="home-future-badge"><Sparkles className="h-4 w-4" />{text(content.badge, 200)}</div> : null}
              <h1 className="font-display text-5xl font-bold leading-[1.02] tracking-[-.055em] sm:text-6xl lg:text-7xl">
                <span>{titleAccent}</span>{titleRemainder ? <> {titleRemainder}</> : null}
              </h1>
              {content.subtitle ? <p className="mt-7 max-w-2xl text-lg leading-8 text-white/70 sm:text-xl">{text(content.subtitle)}</p> : null}
              <div className="cms-action-row mt-10 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center">
              {primaryHref && content.ctaLabel ? <Button size="lg" className="rounded-full px-8 h-14 text-base shadow-xl shadow-primary/25 hover:shadow-primary/40 hover:-translate-y-1 transition-all duration-300" asChild><Link href={primaryHref}>{text(content.ctaLabel, 200)} <ArrowRight className="ms-2 w-5 h-5" /></Link></Button> : null}
              {secondaryHref && content.secondaryLabel ? <Button size="lg" variant="outline" className="rounded-full border-white/25 bg-white/5 px-8 h-14 text-base text-white backdrop-blur hover:bg-white/10 hover:text-white transition-all duration-300" asChild><Link href={secondaryHref}>{text(content.secondaryLabel, 200)}</Link></Button> : null}
              </div>
            </div>
            <aside className="home-hero-visual has-destination-map" aria-label={translateUi(uiLanguage, "Study destinations")}>
              <div className={`home-world-map-stage${mapLayout.crowded ? " is-crowded" : ""}`} style={{ minHeight: mapLayout.minHeight }}>
                <div className="home-world-map-land" aria-hidden="true" />
                <svg className="home-world-map-routes" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                  {mapDestinations.map(destination => {
                    const p = destination.mapPosition;
                    return <line key={destination.canonicalPath} x1={p.x} y1={p.y} x2={p.labelX} y2={p.labelY} />;
                  })}
                </svg>
                {mapDestinations.map((destination, destinationIndex) => {
                  const p = destination.mapPosition;
                  return <a key={destination.canonicalPath} href={destination.canonicalPath} title={destination.title} className="home-world-map-destination" style={{ "--pin-x": `${p.x}%`, "--pin-y": `${p.y}%`, "--label-x": `${p.labelX}%`, "--label-y": `${p.labelY}%`, "--pin-delay": `${destinationIndex * -.55}s` } as CSSProperties}>
                    <i className="home-world-map-pin" aria-hidden="true" />
                    <span className="home-world-map-label">{destination.flagEmoji ? <i aria-hidden="true">{destination.flagEmoji}</i> : null}{destination.title}<ArrowRight aria-hidden="true" /></span>
                  </a>;
                })}
              </div>
              {!mapDestinations.length && destinations.length ? <div className="home-world-map-other-destinations">{destinations.slice(0, 6).map(destination => <a href={destination.canonicalPath} key={destination.canonicalPath}>{destination.title}</a>)}</div> : null}
              <div className="home-journey-console">
              <div className="home-console-orbit" aria-hidden="true"><span /><span /><span /></div>
              <div className="home-console-map" aria-hidden="true"><i /><i /><i /><i /><i /></div>
              <div className="home-console-head"><div className="home-console-mark"><Compass className="h-5 w-5" /></div><div><p>{text(content.signalTitle, 300)}</p>{content.signalSubtitle ? <span>{text(content.signalSubtitle, 500)}</span> : null}</div></div>
              <div className="home-console-flow">
                {journeySignals.map((signal, signalIndex) => <article key={signalIndex}><span>{String(signalIndex + 1).padStart(2, "0")}</span><div><strong>{text(signal.label, 120)}</strong><p>{text(signal.detail, 240)}</p></div>{signalIndex < journeySignals.length - 1 ? <i aria-hidden="true" /> : null}</article>)}
              </div>
              <p className="home-console-foot"><span aria-hidden="true" /> {text(content.consoleFooter ?? "Human guidance, connected to one clear view")}</p>
              </div>
            </aside>
          </div>
          <div className="home-hero-service-strip relative z-20 mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            {journeySignals.slice(0, 4).map((signal, signalIndex) => {
              const ServiceIcon = serviceIcons[signalIndex % serviceIcons.length] || GraduationCap;
              return (
              <article key={`${text(signal.label, 120)}-${signalIndex}`}>
                <span><ServiceIcon aria-hidden="true" /></span>
                <div><strong>{text(signal.label, 120)}</strong><p>{text(signal.detail, 240)}</p></div>
                <ArrowRight aria-hidden="true" />
              </article>
              );
            })}
          </div>
        </section>
      );
    }
    case "home_fallback_stats":
      {
        const image = safeImageUrl(content.imageUrl);
        const secondaryImage = safeImageUrl(content.secondaryImageUrl);
        return (
          <section className="home-proof-rail">
            <div className="home-about-layout">
              <div className="home-about-visual" aria-hidden="true">
                {image ? <img className="home-about-image-primary" src={image} alt="" loading="lazy" /> : null}
                {secondaryImage ? <img className="home-about-image-secondary" src={secondaryImage} alt="" loading="lazy" /> : null}
                {(content.experienceValue === undefined || content.experienceValue) ? <div className="home-about-experience"><strong>{text(content.experienceValue ?? "10+", 80)}</strong><span>{text(content.experienceLabel ?? "years of education guidance", 200)}</span></div> : null}
              </div>
              <div className="home-about-copy">
                <p className="home-section-kicker">{text(content.eyebrow, 200)}</p>
                <h2>{text(content.title, 500)}</h2>
                <p className="home-about-lead">{text(content.subtitle, 2_000)}</p>
                <div className="cms-responsive-grid home-about-stats">
                  {items(content.stats, 12).map((stat, statIndex) => (
                    <div key={statIndex} className="home-proof-item">
                      <span>{String(statIndex + 1).padStart(2, "0")}</span>
                      <h3>{text(stat.value, 100)}</h3>
                      <p>{text(stat.label, 200)}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>
        );
      }
    case "home_fallback_features": {
      const iconByName = { Globe2, FileText, ShieldCheck, Compass } as const;
      return (
        <section className="home-bento-section">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="home-section-intro mx-auto mb-14 max-w-3xl text-center">
              <p className="home-section-kicker">{text(content.eyebrow, 200) || translateUi(uiLanguage, "Built around your next decision")}</p>
              <h2 className="text-3xl md:text-4xl font-bold font-display mb-4">{text(content.title, 500)}</h2>
              {content.subtitle ? <p className="text-lg text-muted-foreground">{text(content.subtitle)}</p> : null}
            </div>
            <div className="cms-responsive-grid grid md:grid-cols-3 gap-8">
              {items(content.cards).map((card, cardIndex) => {
                const iconName = text(card.icon, 32) as keyof typeof iconByName;
                const Icon = iconByName[iconName] || Globe2;
                const href = safeUrl(card.linkUrl);
                const image = safeImageUrl(card.imageUrl);
                const body = <><div className="home-service-card-head"><div className="w-14 h-14 rounded-2xl bg-primary/10 flex items-center justify-center"><Icon className="w-7 h-7 text-primary transition-colors duration-300" /></div><h3 className="text-xl font-bold font-display">{text(card.title, 300)}</h3></div><p className="text-muted-foreground leading-relaxed">{text(card.description)}</p>{image ? <div className="home-service-card-media"><img src={image} alt="" loading="lazy" /></div> : null}</>;
                return <article key={cardIndex} className="home-bento-card group">{href ? <a className="home-service-card-body" href={href}>{body}</a> : <div className="home-service-card-body">{body}</div>}</article>;
              })}
            </div>
          </div>
        </section>
      );
    }
    case "hero": {
      const background = safeImageUrl(content.backgroundImage);
      return (
        <section className="relative overflow-hidden px-4 py-24 text-center">
          {background ? <img src={background} alt="" className="absolute inset-0 h-full w-full object-cover opacity-15" loading="eager" /> : null}
          <div className="relative mx-auto max-w-5xl">
            {content.breadcrumbLabel ? <nav className="cms-inner-breadcrumb" aria-label="Breadcrumb"><a href={safeUrl(content.breadcrumbHomeUrl) || "/"}>{text(content.breadcrumbHome, 80) || "Home"}</a><ArrowRight aria-hidden="true" /><span>{text(content.breadcrumbLabel, 200)}</span></nav> : null}
            {content.badge ? <p className="text-sm font-semibold text-primary">{text(content.badge, 200)}</p> : null}
            <h1 className="mt-3 font-display text-4xl font-bold md:text-6xl">{text(content.title, 500)}</h1>
            {content.subtitle ? <p className="mx-auto mt-5 max-w-3xl text-lg text-muted-foreground">{text(content.subtitle)}</p> : null}
            <div className="cms-action-row mt-8 flex flex-wrap justify-center gap-3">
              <ActionLink href={content.ctaUrl} label={content.ctaLabel} />
              <ActionLink href={content.secondaryUrl} label={content.secondaryLabel} secondary />
            </div>
          </div>
        </section>
      );
    }
    case "rich_text":
      return <section className="prose prose-slate mx-auto max-w-3xl px-4 py-12 dark:prose-invert" dangerouslySetInnerHTML={{ __html: sanitizePublicRichText(content.content) }} />;
    case "html_content": {
      const html = sanitizePublicHtmlContent(content.html);
      if (!html && !text(content.title, 500)) return null;
      return <section className="cms-layout-section cms-html-content-section">{content.title ? <h2 className="cms-html-content-title">{text(content.title, 500)}</h2> : null}<div className="cms-html-content" dangerouslySetInnerHTML={{ __html: html }} /></section>;
    }
    case "stats_strip":
      return (
        <section className="cms-responsive-grid mx-auto grid max-w-6xl gap-6 px-4 py-12 text-center sm:grid-cols-2 lg:grid-cols-4">
          {items(content.stats, 12).map((stat, index) => <div key={index} className="rounded-2xl border bg-card p-6"><p className="text-3xl font-bold text-primary">{text(stat.value, 100)}</p><p className="mt-2 text-sm text-muted-foreground">{text(stat.label, 200)}</p></div>)}
        </section>
      );
    case "catalog_grid": {
      if (content.source === "destinations" && content.dataMode !== "manual") return <CountryDirectory title={text(content.title,500)} subtitle={text(content.subtitle)} eyebrow={text(content.eyebrow)}/>;
      const sourceLabels: Record<string, string> = {
        programs: "Programs",
        universities: "Universities",
        destinations: "Destinations",
        cities: "Cities",
      };
      const source = text(content.source, 32).toLowerCase();
      const liveCards = items(content.items, 12);
      const cards = liveCards.length ? liveCards : items(content.fallbackItems, 12);
      const headingId = `catalog-grid-title-${index}`;
      return (
        <section className="home-live-catalog mx-auto max-w-6xl px-4 py-14" aria-labelledby={headingId}>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id={headingId} className="font-display text-3xl font-bold">{text(content.title, 500)}</h2>
              {content.subtitle ? <p className="mt-3 text-muted-foreground">{text(content.subtitle)}</p> : null}
            </div>
            {sourceLabels[source] ? <span className="rounded-full border px-3 py-1 text-xs font-medium text-muted-foreground">{sourceLabels[source]} · {liveCards.length ? translateUi(uiLanguage, "live") : translateUi(uiLanguage, "start here")}</span> : null}
          </div>
          {cards.length > 0 ? (
            <div className={`cms-responsive-grid mt-8 ${catalogLayoutClass(content)}`} tabIndex={content.layout === "carousel" ? 0 : undefined} aria-label={text(content.title, 500)}>
              {cards.map((item, index) => {
                const href = safeUrl(item.canonicalPath);
                const image = safeImageUrl(item.imageUrl);
                const flag = text(item.flagEmoji, 12);
                const card = <>{image ? <div className="home-catalog-media"><img src={image} alt="" loading="lazy" />{flag ? <span>{flag}</span> : null}</div> : null}<div className="home-catalog-copy"><span className="home-card-index">{String(index + 1).padStart(2, "0")}</span><h3 className="text-xl font-semibold">{text(item.title, 500)}</h3>{item.description ? <p className="mt-2 text-muted-foreground">{text(item.description)}</p> : null}<ArrowRight className="mt-6 h-5 w-5" aria-hidden="true" /></div></>;
                return <article key={text(item.id, 64) || index} className="home-catalog-card rounded-2xl border bg-card shadow-sm">{href ? <a href={href} rel={href.startsWith("http") ? "noopener noreferrer" : undefined} className="block h-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">{card}</a> : card}</article>;
              })}
            </div>
          ) : (
            <p className="mt-8 rounded-2xl border border-dashed p-8 text-center text-muted-foreground">{translateUi(uiLanguage, "No published catalogue entries are available yet.")}</p>
          )}
        </section>
      );
    }
    case "feature_cards":
    case "icon_cards":
      {
      const featureIcons = { Map, Search, MessageCircle, Globe2, FileText, ShieldCheck, Star } as const;
      if (content.variant === "home-why") {
        const visual = safeImageUrl(content.imageUrl);
        return <section className="home-why-section"><div className="home-why-inner"><div className="home-why-visual">{visual ? <img src={visual} alt="" loading="lazy" /> : null}<div className="home-why-orbit" aria-hidden="true" /><div className="home-why-brand"><img src="/api/settings/branding/logo?variant=header" alt="Find And Study" loading="lazy" /></div></div><div className="home-why-copy"><p className="home-section-kicker">{text(content.eyebrow, 200)}</p><h2>{text(content.title, 500)}</h2><p className="home-why-lead">{text(content.subtitle, 2_000)}</p><div className="home-why-list">{items(content.cards).map((card, cardIndex) => { const Icon = featureIcons[text(card.icon, 32) as keyof typeof featureIcons] || Star; return <details key={cardIndex} open={cardIndex === 0}><summary><span>{String(cardIndex + 1).padStart(2, "0")}</span><Icon aria-hidden="true" /><strong>{text(card.title, 300)}</strong><i>+</i></summary><p>{text(card.description, 2_000)}</p></details>; })}</div></div></div></section>;
      }
      const featureClass = content.variant === "home-proof" ? "home-pathways home-proof-stories" : "home-pathways";
      return (
        <section className={`${featureClass} mx-auto max-w-6xl px-4 py-14`}>
          {content.eyebrow ? <p className="home-section-kicker text-center">{text(content.eyebrow, 200)}</p> : null}
          <h2 className="text-center font-display text-3xl font-bold">{text(content.title, 500)}</h2>
          {content.subtitle ? <p className="mt-3 text-center text-muted-foreground">{text(content.subtitle)}</p> : null}
          <div className="cms-responsive-grid mt-8 grid gap-5 md:grid-cols-3">
            {items(content.cards).map((card, index) => {
              const href = safeUrl(card.linkUrl);
              const Icon = featureIcons[text(card.icon, 32) as keyof typeof featureIcons] || Star;
              const cardBody = <><div className="home-pathway-icon"><Icon className="h-5 w-5" /></div><span className="home-card-index">{String(index + 1).padStart(2, "0")}</span><h3 className="text-xl font-semibold">{text(card.title, 300)}</h3><p className="mt-2 text-muted-foreground">{text(card.description)}</p>{card.linkLabel ? <p className="mt-5 inline-flex items-center gap-2 font-medium text-primary">{text(card.linkLabel, 200)}<ArrowRight className="h-4 w-4" /></p> : null}</>;
              return <article key={index} className="rounded-2xl border bg-card p-6 shadow-sm">{href ? <a href={href}>{cardBody}</a> : cardBody}</article>;
            })}
          </div>
        </section>
      );
      }
    case "media_text": {
      const image = safeImageUrl(content.imageUrl);
      const href = safeUrl(content.ctaUrl);
      if (content.variant === "about-native-story") {
        return <section className="about-native-story"><div className="about-native-story-visual">{image ? <img src={image} alt={text(content.altText, 300)} loading="lazy" /> : null}<div className="about-native-story-mark"><span>01</span><strong>{text(content.eyebrow, 200) || "Our mission"}</strong></div><div className="about-native-story-orbit" aria-hidden="true"><i /><i /></div></div><div className="about-native-story-copy">{content.eyebrow ? <p className="home-section-kicker">{text(content.eyebrow, 200)}</p> : null}<h2>{text(content.title, 500)}</h2>{content.body ? <p>{text(content.body, 4_000)}</p> : null}{href && content.ctaLabel ? <a href={href}>{text(content.ctaLabel, 200)} <ArrowRight aria-hidden="true" /></a> : null}</div></section>;
      }
      const imageFirst = content.imagePosition !== "right";
      const media = <div className="overflow-hidden rounded-3xl bg-secondary/60">{image ? <img src={image} alt={text(content.altText, 300)} className="h-full min-h-80 w-full object-cover" loading="lazy" /> : <div className="flex min-h-80 items-center justify-center text-sm text-muted-foreground">{translateUi(uiLanguage, "Image")}</div>}</div>;
      const editorial = <div className="flex flex-col justify-center py-4">{content.eyebrow ? <p className="text-sm font-semibold uppercase tracking-[0.18em] text-primary">{text(content.eyebrow, 200)}</p> : null}<h2 className="mt-3 font-display text-3xl font-bold md:text-5xl">{text(content.title, 500)}</h2>{content.body ? <p className="mt-5 text-lg leading-8 text-muted-foreground">{text(content.body, 4_000)}</p> : null}{href && content.ctaLabel ? <p className="mt-7"><a href={href} className="inline-flex rounded-full bg-primary px-6 py-3 font-semibold text-primary-foreground">{text(content.ctaLabel, 200)}</a></p> : null}</div>;
      return <section className="cms-responsive-grid mx-auto grid max-w-6xl gap-10 px-4 py-16 md:grid-cols-2 md:items-stretch">{imageFirst ? <>{media}{editorial}</> : <>{editorial}{media}</>}</section>;
    }
    case "image_gallery": {
      const columnClass = content.columns === "2" ? "sm:grid-cols-2" : content.columns === "4" ? "sm:grid-cols-2 lg:grid-cols-4" : "sm:grid-cols-2 lg:grid-cols-3";
      return <section className="mx-auto max-w-6xl px-4 py-16"><div className="max-w-3xl"><h2 className="font-display text-3xl font-bold md:text-4xl">{text(content.title, 500)}</h2>{content.subtitle ? <p className="mt-3 text-lg text-muted-foreground">{text(content.subtitle)}</p> : null}</div><div className={`cms-responsive-grid mt-8 grid gap-5 ${columnClass}`}>{items(content.images, 24).map((item, galleryIndex) => { const image = safeImageUrl(item.imageUrl); const href = safeUrl(item.linkUrl); const visual = <figure className="group overflow-hidden rounded-2xl border bg-card"><div className="aspect-[4/3] overflow-hidden bg-secondary/60">{image ? <img src={image} alt={text(item.altText, 300)} className="h-full w-full object-cover transition duration-500 group-hover:scale-105" loading="lazy" /> : null}</div>{item.caption ? <figcaption className="p-4 text-sm font-medium">{text(item.caption, 300)}</figcaption> : null}</figure>; return href ? <a key={galleryIndex} href={href}>{visual}</a> : <div key={galleryIndex}>{visual}</div>; })}</div></section>;
    }
    case "process_steps":
      return <section className={`home-timeline px-4 py-20${content.variant === "about-native-process" ? " about-native-process" : ""}`}><div className="mx-auto max-w-6xl"><div className="home-process-intro"><div className="home-process-emblem"><Plane aria-hidden="true" /><FileText aria-hidden="true" /></div><div><p className="home-section-kicker">{translateUi(uiLanguage, "How it works")}</p><h2 className="font-display text-3xl font-bold md:text-5xl">{text(content.title, 500)}</h2>{content.subtitle ? <p className="mt-4 text-lg leading-8 text-muted-foreground">{text(content.subtitle)}</p> : null}</div></div><ol className="cms-responsive-grid mt-12 grid gap-5 md:grid-cols-3">{items(content.steps, 12).map((step, stepIndex) => <li key={stepIndex} className="home-timeline-step"><div className="home-step-icon">{stepIndex === 0 ? <Globe2 /> : stepIndex === 1 ? <FileText /> : <Plane />}</div><span>{text(step.number, 32) || String(stepIndex + 1).padStart(2, "0")}</span><i aria-hidden="true" /><h3>{text(step.title, 300)}</h3><p>{text(step.description, 2_000)}</p></li>)}</ol></div></section>;
    case "quote_banner": {
      const portrait = safeImageUrl(content.imageUrl);
      return <section className="mx-auto max-w-6xl px-4 py-16"><blockquote className="relative overflow-hidden rounded-[2rem] bg-slate-950 px-8 py-12 text-white md:px-14"><div className="absolute -end-8 -top-16 text-[14rem] font-serif leading-none text-white/5" aria-hidden="true">“</div><div className="relative flex flex-col gap-8 md:flex-row md:items-center">{portrait ? <img src={portrait} alt="" className="h-20 w-20 shrink-0 rounded-full object-cover ring-4 ring-white/10" loading="lazy" /> : null}<div><p className="max-w-4xl font-display text-2xl font-semibold leading-relaxed md:text-4xl">“{text(content.quote, 4_000)}”</p>{content.author || content.role ? <footer className="mt-6 text-sm text-white/70"><strong className="text-white">{text(content.author, 200)}</strong>{content.role ? ` · ${text(content.role, 300)}` : ""}</footer> : null}</div></div></blockquote></section>;
    }
    case "cta_banner":
      return <section className="home-future-cta mx-auto my-12 max-w-6xl overflow-hidden rounded-[2rem] px-6 py-16 text-center"><Sparkles className="mx-auto mb-6 h-7 w-7" /><h2 className="text-3xl font-bold md:text-5xl">{text(content.title, 500)}</h2><p className="mx-auto mt-5 max-w-2xl text-lg">{text(content.subtitle)}</p><div className="cms-action-row mt-9 flex flex-wrap justify-center gap-3"><ActionLink href={content.ctaUrl} label={content.ctaLabel} secondary /><ActionLink href={content.secondaryUrl} label={content.secondaryLabel} secondary /></div></section>;
    case "faq":
      return <section className="cms-inner-faq mx-auto max-w-6xl px-4 py-14"><div className="cms-inner-faq-intro"><p className="cms-inner-faq-kicker">Find And Study</p><h2 className="text-3xl font-bold">{text(content.title, 500)}</h2>{content.subtitle ? <p className="mt-3 text-muted-foreground">{text(content.subtitle)}</p> : null}<div className="cms-inner-faq-brand home-faq-brand"><span><img src="/api/settings/branding/logo?variant=header" alt="Find And Study" loading="lazy" /></span></div></div><div className="cms-inner-faq-list home-faq-list">{items(content.items, 50).map((item, index) => <details key={index}><summary className="cursor-pointer font-semibold"><span>{text(item.question, 500)}</span><i aria-hidden="true">+</i></summary><p className="mt-3 text-muted-foreground">{text(item.answer, 4_000)}</p></details>)}</div></section>;
    case "team_grid": {
      const members = items(content.members);
      if (!members.length) return null;
      const supportIcons = [GraduationCap, FileText, Users, Compass];
      return <section className={content.variant === "home-support-team" ? "home-support-team" : "mx-auto max-w-6xl px-4 py-14"}><div className="home-support-team-inner"><div className="home-support-team-intro">{content.eyebrow ? <p className="home-section-kicker">{text(content.eyebrow, 200)}</p> : null}<h2>{text(content.title, 500)}</h2>{content.subtitle ? <p>{text(content.subtitle, 2_000)}</p> : null}<a href={safeUrl(content.ctaUrl) || "/en/contact"}>{translateUi(uiLanguage, "Meet your next step")} <ArrowRight /></a></div><div className="cms-responsive-grid home-support-team-grid">{members.map((member, index) => { const photo = safeImageUrl(member.photo); const Icon = supportIcons[index % supportIcons.length] || Users; return <article key={index}>{photo ? <img src={photo} alt={text(member.name, 200)} loading="lazy" /> : <div className="home-support-avatar"><Icon aria-hidden="true" /></div>}<div><h3>{text(member.name, 200)}</h3><p>{text(member.role, 200)}</p><small>{text(member.bio)}</small></div></article>; })}</div></div></section>;
    }
    case "office_list": {
      const offices = items(content.offices);
      if (!offices.length) return null;
      return <section id="offices" className="mx-auto max-w-6xl scroll-mt-28 px-4 py-14"><h2 className="text-center text-3xl font-bold">{text(content.title, 500)}</h2><div className="cms-responsive-grid mt-8 grid gap-5 md:grid-cols-2">{offices.map((office, index) => <article key={index} className="rounded-2xl border p-6"><h3 className="text-xl font-semibold">{text(office.name, 300)}</h3><p className="mt-1 text-primary">{text(office.city, 200)}</p><p className="mt-3 text-muted-foreground">{text(office.address)}</p><p className="mt-3 text-sm">{text(office.phone, 100)} {text(office.email, 320)}</p></article>)}</div></section>;
    }
    case "logo_grid": {
      const logos = items(content.logos, 40);
      if (!logos.length) return null;
      if (content.variant === "home-universities") return <UniversityCountrySlider content={content} />;
      return <section className={content.variant === "home-universities" ? "home-university-wall" : "mx-auto max-w-6xl px-4 py-14"}>{content.eyebrow ? <p className="home-section-kicker text-center">{text(content.eyebrow, 200)}</p> : null}<h2 className="text-center text-3xl font-bold">{text(content.title, 500)}</h2>{content.subtitle ? <p className="home-university-wall-subtitle">{text(content.subtitle, 2_000)}</p> : null}<div className="home-university-grid">{logos.map((logo, index) => { const image = safeImageUrl(logo.imageUrl); const href = safeUrl(logo.linkUrl); const visual = <>{image ? <img src={image} alt={text(logo.name, 200)} loading="lazy" /> : <Building2 aria-hidden="true" />}<strong>{text(logo.name, 200)}</strong>{logo.country ? <span>{text(logo.country, 120)}</span> : null}</>; return href ? <a key={index} href={href} rel={href.startsWith("http") ? "noopener noreferrer" : undefined}>{visual}</a> : <div key={index}>{visual}</div>; })}</div></section>;
    }
    case "testimonials": {
      const testimonials = items(content.items);
      if (!testimonials.length) return null;
      return <section className="mx-auto max-w-6xl px-4 py-14"><h2 className="text-center text-3xl font-bold">{text(content.title, 500)}</h2><div className="cms-responsive-grid mt-8 grid gap-5 md:grid-cols-2">{testimonials.map((item, index) => <blockquote key={index} className="rounded-2xl border bg-card p-6"><p className="text-lg">“{text(item.content, 4_000)}”</p><footer className="mt-4 text-sm text-muted-foreground">{text(item.name, 200)}{item.role ? ` · ${text(item.role, 200)}` : ""}</footer></blockquote>)}</div></section>;
    }
    case "grid_box":
      return <section className={`cms-layout-section${content.variant === "home-journal" ? " home-journal-section" : ""}${content.variant === "about-native-values" ? " about-native-values" : ""}`}><div className="cms-section-heading">{content.eyebrow ? <p className="cms-section-eyebrow">{text(content.eyebrow, 200)}</p> : null}<h2>{text(content.title, 500)}</h2>{content.subtitle ? <p>{text(content.subtitle)}</p> : null}</div><div className={`cms-responsive-grid cms-grid-box-grid ${responsiveColumns(content.columns)}`}>{items(content.cards, 24).map((card, cardIndex) => { const image = safeImageUrl(card.imageUrl); const href = safeUrl(card.linkUrl); const body = <><div className="cms-grid-box-media">{image ? <img src={image} alt="" loading="lazy" /> : <span aria-hidden="true">{String(cardIndex + 1).padStart(2, "0")}</span>}</div><div className="cms-grid-box-copy"><span className="home-card-index">{String(cardIndex + 1).padStart(2, "0")}</span><h3>{text(card.title, 300)}</h3>{card.description ? <p>{text(card.description, 2_000)}</p> : null}{href && card.linkLabel ? <span className="cms-inline-link">{text(card.linkLabel, 200)} <ArrowRight className="h-4 w-4" aria-hidden="true" /></span> : null}</div></>; return <article key={cardIndex} className="cms-grid-box-card">{href ? <a href={href} rel={href.startsWith("http") ? "noopener noreferrer" : undefined}>{body}</a> : body}</article>; })}</div></section>;
    case "scroll_box": {
      const cardSize = ["compact", "wide"].includes(text(content.cardSize, 16)) ? text(content.cardSize, 16) : "standard";
      return <section className="cms-layout-section cms-scroll-section"><div className="cms-section-heading"><h2>{text(content.title, 500)}</h2>{content.subtitle ? <p>{text(content.subtitle)}</p> : null}</div><div className="cms-horizontal-scroll" data-card-size={cardSize} tabIndex={0} aria-label={text(content.title, 500) || "Scrollable content"}>{items(content.items, 30).map((item, itemIndex) => { const image = safeImageUrl(item.imageUrl); const href = safeUrl(item.linkUrl); const body = <>{image ? <img src={image} alt="" loading="lazy" /> : null}<div><span>{String(itemIndex + 1).padStart(2, "0")}</span><h3>{text(item.title, 300)}</h3>{item.description ? <p>{text(item.description, 2_000)}</p> : null}{href && item.linkLabel ? <strong className="cms-inline-link">{text(item.linkLabel, 200)} <ArrowRight className="h-4 w-4" aria-hidden="true" /></strong> : null}</div></>; return <article key={itemIndex} className="cms-scroll-card">{href ? <a href={href} rel={href.startsWith("http") ? "noopener noreferrer" : undefined}>{body}</a> : body}</article>; })}</div></section>;
    }
    case "carousel_box":
      return <section className="cms-layout-section cms-carousel-section"><div className="cms-section-heading"><h2>{text(content.title, 500)}</h2>{content.subtitle ? <p>{text(content.subtitle)}</p> : null}</div><div className="cms-carousel-track" tabIndex={0} aria-label={text(content.title, 500) || "Featured content carousel"}>{items(content.slides, 20).map((slide, slideIndex) => { const image = safeImageUrl(slide.imageUrl); const href = safeUrl(slide.linkUrl); return <article key={slideIndex} className="cms-carousel-slide">{image ? <img src={image} alt="" loading="lazy" /> : <div className="cms-carousel-placeholder" aria-hidden="true" />}<div className="cms-carousel-copy">{slide.eyebrow ? <p className="cms-section-eyebrow">{text(slide.eyebrow, 200)}</p> : null}<h3>{text(slide.title, 300)}</h3>{slide.description ? <p>{text(slide.description, 2_000)}</p> : null}{href && slide.linkLabel ? <a className="cms-carousel-link" href={href} rel={href.startsWith("http") ? "noopener noreferrer" : undefined}>{text(slide.linkLabel, 200)} <ArrowRight className="h-4 w-4" aria-hidden="true" /></a> : null}</div></article>; })}</div></section>;
    case "column_layout":
      return <section className="cms-layout-section"><div className="cms-section-heading"><h2>{text(content.title, 500)}</h2>{content.subtitle ? <p>{text(content.subtitle)}</p> : null}</div><div className={`cms-responsive-grid cms-column-layout-grid ${responsiveColumns(content.columns)}`}>{items(content.items, 16).map((item, itemIndex) => { const href = safeUrl(item.linkUrl); return <article key={itemIndex}><span className="cms-column-number">{String(itemIndex + 1).padStart(2, "0")}</span>{item.eyebrow ? <p className="cms-section-eyebrow">{text(item.eyebrow, 200)}</p> : null}<h3>{text(item.title, 300)}</h3>{item.body ? <p>{text(item.body, 3_000)}</p> : null}{href && item.linkLabel ? <a className="cms-inline-link" href={href} rel={href.startsWith("http") ? "noopener noreferrer" : undefined}>{text(item.linkLabel, 200)} <ArrowRight className="h-4 w-4" aria-hidden="true" /></a> : null}</article>; })}</div></section>;
    case "progress_bars":
      return <section className="cms-layout-section cms-progress-section"><div className="cms-section-heading"><h2>{text(content.title, 500)}</h2>{content.subtitle ? <p>{text(content.subtitle)}</p> : null}</div><div className="cms-progress-list">{items(content.items, 20).map((item, itemIndex) => { const value = progressValue(item.value); return <div key={itemIndex} className="cms-progress-item"><div className="cms-progress-label"><div><strong>{text(item.label, 300)}</strong>{item.note ? <small>{text(item.note, 500)}</small> : null}</div><span>{value}%</span></div><progress max={100} value={value} aria-label={text(item.label, 300)}>{value}%</progress></div>; })}</div></section>;
    case "counter_grid": {
      if (content.variant === "home-offer") {
        const image = safeImageUrl(content.imageUrl);
        const secondaryImage = safeImageUrl(content.secondaryImageUrl);
        return <section className="home-offer-section"><div className="home-offer-inner"><div className="home-offer-copy"><p className="home-section-kicker">{text(content.eyebrow, 200)}</p><h2>{text(content.title, 500)}</h2><p>{text(content.subtitle, 2_000)}</p><div className="home-offer-metrics">{items(content.items, 16).map((item, itemIndex) => <article key={itemIndex}><strong>{text(item.value, 80)}</strong><div><h3>{text(item.label, 300)}</h3><p>{text(item.description, 1_000)}</p></div></article>)}</div><a href={safeUrl(content.ctaUrl) || "/en/contact"}>{text(content.ctaLabel ?? "Start your journey")} <ArrowRight /></a></div><div className="home-offer-visual">{image ? <img src={image} alt="" loading="lazy" /> : null}<div className="home-offer-highlight"><strong>{text(content.highlightTitle ?? "One connected plan")}</strong><span>{text(content.highlightText ?? "Research, preparation and progress")}</span></div>{secondaryImage ? <img src={secondaryImage} alt="" loading="lazy" /> : null}</div></div></section>;
      }
      if (content.variant === "about-native-proof") {
        return <section className="about-native-proof" aria-label={text(content.title, 500) || "How we support students"}><div className="about-native-proof-grid">{items(content.items, 16).map((item, itemIndex) => <article key={itemIndex}><span>{String(itemIndex + 1).padStart(2, "0")}</span><div><h3>{text(item.label, 300)}</h3>{item.description ? <p>{text(item.description, 1_000)}</p> : null}</div><ArrowRight aria-hidden="true" /></article>)}</div></section>;
      }
      return <section className="cms-layout-section cms-counter-section"><div className="cms-section-heading"><h2>{text(content.title, 500)}</h2>{content.subtitle ? <p>{text(content.subtitle)}</p> : null}</div><div className={`cms-responsive-grid cms-counter-grid ${responsiveColumns(content.columns)}`}>{items(content.items, 16).map((item, itemIndex) => <article key={itemIndex}><p className="cms-counter-value"><span>{text(item.prefix, 40)}</span>{text(item.value, 80)}<span>{text(item.suffix, 40)}</span></p><h3>{text(item.label, 300)}</h3>{item.description ? <p>{text(item.description, 1_000)}</p> : null}</article>)}</div></section>;
    }
    case "logo_marquee": {
      const logos = items(content.items, 40);
      if (!logos.length) return null;
      return <section className="cms-layout-section cms-logo-marquee-section"><div className="cms-section-heading"><h2>{text(content.title, 500)}</h2>{content.subtitle ? <p>{text(content.subtitle)}</p> : null}</div><div className="cms-logo-marquee" tabIndex={0} aria-label={text(content.title, 500) || "Partner logos"}>{logos.map((item, itemIndex) => { const image = safeImageUrl(item.imageUrl); const href = safeUrl(item.linkUrl); const logo = <>{image ? <img src={image} alt={text(item.name, 200)} loading="lazy" /> : <strong>{text(item.name, 200)}</strong>}</>; return href ? <a key={itemIndex} href={href} rel={href.startsWith("http") ? "noopener noreferrer" : undefined}>{logo}</a> : <div key={itemIndex}>{logo}</div>; })}</div></section>;
    }
    case "section_title":
      return <section className="mx-auto max-w-6xl px-4 py-10 text-center"><h2 className="text-3xl font-bold">{text(content.title, 500)}</h2>{content.subtitle ? <p className="mt-3 text-muted-foreground">{text(content.subtitle)}</p> : null}</section>;
    case "spacer_divider": {
      return <div aria-hidden="true" className={`mx-auto max-w-6xl px-4 ${spacerHeightClass(content.height)}`}>{content.showDivider ? <hr /> : null}</div>;
    }
    default:
      return null;
  }
}

export default function PublicPage({ slug }: { slug: string }) {
  const { lang: uiLanguage } = useUiLanguage();
  const { lang, localePath } = useI18n();
  const [page, setPage] = useState<PageResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setFailed(false);
    setPage(null);
    customFetch<PageResponse>(`/api/public/web/pages/${encodeURIComponent(slug)}?locale=${encodeURIComponent(lang)}`, { method: "GET" })
      .then((value) => { if (active) setPage(value); })
      .catch(() => { if (active) setFailed(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [lang, slug]);

  useSeo({
    title: page?.meta.title || SITE_NAME,
    description: page?.meta.description || "",
    canonical: page ? `${SITE_URL}${page.meta.canonicalPath}` : undefined,
    noindex: !page?.meta.indexable,
    lang,
    alternates: page?.meta.alternatePaths,
    ogTitle: typeof page?.data.seo?.ogTitle === "string" ? page.data.seo.ogTitle : undefined,
    ogDescription: typeof page?.data.seo?.ogDescription === "string" ? page.data.seo.ogDescription : undefined,
    ogImage: typeof page?.data.seo?.ogImageUrl === "string" ? page.data.seo.ogImageUrl : undefined,
    twitterTitle: typeof page?.data.seo?.twitterTitle === "string" ? page.data.seo.twitterTitle : undefined,
    twitterDescription: typeof page?.data.seo?.twitterDescription === "string" ? page.data.seo.twitterDescription : undefined,
    twitterImage: typeof page?.data.seo?.twitterImageUrl === "string" ? page.data.seo.twitterImageUrl : undefined,
  });
  const schema = useMemo(() => {
    if (!page) return [];
    const webPage = {
      "@type": "WebPage",
      "@id": `${SITE_URL}${page.meta.canonicalPath}#webpage`,
      name: page.data.title,
      description: page.meta.description,
      url: `${SITE_URL}${page.meta.canonicalPath}`,
      datePublished: page.data.publishedAt,
      inLanguage: lang,
      isPartOf: { "@type": "WebSite", name: SITE_NAME, url: SITE_URL },
    };
    const catalogueLists = page.meta.indexable ? page.data.blocks.flatMap((block) => {
      if (block.blockType !== "catalog_grid") return [];
      const entries = items(block.content.items, 12).flatMap((item) => {
        const href = safeUrl(item.canonicalPath);
        const name = text(item.title, 500);
        return href && name ? [{ "@type": "ListItem", url: href.startsWith("/") ? `${SITE_URL}${href}` : href, name }] : [];
      });
      if (entries.length === 0) return [];
      return [{
        "@type": "ItemList",
        name: text(block.content.title, 500) || "Catalogue",
        numberOfItems: entries.length,
        itemListElement: entries.map((entry, index) => ({ ...entry, position: index + 1 })),
      }];
    }) : [];
    return { "@context": "https://schema.org", "@graph": [webPage, ...catalogueLists] };
  }, [lang, page]);
  useJsonLd(schema);

  if (loading) return <main className="mx-auto max-w-6xl px-4 py-28" aria-busy="true" aria-live="polite"><div role="status" aria-label={translateUi(uiLanguage, "Loading page")} className="h-12 w-2/3 animate-pulse rounded bg-secondary" /><div className="mt-8 h-80 animate-pulse rounded-3xl bg-secondary" /></main>;
  if (failed || !page) {
    return <main className="mx-auto max-w-3xl px-4 py-28 text-center"><FileText className="mx-auto h-14 w-14 text-muted-foreground/30" /><h1 className="mt-5 text-2xl font-bold">{translateUi(uiLanguage, "Page not found")}</h1><p className="mt-2 text-muted-foreground">{translateUi(uiLanguage, "This page is unavailable or has not been published in this language.")}</p><Button asChild variant="outline" className="mt-7 rounded-full"><Link href={localePath("")}><ArrowLeft className="mr-2 h-4 w-4" />{SITE_NAME}</Link></Button></main>;
  }
  return <CmsPageCanvas><div data-public-page-version={page.data.versionNumber}>{page.data.blocks.map((block, index) => <CmsBlock block={block} index={index} variables={{ siteName: SITE_NAME, pageTitle: page.data.title, pageSlug: page.data.slug, pageLocale: lang }} key={`${block.blockType}-${block.sortOrder}-${index}`} />)}</div></CmsPageCanvas>;
}
