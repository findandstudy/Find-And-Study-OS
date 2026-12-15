const BACKGROUND_JOBS_LOCK_ID = 1_579_243_811;
const WEATHER_JOBS_LOCK_ID = 1_579_243_812;

type AdvisoryClient = {
  query<T = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
  release(destroy?: boolean): void;
  once?(event: "error" | "end", handler: () => void): unknown;
  removeListener?(event: "error" | "end", handler: () => void): unknown;
};

type AdvisoryPool = { connect(): Promise<AdvisoryClient> };

export type BackgroundJobStop = () => void | Promise<void>;

export type BackgroundJobDefinition = {
  name: string;
  offsetMs: number;
  start: () => void | BackgroundJobStop | Promise<void | BackgroundJobStop>;
};

export function backgroundJobsEnabled(
  raw = process.env.BACKGROUND_JOBS_ENABLED,
  nodeEnv = process.env.NODE_ENV,
): boolean {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw !== undefined) {
    console.warn(`[background-jobs] Invalid BACKGROUND_JOBS_ENABLED=${JSON.stringify(raw)}; disabled`);
    return false;
  }
  return nodeEnv === "development" || nodeEnv === "test";
}

export function cityWeatherWorkerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.CITY_WEATHER_WORKER_ENABLED !== undefined) return env.CITY_WEATHER_WORKER_ENABLED === "true";
  return backgroundJobsEnabled(env.BACKGROUND_JOBS_ENABLED, env.NODE_ENV);
}

export class BackgroundJobCoordinator {
  private client: AdvisoryClient | null = null;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private stops: BackgroundJobStop[] = [];
  private stopping = false;
  private acquiring = false;
  private lost = false;
  private closing?: Promise<void>;
  private pending = new Set<Promise<void>>();
  private readonly lostConnection = () => {
    this.lost = true;
    console.error("[background-jobs] Lock connection lost, stopping schedulers");
    void this.shutdown().catch(() => console.error("[background-jobs] Shutdown failed"));
  };

  constructor(
    private readonly pool: AdvisoryPool,
    private readonly jobs: BackgroundJobDefinition[],
    private readonly schedule: typeof setTimeout = setTimeout,
    private readonly cancel: typeof clearTimeout = clearTimeout,
    private readonly namespace: "general" | "weather" = "general",
  ) {}

  async start(enabled = backgroundJobsEnabled()): Promise<boolean> {
    if (!enabled) {
      console.log("[background-jobs] Disabled; HTTP API will run without schedulers");
      return false;
    }
    if (this.stopping || this.client || this.acquiring) return false;
    this.acquiring = true;
    let client: AdvisoryClient | undefined;
    try {
      client = await this.pool.connect();
      if (this.stopping) { client.release(); return false; }
      client.once?.("error", this.lostConnection);
      client.once?.("end", this.lostConnection);
      const result = await client.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_lock($1) AS locked", [this.lockId],
      );
      if (result.rows[0]?.locked !== true || this.stopping) {
        this.release(client, this.stopping);
        return false;
      }
      this.client = client;
      for (const job of this.jobs) {
        const timer = this.schedule(() => {
          this.timers.delete(timer);
          if (this.stopping) return;
          const startup = Promise.resolve().then(() => {
            if (!this.stopping) return job.start();
          }).then(stop => {
            if (typeof stop === "function") this.stops.push(stop);
          }).catch(() => { console.error(`[background-jobs] ${job.name} start failed`); });
          this.pending.add(startup);
          void startup.then(() => this.pending.delete(startup));
        }, job.offsetMs);
        timer.unref?.();
        this.timers.add(timer);
      }
      return true;
    } catch (error) {
      if (this.client) await this.shutdown();
      else if (client) this.release(client, true);
      throw error;
    } finally {
      this.acquiring = false;
    }
  }

  private get lockId() {
    return this.namespace === "weather" ? WEATHER_JOBS_LOCK_ID : BACKGROUND_JOBS_LOCK_ID;
  }

  private release(client: AdvisoryClient, destroy: boolean) {
    client.removeListener?.("error", this.lostConnection);
    client.removeListener?.("end", this.lostConnection);
    client.release(destroy);
  }

  shutdown(): Promise<void> {
    this.stopping = true;
    return this.closing ??= this.drain();
  }

  private async drain() {
    for (const timer of this.timers) this.cancel(timer);
    this.timers.clear();
    // A late start may still return a stop callback. Keep the healthy lock
    // until those callbacks have completed before another process takes over.
    await Promise.allSettled(this.pending);
    const stops = this.stops.splice(0).reverse();
    await Promise.allSettled(stops.map(stop => Promise.resolve().then(stop)));
    const client = this.client;
    this.client = null;
    if (!client) return;
    let unlocked = false;
    try {
      if (!this.lost) {
        const result = await client.query<{ unlocked: boolean }>(
          "SELECT pg_advisory_unlock($1) AS unlocked", [this.lockId],
        );
        unlocked = result.rows[0]?.unlocked === true;
      }
    } finally {
      this.release(client, !unlocked || this.lost);
    }
  }
}
