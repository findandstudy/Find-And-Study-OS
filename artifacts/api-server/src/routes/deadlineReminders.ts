import { Router, type Response } from "express";
import { requireAuth, requireRole, requirePermission } from "../lib/auth";
import { MANAGER_ROLES } from "../lib/roles";
import { WriteAuthorityChanged } from "../lib/writeAuthority";
import { readDeadlinePolicy, saveDeadlinePolicy, DeadlinePolicyError } from "../lib/deadlineReminderPolicyStore";

function failure(res: Response, error: unknown) {
  if (error instanceof WriteAuthorityChanged) return res.status(403).json({ code: "WRITE_AUTHORITY_CHANGED" });
  if (error instanceof DeadlinePolicyError) return res.status(error.status).json({ code: error.message });
  if (error instanceof Error && error.message === "INVALID_REMINDER_DAYS")
    return res.status(400).json({ code: "INVALID_REMINDER_DAYS" });
  return res.status(500).json({ code: "REMINDER_SETTINGS_UNAVAILABLE" });
}

const router = Router();
for (const path of ["/application-deadline-reminders/settings", "/universities/:id/deadline-reminder-settings"]) {
  const global = !path.includes(":id");
  function scope(value: unknown) {
    if (global) return undefined;
    if (typeof value !== "string" || !/^[1-9]\d*$/.test(value) || Number(value) > 2147483647)
      throw new DeadlinePolicyError(400, "INVALID_UNIVERSITY_ID");
    return Number(value);
  }
  router.get(path, requireAuth, requireRole(...MANAGER_ROLES),
    requirePermission(global ? "settings.view" : "catalog.view"), async (req, res) => {
      res.setHeader("Cache-Control", "private, no-store");
      try {
        res.json(await readDeadlinePolicy(scope(req.params.id)));
      } catch (error) { failure(res, error); }
    });
  router.put(path, requireAuth, requireRole(...MANAGER_ROLES),
    requirePermission(...(global ? ["settings.view", "settings.edit"] : ["catalog.view", "catalog.edit"])), async (req, res) => {
      res.setHeader("Cache-Control", "private, no-store");
      try {
        const { mode, days, version } = req.body ?? {};
        res.json(await saveDeadlinePolicy({ universityId: scope(req.params.id), mode, days, version }, req));
      } catch (error) { failure(res, error); }
    });
}
export default router;
