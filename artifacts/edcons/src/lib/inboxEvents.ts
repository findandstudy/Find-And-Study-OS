const names = ["inbox_message", "inbox_assigned", "inbox_read_state", "inbox_pipeline", "heartbeat"] as const;
type InboxListener = Partial<Record<typeof names[number], (event: MessageEvent) => void>> & {
  open?: () => void;
  error?: (offline: boolean) => void;
};
type Stream = { source?: EventSource; listeners: Set<InboxListener> };
const streams = new Map<number, Stream>();

/** The sidebar and the inbox share a live connection, never event history. */
export function subscribeInboxEvents(actorId: number, listener: InboxListener) {
  const stream: Stream = streams.get(actorId) ?? { listeners: new Set() };
  stream.listeners.add(listener);
  streams.set(actorId, stream);
  if (!stream.source || stream.source.readyState === EventSource.CLOSED) {
    const source = new EventSource("/api/inbox/events", { withCredentials: true });
    stream.source = source;
    let failures = 0;
    source.onopen = () => {
      if (stream.source !== source) return;
      failures = 0;
      stream.listeners.forEach(item => item.open?.());
    };
    source.onerror = () => {
      if (stream.source !== source) return;
      const offline = source.readyState === EventSource.CLOSED || ++failures >= 4;
      if (offline) {
        stream.source = undefined;
        source.close();
      }
      stream.listeners.forEach(item => item.error?.(offline));
    };
    for (const name of names) {
      source.addEventListener(name, event => {
        if (stream.source !== source) return;
        stream.listeners.forEach(item => item[name]?.(event as MessageEvent));
      });
    }
  } else if (stream.source.readyState === EventSource.OPEN) {
    listener.open?.();
  }
  return () => {
    if (!stream.listeners.delete(listener) || stream.listeners.size) return;
    streams.delete(actorId);
    const source = stream.source;
    stream.source = undefined;
    source?.close();
  };
}
