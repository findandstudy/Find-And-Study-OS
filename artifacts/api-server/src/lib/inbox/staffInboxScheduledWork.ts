import { runStaffInboxDigestTick, staffInboxDigestDeliveryEnabled } from "./staffInboxDigest";
import { staffInboxAiMode, staffInboxFeatures, staffInboxWorkflowUatEnabled } from "./staffInboxFeatures";
import { runStaffInboxUrgencyTick } from "./staffInboxUrgency";

export function startStaffInboxScheduledWork() {
  const flags = staffInboxFeatures();
  const uat = staffInboxWorkflowUatEnabled();
  const realUrgency = flags.urgency && staffInboxAiMode(null) === "provider"
    && process.env.BACKGROUND_JOBS_ENABLED === "true";
  if (!(uat && (flags.urgency || flags.digest)) && !realUrgency && !staffInboxDigestDeliveryEnabled()) return () => {};
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;
  let nextDigest = 0;
  const schedule = (delay: number) => {
    timer = setTimeout(() => { void tick(); }, delay);
    timer.unref();
  };
  async function tick() {
    if (stopped) return;
    const work = [realUrgency || uat ? runStaffInboxUrgencyTick() : null];
    if (Date.now() >= nextDigest) {
      nextDigest = Date.now() + 60_000;
      work.push(runStaffInboxDigestTick());
    }
    const outcomes = await Promise.allSettled(work);
    if (outcomes.some(outcome => outcome.status === "rejected")) console.warn("[staff-inbox] scheduled task unavailable");
    if (!stopped) schedule(12_000);
  }
  schedule(2_000);
  return () => { stopped = true; clearTimeout(timer); };
}
