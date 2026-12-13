import { useEffect, useRef, useState, type PointerEvent, type ReactNode, type WheelEvent } from "react";
import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

export type InboxSwipeSide = "start" | "end";

type SwipeAction = {
  icon: LucideIcon;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
};

type SwipeGesture = {
  pointerId: number;
  startX: number;
  startY: number;
  width: number;
  initialSide: InboxSwipeSide | null;
  dragging: boolean;
};

const INTENT_DISTANCE = 10;
const REVEAL_DISTANCE = 44;
const HORIZONTAL_INTENT_RATIO = 1.25;
const WHEEL_GESTURE_GAP_MS = 160;

export function InboxSwipeRow({
  children,
  startActions,
  endActions,
  openSide,
  onOpenChange,
  disabled,
  isRTL,
}: {
  children: ReactNode;
  startActions: SwipeAction[];
  endActions: SwipeAction[];
  openSide: InboxSwipeSide | null;
  onOpenChange: (side: InboxSwipeSide | null) => void;
  disabled: boolean;
  isRTL: boolean;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const startRailRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<SwipeGesture | null>(null);
  const wheelRef = useRef<{ lastAt: number; distance: number; handled: boolean } | null>(null);
  const consumeClick = useRef(false);
  const [dragOffset, setDragOffset] = useState<number | null>(null);
  const side = disabled ? null : openSide;
  const direction = isRTL ? -1 : 1;
  const revealedSide = dragOffset === null ? side : dragOffset > 0 ? "start" : dragOffset < 0 ? "end" : null;

  useEffect(() => {
    if (!side) return;
    const outside = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !rowRef.current?.contains(event.target)) onOpenChange(null);
    };
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") onOpenChange(null);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", dismiss);
    };
  }, [side, onOpenChange]);

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary) return;
    consumeClick.current = false;
    wheelRef.current = null;
    if (disabled || event.button !== 0) return;
    if (!(event.target instanceof Element) || event.target.closest("button, input, a")) return;
    const width = startRailRef.current?.offsetWidth ?? 0;
    if (!width) return;
    if (event.pointerType === "mouse") event.preventDefault();
    gestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      width,
      initialSide: side,
      dragging: false,
    };
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const horizontal = event.clientX - gesture.startX;
    const vertical = event.clientY - gesture.startY;
    if (!gesture.dragging) {
      if (Math.abs(vertical) >= INTENT_DISTANCE && Math.abs(vertical) >= Math.abs(horizontal)) {
        gestureRef.current = null;
        consumeClick.current = true;
        if (side) onOpenChange(null);
        return;
      }
      if (Math.abs(horizontal) < INTENT_DISTANCE || Math.abs(horizontal) < Math.abs(vertical) * HORIZONTAL_INTENT_RATIO) return;
      gesture.dragging = true;
      consumeClick.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const { width, initialSide } = gesture;
    const anchor = initialSide === "start" ? width : initialSide === "end" ? -width : 0;
    const min = initialSide === "start" ? 0 : -width;
    const max = initialSide === "end" ? 0 : width;
    setDragOffset(Math.min(max, Math.max(min, anchor + horizontal * direction)));
  }

  function finish(event: PointerEvent<HTMLDivElement>, cancelled: boolean) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    if (!gesture.dragging) {
      if (cancelled && side) onOpenChange(null);
      return;
    }
    setDragOffset(null);
    if (cancelled) return;
    reveal(gesture.initialSide, (event.clientX - gesture.startX) * direction);
  }

  function reveal(initialSide: InboxSwipeSide | null, distance: number) {
    if (Math.abs(distance) < REVEAL_DISTANCE) return;
    const swipedSide = distance > 0 ? "start" : "end";
    if (!initialSide) onOpenChange(swipedSide);
    else if (initialSide !== swipedSide) onOpenChange(null);
  }

  function scrollHorizontally(event: WheelEvent<HTMLDivElement>) {
    if (disabled || gestureRef.current || event.ctrlKey) return;
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY) * HORIZONTAL_INTENT_RATIO) {
      wheelRef.current = null;
      return;
    }
    const previous = wheelRef.current;
    const continuing = previous && event.timeStamp - previous.lastAt < WHEEL_GESTURE_GAP_MS ? previous : null;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? event.currentTarget.clientWidth : 1;
    const distance = (continuing?.distance ?? 0) - event.deltaX * unit * direction;
    const handled = Boolean(continuing?.handled);
    wheelRef.current = { lastAt: event.timeStamp, distance, handled: handled || Math.abs(distance) >= REVEAL_DISTANCE };
    // Momentum generated after a trackpad gesture must not open or close the row again.
    if (!handled) reveal(side, distance);
  }

  function renderActions(actions: SwipeAction[]) {
    return actions.map(({ icon: Icon, label, onSelect, disabled: actionDisabled }, index) => (
      <Button
        key={label}
        type="button"
        size="sm"
        variant={index === 0 ? "default" : "secondary"}
        disabled={actionDisabled}
        className="h-full min-w-0 flex-col gap-1 rounded-none px-1.5 text-center text-[11px] leading-tight whitespace-normal [overflow-wrap:anywhere] focus-visible:ring-inset"
        onClick={() => {
          onOpenChange(null);
          onSelect();
        }}
      >
        <Icon aria-hidden="true" />
        {label}
      </Button>
    ));
  }

  return (
    <div
      ref={rowRef}
      className="inbox-swipe-row"
      data-swipe-enabled={!disabled}
      data-swipe-side={side ?? undefined}
      data-swipe-dragging={dragOffset !== null}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={event => finish(event, false)}
      onPointerCancel={event => finish(event, true)}
      onPointerLeave={event => {
        if (!gestureRef.current?.dragging) finish(event, true);
      }}
      onLostPointerCapture={event => {
        if (event.target === event.currentTarget) finish(event, true);
      }}
      onWheel={scrollHorizontally}
      onClickCapture={event => {
        if (!consumeClick.current || event.detail === 0) return;
        consumeClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div ref={startRailRef} className="inbox-swipe-actions" data-side="start" inert={side !== "start" || dragOffset !== null}>
        {revealedSide === "start" && renderActions(startActions)}
      </div>
      <div className="inbox-swipe-actions" data-side="end" inert={side !== "end" || dragOffset !== null}>
        {revealedSide === "end" && renderActions(endActions)}
      </div>
      <div
        className="inbox-swipe-content"
        style={dragOffset === null ? undefined : { transform: `translateX(${dragOffset * direction}px)` }}
        onClickCapture={event => {
          if (!side) return;
          event.stopPropagation();
          onOpenChange(null);
        }}
      >
        {children}
      </div>
    </div>
  );
}
