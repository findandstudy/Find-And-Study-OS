import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  BackgroundJobCoordinator,
  backgroundJobsEnabled,
  cityWeatherWorkerEnabled,
  type BackgroundJobDefinition,
} from "../src/lib/backgroundJobs.js";

class FakeAdvisoryDatabase {
  owners = new Map<unknown, symbol>();
  pool() {
    const id = Symbol("client");
    const thisDb = this;
    return {
      async connect() {
        return {
          async query<T>(sql: string, values: unknown[] = []) {
            const key = values[0];
            if (sql.includes("pg_try_advisory_lock")) {
              const locked = !thisDb.owners.has(key);
              if (locked) thisDb.owners.set(key, id);
              return { rows: [{ locked }] as T[] };
            }
            if (sql.includes("pg_advisory_unlock") && thisDb.owners.get(key) === id)
              thisDb.owners.delete(key);
            return { rows: [] as T[] };
          },
          release() {},
        };
      },
    };
  }
}

function fakeTimers() {
  const pending = new Set<{
    callback: () => void;
    cleared: boolean;
    unref(): void;
  }>();
  const schedule = ((callback: () => void) => {
    const timer = { callback, cleared: false, unref() {} };
    pending.add(timer);
    return timer;
  }) as unknown as typeof setTimeout;
  const cancel = ((timer: { cleared: boolean }) => {
    timer.cleared = true;
  }) as unknown as typeof clearTimeout;
  return { pending, schedule, cancel };
}

test("missing or invalid production config is disabled; development remains compatible", () => {
  const previous = process.env.BACKGROUND_JOBS_ENABLED;
  try {
    delete process.env.BACKGROUND_JOBS_ENABLED;
    assert.equal(backgroundJobsEnabled(undefined, "production"), false);
    assert.equal(backgroundJobsEnabled(undefined, "staging"), false);
    assert.equal(backgroundJobsEnabled("invalid", "production"), false);
    assert.equal(backgroundJobsEnabled("false", "development"), false);
    assert.equal(backgroundJobsEnabled("true", "production"), true);
    assert.equal(backgroundJobsEnabled(undefined, "development"), true);
  } finally {
    if (previous !== undefined) process.env.BACKGROUND_JOBS_ENABLED = previous;
  }
});

test("disabled coordinator does not connect and HTTP boot may continue", async () => {
  let connects = 0;
  const coordinator = new BackgroundJobCoordinator(
    {
      async connect() {
        connects += 1;
        throw new Error("must not connect");
      },
    },
    [],
  );
  assert.equal(await coordinator.start(false), false);
  assert.equal(connects, 0);
});

test("only one scheduler set owns the advisory lock and ownership transfers after shutdown", async () => {
  const database = new FakeAdvisoryDatabase();
  let starts = 0;
  let stops = 0;
  const jobs: BackgroundJobDefinition[] = [
    {
      name: "fixture",
      offsetMs: 1,
      start: () => {
        starts += 1;
        return () => {
          stops += 1;
        };
      },
    },
  ];
  const timersA = fakeTimers();
  const timersB = fakeTimers();
  const first = new BackgroundJobCoordinator(
    database.pool(),
    jobs,
    timersA.schedule,
    timersA.cancel,
  );
  const second = new BackgroundJobCoordinator(
    database.pool(),
    jobs,
    timersB.schedule,
    timersB.cancel,
  );

  assert.equal(await first.start(true), true);
  assert.equal(await second.start(true), false);
  assert.equal(timersA.pending.size, 1);
  for (const timer of timersA.pending) timer.callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(starts, 1);

  await first.shutdown();
  assert.equal(stops, 1);
  assert.equal(await second.start(true), true);
  await second.shutdown();
});

test("a lost connection drains late starters exactly once and discards the client", async () => {
  const { EventEmitter } = await import("node:events");
  const released: boolean[] = [];
  const client = Object.assign(new EventEmitter(), {
    query: async <T>() => ({rows: [{locked: true} as T]}),
    release: (destroy = false) => { released.push(destroy); },
  });
  const timers = fakeTimers();
  let finish!: (stop: () => void) => void;
  const wait = new Promise<() => void>(resolve => { finish = resolve; });
  let stops = 0;
  const coordinator = new BackgroundJobCoordinator({connect: async () => client},
    [{name:"test", offsetMs:1, start: () => wait}], timers.schedule, timers.cancel);
  assert.deepEqual(await Promise.all([coordinator.start(true), coordinator.start(true)]), [true, false]);
  for (const timer of timers.pending) timer.callback();
  await new Promise(resolve => setImmediate(resolve));
  client.emit("end");
  assert.deepEqual(released, []);
  finish(() => { stops++; });
  await Promise.all([coordinator.shutdown(), coordinator.shutdown()]);
  assert.deepEqual(released, [true]);
  assert.equal(stops, 1);
  assert.equal(client.listenerCount("error"), 0);
  assert.equal(await coordinator.start(true), false);
});

test("shutdown clears pending starts before releasing the lock", async () => {
  const database = new FakeAdvisoryDatabase();
  const timers = fakeTimers();
  let starts = 0;
  const coordinator = new BackgroundJobCoordinator(
    database.pool(),
    [
      {
        name: "pending",
        offsetMs: 100,
        start: () => {
          starts += 1;
        },
      },
    ],
    timers.schedule,
    timers.cancel,
  );
  await coordinator.start(true);
  await coordinator.shutdown();
  for (const timer of timers.pending) {
    assert.equal(timer.cleared, true);
    timer.callback();
  }
  assert.equal(starts, 0);
});

test("API boot does not start the dedicated portal automation worker or auto-drain", () => {
  const index = readFileSync(
    new URL("../src/index.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(index, /startPortalAutoDrain/);
  assert.doesNotMatch(index, /portal-automation-worker\/src\/worker/);
});

test("every API background registration returns a shutdown contract", () => {
  const index = readFileSync(
    new URL("../src/index.ts", import.meta.url),
    "utf8",
  );
  for (const starter of [
    "startEmailWorker",
    "startContractChecker",
    "startOfferExpiryChecker",
    "startUniversityContractChecker",
    "startCompanyContractChecker",
    "startSignedContractDeliveryWorker",
    "startAssignmentConsistencyChecker",
    "startFollowUpChecker",
    "startPortalUniversityLinker",
    "startStuckConversationSweep",
    "startQualityScoringWorker",
    "startPortalAiGuardianScanner",
    "startAcademyKnowledgeSync",
    "startMessageCampaignWorker",
    "startActivityStaleSessionCleanup",
  ]) {
    assert.match(index, new RegExp(`return ${starter}\\(\\)`), starter);
  }
});

test("dedicated portal worker drains an active claim and exits on fatal process errors", () => {
  const worker = readFileSync(
    new URL("../../portal-automation-worker/src/worker.ts", import.meta.url),
    "utf8",
  );
  assert.match(worker, /while \(!stopping\)/);
  assert.match(worker, /schedulerTick/);
  assert.match(worker, /activeJobs/);
  assert.match(worker, /Promise\.allSettled/);
  assert.match(worker, /SHUTDOWN_TIMEOUT_MS/);
  assert.match(worker, /pool\.end\(\)/);
  assert.match(worker, /beginShutdown\("uncaughtException", 1\)/);
  assert.doesNotMatch(worker, /contained — worker stays up/);
});

test("dedicated social workers heartbeat, contain transient ticks and close their pools", () => {
  for (const file of [
    "../src/workers/socialPublicationWorker.ts",
    "../src/workers/socialPerformanceWorker.ts",
    "../src/workers/socialCreativeWorker.ts",
    "../src/workers/socialAdvertisingWorker.ts",
  ]) {
    const worker = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(worker, /recordSocialWorkerHeartbeat/);
    assert.match(worker, /scheduleNextSocialWorkerHeartbeat/);
    assert.match(worker, /while \(!stopping\)/);
    assert.match(worker, /socialWorkerRetryDelayMs/);
    assert.match(worker, /socialWorkerFailureCode/);
    assert.match(worker, /await pool\.end\(\)/);
    assert.doesNotMatch(worker, /console\.error\([^\n]*error\)/);
    if (file.includes("Publication"))
      assert.match(worker, /verifyStoredSocialMediaRefs/);
    if (file.includes("Creative")) {
      assert.match(worker, /materializeSocialCreativeResult/);
      assert.match(worker, /resolveSocialCreativeGate/);
    }
  }
});


test("weather opt-in is strict and never enables unrelated schedulers", async () => {
  assert.equal(cityWeatherWorkerEnabled({NODE_ENV:"production"}), false);
  assert.equal(cityWeatherWorkerEnabled({BACKGROUND_JOBS_ENABLED:"false",CITY_WEATHER_WORKER_ENABLED:"true"}), true);
  for (const value of ["false","TRUE","invalid",""]) assert.equal(cityWeatherWorkerEnabled({BACKGROUND_JOBS_ENABLED:"true",CITY_WEATHER_WORKER_ENABLED:value}),false);
  assert.equal(cityWeatherWorkerEnabled({BACKGROUND_JOBS_ENABLED:"true"}),true);
  const db = new FakeAdvisoryDatabase(), timers = fakeTimers();
  let generalStarts=0, weatherStarts=0;
  const general = new BackgroundJobCoordinator(db.pool(),[{name:"unrelated",offsetMs:0,start:()=>{generalStarts++}}],timers.schedule,timers.cancel);
  const weather = new BackgroundJobCoordinator(db.pool(),[{name:"weather",offsetMs:0,start:()=>{weatherStarts++}}],timers.schedule,timers.cancel,"weather");
  const duplicate = new BackgroundJobCoordinator(db.pool(),[],timers.schedule,timers.cancel,"weather");
  assert.equal(await general.start(false),false);
  assert.equal(await weather.start(true),true);
  assert.equal(await duplicate.start(true),false);
  for(const t of timers.pending)t.callback();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(generalStarts,0);assert.equal(weatherStarts,1);
  // A general leader cannot steal the weather lock, and both namespaces coexist.
  assert.equal(await general.start(true),true);assert.equal(db.owners.size,2);
  await weather.shutdown();assert.equal(db.owners.size,1);
  assert.equal(await duplicate.start(true),true);
  await duplicate.shutdown();await general.shutdown();assert.equal(db.owners.size,0);
});
