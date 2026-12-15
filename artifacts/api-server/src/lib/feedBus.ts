import { EventEmitter } from "events";
import { pool } from "@workspace/db";

export interface FeedBusEvent {
  personKeys: string[];
  action: "note_added" | "note_deleted" | "followup_added" | "followup_updated";
  itemId: number;
}

export function isFeedEvent(value: unknown): value is FeedBusEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { personKeys: keys, itemId, action } = value as Partial<FeedBusEvent>;
  return Object.keys(value).length === 3 && Number.isSafeInteger(itemId) && itemId! > 0 && itemId! <= 2147483647 &&
    typeof action === "string" && ["note_added", "note_deleted", "followup_added", "followup_updated"].includes(action) &&
    Array.isArray(keys) && keys.length > 0 && keys.length <= 2 &&
    new Set(keys.map(k => typeof k === "string" ? k.split("_")[0] : "")).size === keys.length &&
    keys.every(k => typeof k === "string" && /^(student|lead)_[1-9]\d{0,9}$/.test(k) && Number(k.split("_")[1]) <= 2147483647);
}

const CHANNEL = "feed_events";
const RECONNECT_DELAY_MS = 1_000;

const localEmitter = new EventEmitter();
localEmitter.setMaxListeners(0);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let listenClient: any = null;
let connecting: Promise<void> | null = null;
let isShuttingDown = false;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleReconnect(): void {
  if (isShuttingDown || reconnectTimer || localEmitter.listenerCount("feed") === 0) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectListenClient().catch((err) => {
      console.error("[feedBus] reconnect failed, will retry", err);
      scheduleReconnect();
    });
  }, RECONNECT_DELAY_MS);
}

async function connectListenClient(): Promise<void> {
  if (listenClient) return;
  if (connecting) return connecting;
  connecting = (async (): Promise<void> => {
    try {
      const client = await pool.connect();

      const handleNotification = (msg: { channel: string; payload?: string }) => {
        if (msg.channel !== CHANNEL || !msg.payload) return;
        try {
          const event = JSON.parse(msg.payload) as FeedBusEvent;
          if (isFeedEvent(event)) localEmitter.emit("feed", event);
        } catch (err) {
          console.error("[feedBus] invalid payload");
        }
      };

      let failed = false;
      const handleError = (err: Error) => {
        if (failed) return;
        failed = true;
        console.error("[feedBus] LISTEN client error, reconnecting", err);
        try {
          client.removeListener("notification", handleNotification);
          client.removeListener("error", handleError);
          client.release(true);
        } catch {
          // ignore release errors
        }
        if (listenClient === client) listenClient = null;
        scheduleReconnect();
      };

      client.on("notification", handleNotification);
      client.on("error", handleError);
      try { await client.query(`LISTEN ${CHANNEL}`); }
      catch (error) { handleError(error as Error); return; }
      if (failed) return;
      listenClient = client;
      console.log("[feedBus] LISTEN connection established");
    } finally {
      connecting = null;
    }
  })();
  return connecting;
}

export const feedBus = {
  /**
   * Publish an event via pg_notify. The payload must fit within Postgres'
   * NOTIFY limit (~8 KB). Our payload is at most a handful of bytes:
   *   {"personKeys":["lead_12345","student_67890"],"action":"note_added","itemId":999}
   */
  publish(event: FeedBusEvent): void {
    if (!isFeedEvent(event)) return;
    const payload = JSON.stringify(event);
    pool
      .query("SELECT pg_notify($1, $2)", [CHANNEL, payload])
      .catch((err: unknown) => {
        console.error("[feedBus] publish failed", err);
      });
  },

  /**
   * Subscribe to feed events. Returns an unsubscribe function.
   * The LISTEN client is started lazily on first subscribe. Importing this
   * module never opens a database connection.
   */
  subscribe(handler: (event: FeedBusEvent) => void): () => void {
    isShuttingDown = false;
    localEmitter.on("feed", handler);
    void connectListenClient().catch((err) => {
      console.error("[feedBus] initial LISTEN failed, will retry", err);
      scheduleReconnect();
    });
    return () => {
      localEmitter.off("feed", handler);
    };
  },

  /**
   * Gracefully release the LISTEN connection. Call on SIGTERM / SIGINT.
   */
  async shutdown(): Promise<void> {
    isShuttingDown = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    await connecting?.catch(() => undefined);
    const client = listenClient;
    listenClient = null;
    if (!client) return;
    try {
      await client.query(`UNLISTEN ${CHANNEL}`);
      client.release(true);
      console.log("[feedBus] LISTEN connection released");
    } catch {
      try { client.release(true); } catch { /* ignore */ }
    }
  },
};

export function personKeys(leadId: number | null, studentId: number | null): string[] {
  const keys: string[] = [];
  if (leadId) keys.push(`lead_${leadId}`);
  if (studentId) keys.push(`student_${studentId}`);
  return keys;
}
