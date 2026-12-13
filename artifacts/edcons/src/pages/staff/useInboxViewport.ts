import { useLayoutEffect, useRef, useState } from "react";

const DESKTOP_INBOX = "(min-width: 1024px) and (hover: hover) and (pointer: fine)";
const TABLET_SPLIT_MIN_WIDTH = 700;

type InboxLayout = "desktop" | "split" | "single";

export function useInboxViewport() {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<InboxLayout>(
    () => window.matchMedia(DESKTOP_INBOX).matches ? "desktop" : "single",
  );

  useLayoutEffect(() => {
    const panel = viewportRef.current;
    if (!panel) return;

    const desktop = window.matchMedia(DESKTOP_INBOX);
    const landscape = window.matchMedia("(orientation: landscape)");
    const visualViewport = window.visualViewport;
    let frame = 0;

    const measure = () => {
      const container = panel.parentElement ?? panel;
      const nextLayout = desktop.matches ? "desktop"
        : landscape.matches && container.clientWidth >= TABLET_SPLIT_MIN_WIDTH ? "split" : "single";
      setLayout(nextLayout);

      if (nextLayout === "desktop") {
        panel.removeAttribute("data-keyboard-open");
        panel.removeAttribute("data-focus-viewport");
        return;
      }

      // A soft keyboard can resize just the visual viewport on iOS and Android.
      // Use the layout viewport while pinch zoomed so zoom doesn't reflow the inbox.
      const visible = visualViewport?.scale === 1 ? visualViewport : null;
      const visibleTop = visible?.offsetTop ?? 0;
      const visibleHeight = visible?.height ?? window.innerHeight;
      const keyboardOpen = window.innerHeight - visibleHeight > 100;
      const activeInput = document.activeElement;
      const typingInComposer = panel.contains(activeInput)
        && Boolean(activeInput?.matches("input, textarea") && activeInput.closest("[data-inbox-composer]"));
      // Keep the focused layout in place through a tap on Send while the keyboard closes.
      const focusViewport = keyboardOpen && nextLayout === "single" && visibleHeight < 400
        && (typingInComposer || panel.hasAttribute("data-focus-viewport"));

      panel.toggleAttribute("data-keyboard-open", keyboardOpen);
      panel.toggleAttribute("data-focus-viewport", focusViewport);
      panel.style.setProperty("--inbox-visible-top", `${visibleTop}px`);
      const availableHeight = focusViewport
        ? visibleHeight
        : visibleTop + visibleHeight - panel.getBoundingClientRect().top - 12;
      panel.style.setProperty("--inbox-visible-height", `${Math.max(0, Math.floor(availableHeight))}px`);
    };

    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const onScroll = (event: Event) => {
      if (event.target === document || (event.target instanceof Element && event.target.contains(panel))) schedule();
    };
    measure();
    const observer = new ResizeObserver(schedule);
    observer.observe(panel.parentElement ?? panel);
    desktop.addEventListener("change", schedule);
    landscape.addEventListener("change", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", onScroll, true);
    visualViewport?.addEventListener("resize", schedule);
    visualViewport?.addEventListener("scroll", schedule);
    panel.addEventListener("focusin", schedule);
    panel.addEventListener("focusout", schedule);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      desktop.removeEventListener("change", schedule);
      landscape.removeEventListener("change", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", onScroll, true);
      visualViewport?.removeEventListener("resize", schedule);
      visualViewport?.removeEventListener("scroll", schedule);
      panel.removeEventListener("focusin", schedule);
      panel.removeEventListener("focusout", schedule);
    };
  }, []);

  return { viewportRef, layout };
}
