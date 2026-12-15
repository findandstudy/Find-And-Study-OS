import { db, usersTable, websiteBlogPostsTable } from "@workspace/db";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { dispatchNotification } from "./notificationDispatcher";

export type ToolInput = {
  personaId: number;
  personaName: string;
  runId: number;
  llmOutput: string;
  adminUserIds: number[];
};

export type ToolResult = {
  ok: boolean;
  detail: string;
  data?: unknown;
};

export type ToolDef = {
  key: string;
  label: string;
  description: string;
  sideEffect: boolean;
  run: (input: ToolInput) => Promise<ToolResult>;
};

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 80);
}

// These runs have no branch attribution. A caller-supplied recipient list is only a ceiling.
async function globalReviewers(candidates: number[]) {
  const ids = [...new Set(candidates.filter(x => Number.isSafeInteger(x) && x > 0 && x <= 2147483647))];
  if (!ids.length || ids.length > 1000) return [];
  const rows = await db.select({ id: usersTable.id }).from(usersTable).where(and(
    inArray(usersTable.id, ids), eq(usersTable.role, "super_admin"), eq(usersTable.isActive, true), isNull(usersTable.deletedAt)));
  return rows.map(row => row.id);
}

const notificationTool: ToolDef = {
  key: "notification",
  label: "In-app notification",
  description: "Posts the LLM result as an in-app notification to admins.",
  sideEffect: true,
  async run({ personaName, adminUserIds: candidates }) {
    const adminUserIds = await globalReviewers(candidates);
    if (adminUserIds.length === 0) {
      return { ok: false, detail: "No admin recipients found" };
    }
    await dispatchNotification({
      event: "ai_persona.advisor_output",
      title: `AI Persona: ${personaName}`,
      body: "A new AI result is ready for review.",
      recipientUserIds: adminUserIds,
      data: { source: "ai_persona", persona: personaName },
    });
    return { ok: true, detail: `Notification sent to ${adminUserIds.length} admin(s)` };
  },
};

const internalMsgTool: ToolDef = {
  key: "internal_msg",
  label: "Internal message (digest)",
  description: "Dispatches the result as an internal admin digest notification.",
  sideEffect: true,
  async run({ personaName, adminUserIds: candidates }) {
    const adminUserIds = await globalReviewers(candidates);
    if (adminUserIds.length === 0) {
      return { ok: false, detail: "No admin recipients found" };
    }
    await dispatchNotification({
      event: "ai_persona.internal_digest",
      title: `Digest from ${personaName}`,
      body: "A new AI result is ready for review.",
      recipientUserIds: adminUserIds,
      data: { source: "ai_persona_digest", persona: personaName },
    });
    return { ok: true, detail: `Internal digest delivered to ${adminUserIds.length} admin(s)` };
  },
};

const blogDraftTool: ToolDef = {
  key: "blog_draft",
  label: "Blog draft (no publish)",
  description: "Inserts the LLM output as a draft blog post — never publishes.",
  sideEffect: true,
  async run({ personaName, llmOutput }) {
    if (!llmOutput.trim() || llmOutput.length > 200_000) return {ok: false, detail: "Invalid draft length"};
    const firstLine = llmOutput.split("\n").find((l) => l.trim().length > 0) || "AI draft";
    const title = firstLine.replace(/^#+\s*/, "").slice(0, 180) || `Draft by ${personaName}`;
    const baseSlug = slugify(title) || `ai-draft-${Date.now()}`;
    const slug = `${baseSlug}-${Date.now().toString(36)}`;
    const [row] = await db
      .insert(websiteBlogPostsTable)
      .values({
        slug,
        title,
        content: llmOutput,
        status: "draft",
        locale: "en",
      })
      .returning({ id: websiteBlogPostsTable.id, slug: websiteBlogPostsTable.slug });
    return { ok: true, detail: `Draft blog post created (#${row?.id}, ${row?.slug})`, data: row };
  },
};

const sendEmailTool: ToolDef = {
  key: "send_email",
  label: "Send email",
  description: "Sends an email through the configured SMTP integration.",
  sideEffect: true,
  async run() {
    return { ok: false, detail: "send_email queued for operator approval (Phase 2)" };
  },
};

const publishBlogTool: ToolDef = {
  key: "publish_blog",
  label: "Publish blog post",
  description: "Publishes a blog post to the public website.",
  sideEffect: true,
  async run() {
    return { ok: false, detail: "publish_blog queued for operator approval (Phase 2)" };
  },
};

const portalFixProposalTool: ToolDef = {
  key: "portal_fix_proposal",
  label: "Portal automation fix proposal",
  description:
    "Creates a review-only portal diagnosis/spec-patch proposal. Approval never edits code, retries a submission, or mutates a university portal.",
  sideEffect: true,
  async run() {
    return {
      ok: false,
      detail: "Portal fix proposals are review-only and must remain in the approval queue",
    };
  },
};

const portalLifecycleProposalTool: ToolDef = {
  key: "portal_lifecycle_proposal",
  label: "Portal lifecycle proposal",
  description:
    "Queues a review-only application lifecycle proposal after deterministic portal-status and document checks.",
  sideEffect: true,
  async run() {
    return {
      ok: false,
      detail:
        "Portal lifecycle proposals are generated by the deterministic status monitor and remain review-only",
    };
  },
};

export const TOOL_REGISTRY: Record<string, ToolDef> = {
  notification: notificationTool,
  internal_msg: internalMsgTool,
  blog_draft: blogDraftTool,
  send_email: sendEmailTool,
  publish_blog: publishBlogTool,
  portal_fix_proposal: portalFixProposalTool,
  portal_lifecycle_proposal: portalLifecycleProposalTool,
};

export function listTools() {
  return Object.values(TOOL_REGISTRY).map((t) => ({
    key: t.key,
    label: t.label,
    description: t.description,
    sideEffect: t.sideEffect,
  }));
}
