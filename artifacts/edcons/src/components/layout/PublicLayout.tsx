import { translateUi, useUiLanguage } from "@/lib/ui-localization";
import { type ComponentProps, ReactNode, useState, useRef, useEffect, useLayoutEffect, useId, startTransition } from "react";
import { createPortal } from "react-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { Link, useLocation } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useI18n } from "@/hooks/use-i18n";
import { useTheme } from "@/contexts/ThemeContext";
import { Button } from "@/components/ui/button";
import { GraduationCap, Menu, X, ChevronDown, ChevronRight, ArrowLeft, ArrowUpRight, Search, Globe2, Mail, Phone, MapPin, LoaderCircle, Clock3 } from "lucide-react";
import { SUPPORTED_LANGUAGES, LANGUAGE_META, LANGUAGE_COUNTRY_CODES, type Language } from "@/lib/i18n/index";
import { loadCriticalPublicLanguage } from "@/lib/i18n/context";
import { prefetchPublicDetailForLanguage } from "@/pages/public/publicDetailQuery";
import { CountryFlag } from "@/components/CountryFlag";
import { CookieBanner } from "@/components/CookieBanner";
import { STUDENT_SERVICES, serviceCopy, servicePath } from "@/lib/website/studentServices";
import type { PublicCountryItem } from "@/lib/website/countryDirectory";
import { headerCountryIndex, isHeaderDestinationGroup, matchHeaderDestination, mergeHeaderDestinations, type HeaderLink } from "@/lib/website/headerDestinations";
import type { ImportedPageLanguage, ImportedPageLanguages } from "@/lib/website/importedPublicPage";

function languageOption(code: ImportedPageLanguage) {
  return code === "az"
    ? { nativeName: "Azərbaycan dili", country: "az" }
    : { nativeName: LANGUAGE_META[code].nativeName, country: LANGUAGE_COUNTRY_CODES[code] };
}

type HeaderDirectory = { searchLabel: string; emptyLabel: string; status?: string };
type HeaderItem = {
  id: number; href: string; label: string; target: string; localizedPage: boolean;
  localizations: Record<string, { label?: string; url?: string }>;
  children?: HeaderItem[];
};
type HeaderNavigation = { configured: boolean; items: HeaderItem[] };
const generalLinks = [
  ["/", "Home", "nav.home"], ["/about", "About Us", "nav.about"], ["/countries", "Countries", "nav.countries"],
  ["/programs", "Programs", "nav.programs"], ["/blog", "Blog", "nav.blog"], ["/contact", "Contact", "nav.contact"],
] as const;

function HeaderAnchor({ href, target, ...props }: ComponentProps<"a"> & { href: string }) {
  if (href.startsWith("/") && target !== "_blank") return <Link href={href} {...props} />;
  return <a href={href} target={target} rel={target === "_blank" ? "noopener noreferrer" : undefined} {...props} />;
}

function HeaderSubLinks({ links, currentPath, onNavigate, onDestination, directory, locale }: {
  links: HeaderLink[];
  currentPath: string;
  onNavigate: () => void;
  onDestination?: (link: HeaderLink) => void;
  directory?: HeaderDirectory;
  locale: string;
}) {
  const [openBranch, setOpenBranch] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [placement, setPlacement] = useState<{ top: number; side: "start" | "end" }>({ top: 0, side: "end" });
  const listRef = useRef<HTMLUListElement>(null);
  const rowRef = useRef<HTMLLIElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const controls = useId();
  const visibleLinks = directory && search.trim() ? links.filter(link => matchHeaderDestination(link, search)) : links;
  const selected = visibleLinks.find(link => link.key === openBranch);

  useLayoutEffect(() => {
    if (!selected?.key) return;
    const list = listRef.current;
    const row = rowRef.current;
    const panel = panelRef.current;
    const dropdown = panel?.offsetParent;
    if (!list || !row || !panel || !dropdown) return;

    const positionPanel = () => {
      const listBounds = list.getBoundingClientRect();
      const rowBounds = row.getBoundingClientRect();
      if (rowBounds.bottom <= listBounds.top || rowBounds.top >= listBounds.bottom) {
        setOpenBranch(null);
        return;
      }
      const viewport = document.documentElement;
      const rtl = getComputedStyle(list).direction === "rtl";
      const spareAtEnd = rtl ? listBounds.left : viewport.clientWidth - listBounds.right;
      const spareAtStart = rtl ? viewport.clientWidth - listBounds.right : listBounds.left;
      const side = spareAtEnd < panel.offsetWidth && spareAtStart > spareAtEnd ? "start" : "end";
      const dropdownTop = dropdown.getBoundingClientRect().top;
      const bottomLimit = Math.max(dropdownTop, viewport.clientHeight - panel.offsetHeight - 8);
      const top = Math.min(Math.max(rowBounds.top, listBounds.top), bottomLimit) - dropdownTop;
      setPlacement(current => current.top === top && current.side === side ? current : { top, side });
    };

    positionPanel();
    list.addEventListener("scroll", positionPanel, { passive: true });
    window.addEventListener("resize", positionPanel);
    window.addEventListener("scroll", positionPanel, { passive: true });
    return () => {
      list.removeEventListener("scroll", positionPanel);
      window.removeEventListener("resize", positionPanel);
      window.removeEventListener("scroll", positionPanel);
    };
  }, [selected?.key]);

  function openDestination(link: HeaderLink, toggle = false) {
    if (onDestination) {
      onDestination(link);
      return;
    }
    setOpenBranch(current => toggle && current === link.key ? null : link.key);
  }

  return (
    <>
      {directory && (
        <div className="rounded-t-2xl border-b border-border bg-muted/30 p-3">
          <label className="flex min-h-10 items-center gap-2.5 rounded-xl border border-border bg-background px-3 shadow-sm focus-within:border-primary">
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <input aria-label={directory.searchLabel} className="w-full min-w-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              type="search" placeholder={directory.searchLabel} value={search}
              onChange={event => { setSearch(event.target.value); setOpenBranch(null); }} />
          </label>
        </div>
      )}
      <ul ref={listRef} className={directory
        ? "max-h-80 space-y-0.5 overflow-y-auto overscroll-contain p-2"
        : onDestination ? "" : "max-h-[calc(100dvh-8rem)] overflow-y-auto p-2"}>
        {visibleLinks.map(link => {
          const hasChildren = Boolean(link.children?.length);
          const expanded = openBranch === link.key;
          const linkLocale = /^\/([a-z]{2})(?:\/|$)/.exec(link.href)?.[1];
          const alternateLocale = linkLocale && linkLocale !== locale ? linkLocale : undefined;
          return (
            <li key={link.key} ref={expanded ? rowRef : undefined} className={`flex items-center gap-0.5 rounded-xl transition-colors ${expanded ? "bg-primary/10 text-primary" : "hover:bg-muted"}`}
              onPointerEnter={!onDestination ? event => {
                if (event.pointerType !== "mouse") return;
                if (hasChildren) openDestination(link);
                else setOpenBranch(null);
              } : undefined}>
              <HeaderAnchor href={link.href} target={link.target} onClick={onNavigate} hrefLang={alternateLocale}
                aria-current={currentPath === link.href ? "page" : undefined}
                className={`flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2.5 py-2 text-sm text-foreground hover:text-primary focus-visible:bg-primary/5 aria-[current=page]:text-primary ${hasChildren ? "font-semibold" : ""}`}>
                {link.countryCode ? (
                  <span className="grid h-7 w-8 shrink-0 place-items-center rounded-lg border border-border bg-background">
                    <CountryFlag code={link.countryCode} alt="" hideOnError />
                  </span>
                ) : directory && headerCountryIndex.test(link.href) ? (
                  <span className="grid h-7 w-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                    <Globe2 className="h-4 w-4" aria-hidden="true" />
                  </span>
                ) : null}
                <span className="min-w-0 flex-1 break-words">{link.label}</span>
                {alternateLocale && (
                  <span aria-hidden="true" className="shrink-0 text-xs text-muted-foreground">{alternateLocale.toUpperCase()}</span>
                )}
                {!hasChildren && !directory && !onDestination && <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
              </HeaderAnchor>
              {hasChildren && (
                <Button type="button" variant={expanded ? "secondary" : "ghost"} size="icon" className="h-11 w-11 shrink-0"
                  aria-label={link.label} aria-expanded={onDestination ? undefined : expanded}
                  aria-controls={!onDestination && expanded ? controls : undefined}
                  onClick={() => openDestination(link, true)}>
                  <ChevronRight aria-hidden="true" className="rtl:rotate-180" />
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {directory && (directory.status || !visibleLinks.length) && (
        <p className="px-4 pb-3 text-sm text-muted-foreground" role="status">{directory.status ?? directory.emptyLabel}</p>
      )}
      {!!selected?.children?.length && (
        <div ref={panelRef} style={{ top: placement.top }}
          className={`absolute w-72 ${placement.side === "end" ? "start-full ps-2" : "end-full pe-2"}`}>
          <section id={controls} aria-label={selected.label} className="overflow-hidden rounded-2xl border border-border bg-card shadow-xl">
            <div className="border-b border-border bg-primary/5 px-4 py-3 text-sm font-semibold text-foreground">{selected.label}</div>
            <HeaderSubLinks links={selected.children} locale={locale} currentPath={currentPath} onNavigate={onNavigate} />
          </section>
        </div>
      )}
    </>
  );
}

function useHeaderDirectory(baseUrl: string, locale: string, enabled: boolean) {
  return useQuery<PublicCountryItem[]>({
    queryKey: ["public-active-countries", locale], enabled, staleTime: 60_000, retry: 1,
    queryFn: async ({ signal }) => {
      const response = await fetch(`${baseUrl}/api/public/destinations?scope=active&locale=${encodeURIComponent(locale)}`, {
        credentials: "omit", signal,
      });
      if (!response.ok) throw new Error("Destinations unavailable");
      return response.json();
    },
  });
}

export function PublicLayout({ children, pageLanguages, pageLanguage, slots }: {
  children: ReactNode;
  pageLanguages?: ImportedPageLanguages;
  pageLanguage?: ImportedPageLanguage;
  slots?: { header: HTMLElement; footer: HTMLElement };
}) {
  const { lang: uiLanguage } = useUiLanguage();
  const { t, lang, setLang, localePath, isRTL } = useI18n();
  const { settings, resolvedTheme } = useTheme();
  const [location, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [langOpen, setLangOpen] = useState(false);
  const [desktopSection, setDesktopSection] = useState<string | null>(null);
  const [switchingTo, setSwitchingTo] = useState<Language | null>(null);
  const [langSwitchFailed, setLangSwitchFailed] = useState(false);
  const [headerLogoFailed, setHeaderLogoFailed] = useState(false);
  const langRef = useRef<HTMLDivElement>(null);
  const [mobileSection, setMobileSection] = useState<string | null>(null);
  const [mobileDestination, setMobileDestination] = useState<HeaderLink | null>(null);
  const destinationBack = useRef<HTMLButtonElement>(null);
  const destinationTrigger = useRef<string | null>(null);
  const mobileNav = useRef<HTMLElement>(null);
  useEffect(() => {
    if (mobileDestination) {
      destinationBack.current?.focus();
    } else if (destinationTrigger.current) {
      const trigger = [...(mobileNav.current?.querySelectorAll("button") ?? [])]
        .find(button => button.getAttribute("aria-label") === destinationTrigger.current);
      trigger?.focus();
      destinationTrigger.current = null;
    }
  }, [mobileDestination]);
  const closeMobileMenu = () => setMobileOpen(false);
  const mobileLinkClass = "flex min-h-11 flex-1 items-center rounded-lg px-3 py-3 font-medium hover:bg-secondary aria-[current=page]:bg-primary/10 aria-[current=page]:text-primary";

  useEffect(() => { setMobileOpen(false); }, [location]);
  useEffect(() => {
    if (!mobileOpen) return;
    const desktop = window.matchMedia("(min-width: 80rem)");
    const closeOnDesktop = () => { if (desktop.matches) setMobileOpen(false); };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [mobileOpen]);


  const BASE_URL = import.meta.env.BASE_URL?.replace(/\/$/, "") || "";
  const hasLogo = resolvedTheme === "dark" && settings.logoDarkUrl
    ? settings.logoDarkUrl
    : settings.logoUrl;
  const logoUrl = hasLogo
    ? `${BASE_URL}/api/settings/branding/logo?variant=${resolvedTheme === "dark" && settings.logoDarkUrl ? "header-dark" : "header"}`
    : null;
  const squareLogoUrl = settings.logoSquareUrl
    ? `${BASE_URL}/api/settings/branding/logo?variant=square`
    : logoUrl;
  const companyName = settings.companyName || "Find And Study OS";
  const publicPath = (location || window.location.pathname).split(/[?#]/)[0];
  const isPublicHome = /^\/[a-z]{2}\/?$/.test(publicPath);

  useEffect(() => {
    setHeaderLogoFailed(false);
  }, [logoUrl]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (langRef.current && !langRef.current.contains(e.target as Node)) {
        setLangOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const currentLanguage = pageLanguage ?? lang;
  const languageOptions: readonly ImportedPageLanguage[] = pageLanguages
    ? [...SUPPORTED_LANGUAGES, "az" as const].filter((code) => code === currentLanguage || pageLanguages[code])
    : SUPPORTED_LANGUAGES;

  const serviceLocale = lang === 'tr' ? 'tr' : 'en';
  const servicesLabel = translateUi(lang, "Services", "Hizmetler");
  const defaults = generalLinks.map(([path, english, key]) => ({ path, english, href: localePath(path), label: t(key), key: path }));
  const serviceLinks = STUDENT_SERVICES.map(service => ({
    path: servicePath(service.slug, "en").slice(3), english: service.en.name,
    href: servicePath(service.slug, serviceLocale), label: serviceCopy(service, serviceLocale).name, key: service.slug,
  }));
  const services = { path: "/services", english: "Services", href: servicePath("services", serviceLocale), label: servicesLabel, key: "/services" };
  const defaultByPath = new Map([...defaults, ...serviceLinks, services].map(link => [link.path, link]));
  const { data: navigation } = useQuery<HeaderNavigation>({
    queryKey: ["public-header-navigation", BASE_URL],
    queryFn: async ({ signal }) => {
      const response = await fetch(`${BASE_URL}/api/public/website/header-navigation`, { credentials: "omit", signal });
      if (!response.ok) throw new Error("Header navigation unavailable");
      return response.json();
    },
    retry: false,
  });
  function renderItem(item: HeaderItem): HeaderLink {
    const copy = item.localizations[currentLanguage];
    const builtIn = defaultByPath.get(item.href);
    return {
      key: String(item.id),
      href: copy?.url || builtIn?.href || (item.localizedPage ? localePath(item.href) : item.href),
      label: copy?.label || (builtIn?.english === item.label ? builtIn.label : item.label),
      target: item.target,
      children: item.children?.map(renderItem),
    };
  }
  const destinationGroup = navigation?.items.find(isHeaderDestinationGroup);
  const destinationGroupKey = destinationGroup && String(destinationGroup.id);
  const directoryOpen = Boolean(destinationGroupKey && (desktopSection === destinationGroupKey ||
    (mobileOpen && mobileSection === destinationGroupKey)));
  const activeCountries = useHeaderDirectory(BASE_URL, currentLanguage, directoryOpen);
  const needsEnglish = currentLanguage !== "en" && Boolean(activeCountries.data?.some(item => !item.canonicalPath));
  const englishCountries = useHeaderDirectory(BASE_URL, "en", directoryOpen && needsEnglish);
  const destinationDirectory: HeaderDirectory = {
    searchLabel: t("countries.searchCountries"),
    emptyLabel: t("countries.noDestinations"),
    status: activeCountries.isError ? t("common.error") : activeCountries.isFetching ? t("common.loading") : undefined,
  };
  const navLinks: HeaderLink[] = navigation?.configured
    ? navigation.items.map(item => {
        const link = renderItem(item);
        if (item.id === destinationGroup?.id && activeCountries.data) {
          return { ...link, children: mergeHeaderDestinations(link.children ?? [], activeCountries.data,
            currentLanguage === "en" ? [] : englishCountries.data ?? [], currentLanguage) };
        }
        return link;
      })
    : [...defaults.slice(0, -1), { ...services, children: serviceLinks }, ...defaults.slice(-1)];

  async function handleLangSwitch(newLang: ImportedPageLanguage) {
    if (newLang === currentLanguage || switchingTo) {
      setLangOpen(false);
      return;
    }
    if (pageLanguages) {
      const alternate = pageLanguages[newLang];
      if (alternate) window.location.assign(alternate);
      return;
    }
    if (newLang === "az") return;
    setSwitchingTo(newLang);
    setLangSwitchFailed(false);
    const currentPath = location || window.location.pathname;
    const stripped = currentPath.replace(/^\/[a-z]{2}(\/|$)/, "/") || "/";
    const newPath = `/${newLang}${stripped === "/" ? "" : stripped}`;
    try {
      const [dictionaryReady] = await Promise.all([
        loadCriticalPublicLanguage(newLang),
        prefetchPublicDetailForLanguage(queryClient, currentPath, newLang),
      ]);
      if (!dictionaryReady) throw new Error("language_dictionary_unavailable");
      startTransition(() => {
        void setLang(newLang);
        setLocation(newPath, { replace: true });
        setLangOpen(false);
      });
    } catch {
      // Keep the current URL, dictionary and complete page visible. A failed
      // prefetch must never turn a language change into a blank/error page.
      setLangSwitchFailed(true);
      if (!mobileOpen) setLangOpen(true);
    } finally {
      setSwitchingTo(null);
    }
  }

  const mobileMenu = (
    <Dialog.Root open={mobileOpen} onOpenChange={(open) => {
      setMobileOpen(open);
      setMobileSection(null);
      setMobileDestination(null);
      destinationTrigger.current = null;
      setLangOpen(false);
      setDesktopSection(null);
    }}>
      <Dialog.Trigger asChild>
        <Button variant="ghost" size="icon" className="h-11 w-11 xl:hidden" aria-label={translateUi(uiLanguage, "Open menu", "Menüyü aç")}>
          <Menu aria-hidden="true" />
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[120] bg-black/50" />
        <Dialog.Content
          dir={isRTL ? "rtl" : "ltr"}
          aria-describedby={undefined}
          className="fixed top-0 end-0 z-[121] flex h-screen w-full max-w-md flex-col overflow-hidden bg-background text-foreground shadow-2xl"
          style={{ height: "100dvh", paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3">
            <Dialog.Title className="px-2 font-display text-lg font-semibold">
              {translateUi(uiLanguage, "Main navigation", "Ana menü")}
            </Dialog.Title>
            <Dialog.Close asChild>
              <Button variant="secondary" size="icon" className="h-11 w-11 shrink-0 rounded-full" aria-label={t("common.close")}>
                <X aria-hidden="true" />
              </Button>
            </Dialog.Close>
          </div>
          <nav ref={mobileNav} aria-label={translateUi(uiLanguage, "Main navigation", "Ana menü")}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
            {mobileDestination ? (
              <div>
                <Button ref={destinationBack} type="button" variant="ghost" onClick={() => setMobileDestination(null)}>
                  <ArrowLeft aria-hidden="true" className="rtl:rotate-180" />
                  {translateUi(uiLanguage, "Back", "Geri")}
                </Button>
                <HeaderAnchor href={mobileDestination.href} target={mobileDestination.target}
                  onClick={closeMobileMenu} className={`${mobileLinkClass} mt-2 font-semibold`}>
                  {mobileDestination.label}
                </HeaderAnchor>
                <HeaderSubLinks links={mobileDestination.children ?? []} locale={currentLanguage} currentPath={publicPath}
                  onNavigate={closeMobileMenu} onDestination={setMobileDestination} />
              </div>
            ) : <>
            {navLinks.map((link) => (
              <div key={link.key}>
                <div className="flex items-center gap-1">
                  <HeaderAnchor href={link.href} target={link.target} onClick={closeMobileMenu} className={mobileLinkClass}
                    aria-current={publicPath === link.href ? "page" : undefined}>
                    {link.label}
                  </HeaderAnchor>
                  {!!link.children?.length && (
                    <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0"
                      aria-label={link.label}
                      aria-expanded={mobileSection === link.key} aria-controls={`mobile-nav-${link.key}`}
                      onClick={() => setMobileSection(mobileSection === link.key ? null : link.key)}>
                      <ChevronDown aria-hidden="true" className={mobileSection === link.key ? "rotate-180" : ""} />
                    </Button>
                  )}
                </div>
                {!!link.children?.length && (
                  <div id={`mobile-nav-${link.key}`} hidden={mobileSection !== link.key} className="ms-4 border-s ps-2">
                    {mobileSection === link.key && <HeaderSubLinks links={link.children} locale={currentLanguage} currentPath={publicPath}
                      directory={link.key === destinationGroupKey ? destinationDirectory : undefined}
                      onNavigate={closeMobileMenu} onDestination={destination => {
                        destinationTrigger.current = destination.label;
                        setMobileDestination(destination);
                      }} />}
                  </div>
                )}
              </div>
            ))}
            <div className="mt-2 border-t pt-2">
              <button type="button" className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-start hover:bg-secondary"
                aria-expanded={mobileSection === "languages"} aria-controls="mobile-languages"
                onClick={() => setMobileSection(mobileSection === "languages" ? null : "languages")}>
                <CountryFlag code={languageOption(currentLanguage).country} size="sm" alt="" />
                <span className="flex-1 font-medium">{t("nav.language")}</span>
                <span className="text-sm text-muted-foreground">{currentLanguage.toUpperCase()}</span>
                <ChevronDown aria-hidden="true" className={`h-4 w-4 ${mobileSection === "languages" ? "rotate-180" : ""}`} />
              </button>
              <div id="mobile-languages" hidden={mobileSection !== "languages"}>
                <div className="grid grid-cols-2 gap-1 pt-2">
                  {languageOptions.map((code) => {
                    const meta = languageOption(code);
                    return (
                      <button type="button" key={code} disabled={Boolean(switchingTo)} aria-busy={switchingTo === code}
                        aria-pressed={code === currentLanguage}
                        onClick={() => { if (code === currentLanguage) closeMobileMenu(); else void handleLangSwitch(code); }}
                        className="flex min-h-11 items-center gap-2 rounded-lg px-2 py-2 text-start text-sm hover:bg-secondary aria-pressed:bg-primary/10 aria-pressed:text-primary">
                        <CountryFlag code={meta.country} size="sm" alt="" />
                        <span className="min-w-0 break-words" lang={code}>{meta.nativeName}</span>
                      </button>
                    );
                  })}
                </div>
                {langSwitchFailed && <p role="alert" className="p-2 text-sm text-destructive">{t("common.error")}</p>}
              </div>
            </div>
            </>}
          </nav>
          <div className="shrink-0 border-t p-4">
            <Button asChild className="min-h-11 w-full rounded-full">
              <Link href={localePath("/login")} onClick={closeMobileMenu}>{t("nav.login")}</Link>
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );

  const header = (
    <>
      {switchingTo ? (
        <div className="public-language-transition" role="status" aria-live="polite" aria-label={t("common.loading")}>
          <div className="public-language-transition-pill">
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>{t("common.loading")}</span>
          </div>
        </div>
      ) : null}
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-[100] focus:rounded focus:bg-background focus:p-3 focus:text-foreground focus:ring-2">
        {t("a11y.skipToContent")}
      </a>
      {isPublicHome ? (
        <div className="public-home-utility-bar" aria-label={translateUi(uiLanguage, "Contact information")}>
          <div className="public-home-utility-inner">
            <div className="public-home-utility-links">
              <Link href={localePath("/contact")}><Mail aria-hidden="true" />{t("nav.contact")}</Link>
              {settings.companyPhone ? <a href={`tel:${settings.companyPhone.replace(/\s/g, "")}`}><Phone aria-hidden="true" />{settings.companyPhone}</a> : null}
              {settings.companyEmail ? <a href={`mailto:${settings.companyEmail}`}><Mail aria-hidden="true" />{settings.companyEmail}</a> : null}
              {settings.workingHours ? <span><Clock3 aria-hidden="true" />{settings.workingHours}</span> : null}
              {settings.companyCity ? <span><MapPin aria-hidden="true" />{[settings.companyCity, settings.companyCountry].filter(Boolean).join(", ")}</span> : null}
            </div>
            <span className="public-home-utility-note">{t("seo.homeDesc")}</span>
          </div>
        </div>
      ) : null}
      <header className={`sticky top-0 z-[100] w-full glass border-b public-site-header${isPublicHome ? " public-site-header--home" : ""}`}>
        <div className="public-site-toolbar max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-20 flex items-center justify-between">
          <Link href={localePath("/")} className="group relative flex h-12 w-11 min-w-0 items-center gap-2 sm:w-[220px]">
            <div className={`flex min-w-0 items-center gap-2 ${logoUrl && !headerLogoFailed ? "invisible" : ""}`} aria-hidden={Boolean(logoUrl && !headerLogoFailed)}>
              <div className="w-10 h-10 shrink-0 rounded-xl bg-gradient-to-br from-primary to-accent flex items-center justify-center text-white shadow-lg group-hover:scale-105 transition-transform duration-300">
                <GraduationCap className="w-6 h-6" />
              </div>
              <span className="font-display font-bold text-xl tracking-tight text-foreground truncate">
                {companyName}
              </span>
            </div>
            {logoUrl && !headerLogoFailed ? (
              <picture className="absolute inset-0 flex h-12 w-full items-center">
                {squareLogoUrl ? <source media="(max-width: 639px)" srcSet={squareLogoUrl} /> : null}
                <img
                  src={logoUrl}
                  alt={companyName}
                  decoding="async"
                  fetchPriority="high"
                  className="h-12 w-full object-contain object-left transition-transform duration-300 group-hover:scale-[1.02] rtl:object-right"
                  onError={() => setHeaderLogoFailed(true)}
                />
              </picture>
            ) : null}
          </Link>

          <nav aria-label={translateUi(uiLanguage, "Main navigation")} className="hidden xl:flex items-center gap-6 font-medium text-sm text-muted-foreground">
            {navLinks.map((link) => link.children?.length ? (
              <div key={link.key} className="relative py-3" onMouseEnter={() => setDesktopSection(link.key)} onMouseLeave={() => setDesktopSection(null)} onKeyDown={event => { if (event.key === "Escape") setDesktopSection(null); }}>
                <div className="flex items-center gap-1">
                  <HeaderAnchor href={link.href} target={link.target} onClick={() => setDesktopSection(null)} className="hover:text-primary transition-colors">{link.label}</HeaderAnchor>
                  <button type="button" aria-label={link.label} aria-expanded={desktopSection === link.key} aria-controls={`desktop-nav-${link.key}`}
                    onClick={() => setDesktopSection(open => open === link.key ? null : link.key)}><ChevronDown className="h-3.5 w-3.5" /></button>
                </div>
                {desktopSection === link.key && (
                  <div id={`desktop-nav-${link.key}`} className="absolute start-0 top-full z-[110] w-72 rounded-2xl border border-border bg-card shadow-xl">
                    <HeaderSubLinks links={link.children} locale={currentLanguage} currentPath={publicPath}
                      directory={link.key === destinationGroupKey ? destinationDirectory : undefined}
                      onNavigate={() => setDesktopSection(null)} />
                  </div>
                )}
              </div>
            ) : (
              <HeaderAnchor key={link.key} href={link.href} target={link.target} className="hover:text-primary transition-colors">
                {link.label}
              </HeaderAnchor>
            ))}
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            <div className="relative" ref={langRef}>
              <button
                onClick={() => setLangOpen(!langOpen)}
                className="hidden sm:flex items-center gap-1.5 px-3 py-2 rounded-lg hover:bg-secondary/80 transition-colors text-sm font-medium"
                aria-label={translateUi(uiLanguage, "Select language")}
              >
                <CountryFlag code={currentLanguage === "az" ? "AZ" : LANGUAGE_COUNTRY_CODES[lang]} size="sm" alt="" />
                <span className="text-foreground">{currentLanguage.toUpperCase()}</span>
                {switchingTo ? <LoaderCircle className="h-3.5 w-3.5 animate-spin text-primary" /> : <ChevronDown className={`w-3.5 h-3.5 text-muted-foreground transition-transform ${langOpen ? "rotate-180" : ""}`} />}
              </button>
              {langOpen && (
                <div className={`absolute top-full mt-2 ${isRTL ? "left-0" : "right-0"} bg-card border border-border rounded-xl shadow-xl py-2 min-w-[200px] z-[110] max-h-[400px] overflow-y-auto`}>
                  {languageOptions.map((code) => {
                    const meta = languageOption(code);
                    return (
                      <button
                        key={code}
                        onClick={() => handleLangSwitch(code)}
                        disabled={Boolean(switchingTo)}
                        aria-busy={switchingTo === code}
                        className={`w-full flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-secondary/80 transition-colors ${
                          code === currentLanguage ? "bg-primary/10 text-primary font-semibold" : "text-foreground"
                        }`}
                      >
                        <CountryFlag code={meta.country} size="md" alt="" />
                        <span>{meta.nativeName}</span>
                        <span className="text-muted-foreground text-xs ms-auto">{code.toUpperCase()}</span>
                      </button>
                    );
                  })}
                  {langSwitchFailed ? <p role="alert" className="px-4 py-2 text-xs text-destructive">{t("common.error")}</p> : null}
                </div>
              )}
            </div>

            <Button asChild className="rounded-full px-6 shadow-md shadow-primary/20 hover:shadow-lg hover:shadow-primary/30 transition-all duration-300 hover:-translate-y-0.5">
              <Link href={localePath("/login")}>{t("nav.login")}</Link>
            </Button>

            {mobileMenu}
          </div>
        </div>
      </header>
    </>
  );
  const footer = (
    <>
      <footer className="bg-foreground text-white/70 py-16">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-12">
            <div className="col-span-1 md:col-span-2">
              <div className="flex items-center gap-2 mb-6">
                {logoUrl ? (
                  <img src={logoUrl} alt={companyName} className="h-8 max-w-[160px] object-contain brightness-0 invert" loading="lazy" />
                ) : (
                  <>
                    <GraduationCap className="w-8 h-8 text-primary" />
                    <span className="font-display font-bold text-2xl text-white">
                      {settings.publicBrandName || companyName}
                    </span>
                  </>
                )}
              </div>
              <p className="max-w-md">
                {settings.footerDescription || t("footer.description")}
              </p>
              {(settings.socialInstagram || settings.socialFacebook || settings.socialLinkedin || settings.socialTwitter || settings.socialYoutube || settings.socialTiktok) && (
                <div className="flex items-center gap-3 mt-6 flex-wrap">
                  {settings.socialInstagram && (
                    <a href={settings.socialInstagram} target="_blank" rel="noopener noreferrer"
                      aria-label={translateUi(uiLanguage, "Instagram")}
                      className="w-9 h-9 rounded-full bg-white/10 hover:bg-primary/80 flex items-center justify-center transition-colors">
                      <svg className="w-4 h-4 fill-current text-white" viewBox="0 0 24 24"><path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zm0-2.163c-3.259 0-3.667.014-4.947.072-4.358.2-6.78 2.618-6.98 6.98-.059 1.281-.073 1.689-.073 4.948 0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98-1.281-.059-1.69-.073-4.949-.073zm0 5.838c-3.403 0-6.162 2.759-6.162 6.162s2.759 6.163 6.162 6.163 6.162-2.759 6.162-6.163c0-3.403-2.759-6.162-6.162-6.162zm0 10.162c-2.209 0-4-1.79-4-4 0-2.209 1.791-4 4-4s4 1.791 4 4c0 2.21-1.791 4-4 4zm6.406-11.845c-.796 0-1.441.645-1.441 1.44s.645 1.44 1.441 1.44c.795 0 1.439-.645 1.439-1.44s-.644-1.44-1.439-1.44z"/></svg>
                    </a>
                  )}
                  {settings.socialFacebook && (
                    <a href={settings.socialFacebook} target="_blank" rel="noopener noreferrer"
                      aria-label={translateUi(uiLanguage, "Facebook")}
                      className="w-9 h-9 rounded-full bg-white/10 hover:bg-primary/80 flex items-center justify-center transition-colors">
                      <svg className="w-4 h-4 fill-current text-white" viewBox="0 0 24 24"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>
                    </a>
                  )}
                  {settings.socialLinkedin && (
                    <a href={settings.socialLinkedin} target="_blank" rel="noopener noreferrer"
                      aria-label={translateUi(uiLanguage, "LinkedIn")}
                      className="w-9 h-9 rounded-full bg-white/10 hover:bg-primary/80 flex items-center justify-center transition-colors">
                      <svg className="w-4 h-4 fill-current text-white" viewBox="0 0 24 24"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>
                    </a>
                  )}
                  {settings.socialTwitter && (
                    <a href={settings.socialTwitter} target="_blank" rel="noopener noreferrer"
                      aria-label={translateUi(uiLanguage, "X / Twitter")}
                      className="w-9 h-9 rounded-full bg-white/10 hover:bg-primary/80 flex items-center justify-center transition-colors">
                      <svg className="w-4 h-4 fill-current text-white" viewBox="0 0 24 24"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>
                    </a>
                  )}
                  {settings.socialYoutube && (
                    <a href={settings.socialYoutube} target="_blank" rel="noopener noreferrer"
                      aria-label={translateUi(uiLanguage, "YouTube")}
                      className="w-9 h-9 rounded-full bg-white/10 hover:bg-primary/80 flex items-center justify-center transition-colors">
                      <svg className="w-4 h-4 fill-current text-white" viewBox="0 0 24 24"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>
                    </a>
                  )}
                  {settings.socialTiktok && (
                    <a href={settings.socialTiktok} target="_blank" rel="noopener noreferrer"
                      aria-label={translateUi(uiLanguage, "TikTok")}
                      className="w-9 h-9 rounded-full bg-white/10 hover:bg-primary/80 flex items-center justify-center transition-colors">
                      <svg className="w-4 h-4 fill-current text-white" viewBox="0 0 24 24"><path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z"/></svg>
                    </a>
                  )}
                </div>
              )}
            </div>
            <div>
              <h2 className="text-white font-bold mb-6 font-display">{t("footer.quickLinks")}</h2>
              <ul className="space-y-3">
                <li><Link href={localePath("/programs")} className="hover:text-primary transition-colors">{t("footer.findPrograms")}</Link></li>
                <li><Link href={localePath("/countries")} className="hover:text-primary transition-colors">{t("footer.studyDestinations")}</Link></li>
                <li><Link href={servicePath("services",serviceLocale)} className="hover:text-primary transition-colors">{t("footer.ourServices")}</Link></li>
                <li><Link href={localePath("/blog")} className="hover:text-primary transition-colors">{t("footer.studentBlog")}</Link></li>
                <li><Link href={localePath("/agency/apply")} className="hover:text-primary transition-colors">{t("footer.becomePartner")}</Link></li>
              </ul>
            </div>
            <div>
              <h2 className="text-white font-bold mb-6 font-display">{t("footer.contactTitle")}</h2>
              <ul className="space-y-3">
                {settings.companyEmail && (
                  <li className="flex items-start gap-2">
                    <Mail className="w-4 h-4 mt-0.5 shrink-0 text-primary" />
                    <a href={`mailto:${settings.companyEmail}`} className="hover:text-primary transition-colors break-all">
                      {settings.companyEmail}
                    </a>
                  </li>
                )}
                {settings.companyPhone && (
                  <li className="flex items-start gap-2">
                    <Phone className="w-4 h-4 mt-0.5 shrink-0 text-primary" />
                    <a href={`tel:${settings.companyPhone.replace(/\s/g, "")}`} className="hover:text-primary transition-colors">
                      {settings.companyPhone}
                    </a>
                  </li>
                )}
                {(settings.companyAddress || settings.companyCity) && (
                  <li className="flex items-start gap-2">
                    <MapPin className="w-4 h-4 mt-0.5 shrink-0 text-primary" />
                    <span>
                      {[settings.companyAddress, settings.companyCity, settings.companyCountry]
                        .filter(Boolean).join(", ")}
                    </span>
                  </li>
                )}
                {settings.workingHours && (
                  <li className="text-sm text-white/60">{settings.workingHours}</li>
                )}
              </ul>
            </div>
          </div>
          <div className="border-t border-white/10 mt-12 pt-6 text-center text-sm text-white/60">
            {settings.footerCopyright || translateUi(uiLanguage, "© {value0} {value1}. All rights reserved.", undefined, { value0: String(new Date().getFullYear()), value1: String(settings.publicBrandName || companyName) })}
          </div>
        </div>
      </footer>
      <CookieBanner />
    </>
  );

  if (slots) return <>{createPortal(header, slots.header)}{children}{createPortal(footer, slots.footer)}</>;

  return (
    <div className="min-h-screen flex flex-col font-sans" dir={isRTL ? "rtl" : "ltr"}>
      {header}
      <main id="main-content" className="flex-1">
        {children}
      </main>
      {footer}
    </div>
  );
}
