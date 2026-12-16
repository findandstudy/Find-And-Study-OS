import { runEventReminders } from "./webinarReminders";
import { workPipelineTenant } from "./workPipelines";
import { runWorkReminders } from "./workPipelineActivity";

/** Existing in-app reminders plus opt-in event campaigns via the gated workers. */
export function startWorkPipelineReminderWorker(): (() => Promise<void>) | null {
  if (!workPipelineTenant()) return null;
  let stopped = false;
  let pending: Promise<unknown> | null = null;
  const tick = () => {
    if (stopped || pending) return;
    pending = Promise.allSettled([runWorkReminders(),runEventReminders()]).then(results=>{if(results.some(r=>r.status==="rejected"))throw new Error("Reminder failed");}).catch(() => {
      console.error("[work-pipelines] In-app reminder tick failed");
    }).finally(() => { pending = null; });
  };
  const timer = setInterval(tick, 30_000);
  timer.unref();
  tick();
  return async () => { stopped = true; clearInterval(timer); await pending; };
}
