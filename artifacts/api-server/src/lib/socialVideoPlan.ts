// Offline HeyGen V3 contract. Never reads credentials, performs I/O or authorizes generation.
// https://developers.heygen.com/docs/reference/create-video
// https://developers.heygen.com/docs/reference/get-video
import { z } from "zod";

const key = z.string().trim().regex(/^[A-Za-z0-9_-]{1,160}$/);
const videos = "https://api.heygen.com/v3/videos";
const status = z.enum(["waiting", "pending", "processing", "completed", "failed"]);
export const avatarPlan = z.object({
  avatarId: key, voiceId: key, script: z.string().trim().min(1).max(5000),
  aspectRatio: z.enum(["16:9", "9:16"]),
}).strict();

export function planHeyGen(input: unknown) {
  const plan = avatarPlan.parse(input);
  return {
    provider: "heygen", state: "PLAN_ONLY", method: "POST", endpoint: videos,
    body: {
      type: "avatar", avatar_id: plan.avatarId, voice_id: plan.voiceId,
      script: plan.script, aspect_ratio: plan.aspectRatio,
    },
  } as const;
}

// One immutable creative request per approved version. Never derive a new key on timeout.
export function heyGenCreatePlan(input: unknown, creativeRequestId: string) {
  const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/).parse(creativeRequestId);
  const plan = planHeyGen(input);
  return Object.freeze({
    ...plan, body: Object.freeze(plan.body),
    headers: Object.freeze({ "Content-Type": "application/json", "Idempotency-Key": id + ":create" }),
  });
}

export function heyGenPollPlan(id: string) {
  return { state: "PLAN_ONLY", method: "GET", endpoint: videos + "/" + key.parse(id) } as const;
}

const failureCode = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const created = z.object({
  data: z.object({ video_id: key, status }),
  error: z.null().optional(),
});

export function heyGenStatus(id: string, response: unknown) {
  const { endpoint } = heyGenPollPlan(id);
  const { data } = z.object({
    data: z.object({
      id: z.literal(key.parse(id)), status,
      video_url: z.string().url().nullish(),
      failure_code: failureCode.nullish(),
    }),
    error: z.null().optional(),
  }).parse(response);
  if (data.status === "completed") {
    const url = data.video_url && new URL(data.video_url);
    if (!url || url.protocol !== "https:" || url.username || url.password || data.failure_code)
      throw new Error("HEYGEN_RESULT_UNVERIFIED");
  }
  // Do not expose signed URLs, raw messages or a fabricated price to the queue.
  return {
    endpoint, status: data.status, assetVerified: false,
    failureCode: data.status === "failed" ? data.failure_code ?? null : null,
  } as const;
}

type Reply = { http: number; body: unknown } | { networkFailure: true };
type Attempt =
  | { operation: "create"; elapsedMs: number }
  | { operation: "poll"; videoId: string };

// Pure classification only. A poll must never become a new paid creation.
export function classifyHeyGenReply(attempt: Attempt, response: Reply) {
  const uncertain = attempt.operation === "create" ? "RECONCILE" : "RECHECK_STATUS";
  if ("networkFailure" in response) return { action: uncertain } as const;
  const { http, body } = response;
  if (http === 401) return { action: "AUTHENTICATION_FAILED" } as const;
  if (http === 403) return { action: "ACCESS_DENIED" } as const;
  if (http === 429) {
    if (attempt.operation === "poll") return { action: "RECHECK_STATUS" } as const;
    // Retry only the identical frozen request within the provider's 24h window.
    const age = attempt.elapsedMs;
    return { action: Number.isSafeInteger(age) && age >= 0 && age < 86_400_000
      ? "RATE_LIMITED_SAME_KEY" : "RECONCILE" } as const;
  }
  if (http !== 200) {
    if (http === 400 || http === 422) return { action: "REQUEST_REJECTED" } as const;
    if (http === 404 && attempt.operation === "poll") return { action: "RECONCILE" } as const;
    return { action: uncertain } as const;
  }
  if (attempt.operation === "create") {
    const parsed = created.safeParse(body);
    if (!parsed.success) return { action: "RECONCILE" } as const;
    // Only GET detail may advance to media review, even for an immediate terminal response.
    return { action: "POLL", videoId: parsed.data.data.video_id } as const;
  }
  try {
    const result = heyGenStatus(attempt.videoId, body);
    if (result.status === "failed") return { action: "FAILED", code: result.failureCode } as const;
    if (result.status === "completed")
      return { action: "AWAIT_MEDIA_AND_COST_VERIFICATION", assetVerified: false, cost: null } as const;
    return { action: "POLL", videoId: attempt.videoId } as const;
  } catch {
    return { action: "RECONCILE" } as const;
  }
}
