import { crmAction } from "../lib/auth";
import { Router, type Request, type Response } from "express";
import crypto from "crypto";
import { requireAuth, requireRole } from "../lib/auth";
import { getAgentRecord } from "../lib/agentVisibility";
import { currentMemberSwitches, userHasPermission } from "../lib/permissions";
import { resolveAgentFeatures } from "../lib/agentFeatures";
import { isLiveIntegrationsEnabled } from "../lib/inbox/liveMode";
import { canUseProductionAcademyReceiver } from "../lib/academySsoPolicy";

const router = Router();

function signHs256(payload: Record<string, unknown>, secret: string): string {
  const b64 = (o: unknown) =>
    Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = { iat: now, exp: now + 120, jti: crypto.randomUUID(), ...payload };
  const data = b64({ alg: "HS256", typ: "JWT" }) + "." + b64(body);
  const sig = crypto.createHmac("sha256", secret).update(data).digest("base64url");
  return data + "." + sig;
}

router.get("/academy-sso", crmAction("academy.access"), requireAuth, requireRole("super_admin", "admin", "manager", "agent", "sub_agent", "agent_staff", "staff", "consultant", "accountant", "editor"), async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  // Staging uses NODE_ENV=production too. An explicit outbound disable must
  // stop the production Academy handoff before secrets, PII or JWT creation.
  if (!isLiveIntegrationsEnabled()) {
    res.status(403).json({ error: "live_integrations_disabled", message: "Academy single sign-on is disabled by the deployment environment." });
    return;
  }
  if (!canUseProductionAcademyReceiver()) {
    res.status(403).json({ error: "academy_environment_not_allowed", message: "The production Academy receiver is unavailable in this environment." });
    return;
  }
  const secret = process.env.SSO_SHARED_SECRET;
  if (!secret) {
    res.status(500).send("SSO not configured");
    return;
  }
  const u = req.user!;
  if (!u.email) {
    res.status(400).send("email required");
    return;
  }

  let tenantAcademyEnabled = true;
  let company: string | null = null;
  if (["agent", "sub_agent", "agent_staff"].includes(u.role)) {
    const tenantAgent = await getAgentRecord(u.id, u.role);
    company = tenantAgent?.companyName ?? null;
    tenantAcademyEnabled = !!tenantAgent && (u.role !== "agent_staff" || u.managingAgentId === tenantAgent.id)
      && resolveAgentFeatures(tenantAgent.planTier, tenantAgent.featureOverrides).academy;
  }

  const rolePermission = u.role === "agent_staff"
    ? (await currentMemberSwitches(u)).has("academy")
    : await userHasPermission(u, "academy.access");
  const allowed = tenantAcademyEnabled && rolePermission;

  if (!allowed) {
    res.status(403).send("Academy access not granted");
    return;
  }

  const token = signHs256(
    {
      email: u.email,
      name: [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email,
      company: company,
      phone: (u as any).phone ?? null,
      sub: String(u.id),
    },
    secret,
  );
  res.redirect(
    "https://academy.findandstudy.com/api/sso?token=" + encodeURIComponent(token),
  );
});

export default router;
