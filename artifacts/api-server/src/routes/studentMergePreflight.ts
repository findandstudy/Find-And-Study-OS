import { crmAction } from "../lib/auth";
import { Router, type IRouter, type Request } from "express";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { sql } from "drizzle-orm";
import { db, auditLogsTable } from "@workspace/db";
import { requireAuth, requireRole } from "../lib/auth";
import { PgRateLimitStore } from "../lib/pgRateLimiter";
import { lockMergeReviewer, studentMergePreflight, MergePreflightError } from "../lib/studentMergePreflight";
import {
  decideStudentMergeReview, listStudentMergeReviews, previewStudentMergeReview,
  startStudentMergeReview, studentMergeReviewEnabled,
} from "../lib/studentMergeReview";

const router:IRouter=Router();
const id=z.number().int().positive().max(2147483647);
const input=z.object({sourceId:id,targetId:id,expectedActorId:id}).strict().refine(v=>v.sourceId!==v.targetId);
const windowMs=60000;
const limit=rateLimit({windowMs,max:10,store:new PgRateLimitStore(windowMs,"student-merge-preflight"),keyGenerator:req=>`user:${req.user!.id}`,standardHeaders:true,legacyHeaders:false,handler:(_req,res)=>{res.status(429).json({code:"MERGE_PREVIEW_RATE_LIMIT"});}});
let pending=0;
router.post("/admin/data-quality/student-merge/preview",crmAction("students.edit"),requireAuth,requireRole("super_admin"),limit,async(req,res,next):Promise<void>=>{
  res.set("Cache-Control","private, no-store");
  const parsed=input.safeParse(req.body);
  if(!parsed.success){res.status(400).json({code:"MERGE_PREVIEW_INVALID"});return;}
  if(pending>=2){res.status(429).json({code:"MERGE_PREVIEW_BUSY"});return;}
  pending++;
  try{
    const result=await db.transaction(async tx=>{
      await tx.execute(sql`SET LOCAL statement_timeout='2s'`);
      await tx.execute(sql`SET LOCAL lock_timeout='1s'`);
      await lockMergeReviewer(req,tx,parsed.data.expectedActorId);
      const snapshot=await studentMergePreflight(tx,parsed.data.sourceId,parsed.data.targetId);
      const review=await previewStudentMergeReview(tx,parsed.data.sourceId,parsed.data.targetId);
      await tx.insert(auditLogsTable).values({userId:req.user!.id,action:"student_merge_previewed",resource:"student",resourceId:parsed.data.sourceId,
        changes:JSON.stringify({targetId:parsed.data.targetId,contentHash:snapshot.contentHash,coverage:snapshot.coverage,recordsChanged:0,authorizationEffect:"NONE"})});
      return review ? {...snapshot,review} : snapshot;
    });
    res.json(result);
  }catch(error){if(error instanceof MergePreflightError)res.status(error.status).json({code:error.code});else next(error);}
  finally{pending--;}
});

const root = "/admin/data-quality/student-merge/reviews";
const reviewer = requireRole("super_admin");
const planHash = z.string().regex(/^[a-f0-9]{64}$/);
const requestSchema = z.object({ sourceId: id, targetId: id, expectedActorId: id, planHash }).strict()
  .refine(value => value.sourceId !== value.targetId);
const decisionSchema = z.object({ expectedActorId: id, planHash, confirm: z.literal(true) }).strict();

function reviewTransaction<T>(req: Request, actorId: number, mutation: boolean,
  operation: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>) {
  return db.transaction(async tx => {
    await tx.execute(sql`SET LOCAL statement_timeout='3s'`);
    await tx.execute(sql`SET LOCAL lock_timeout='1s'`);
    await lockMergeReviewer(req, tx, actorId, mutation);
    return operation(tx);
  }, { isolationLevel: "serializable" });
}

function reviewError(error: unknown) {
  if (error instanceof MergePreflightError) return { status: error.status, code: error.code };
  const sqlState = (error as { cause?: { code?: string }; code?: string })?.cause?.code ?? (error as { code?: string })?.code;
  if (["40001", "40P01", "55P03", "23505"].includes(sqlState ?? "")) return { status: 409, code: "MERGE_PREVIEW_STALE" };
  return null;
}

router.get(root, crmAction("students.view"), requireAuth, reviewer, async (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  if (!studentMergeReviewEnabled()) { res.json({ enabled: false, reviews: [] }); return; }
  try {
    const reviews = await reviewTransaction(req, req.user!.id, false, listStudentMergeReviews);
    res.json({ enabled: true, reviews });
  } catch (error) {
    const known = reviewError(error);
    if (known) res.status(known.status).json({ code: known.code });
    else next(error);
  }
});

router.post(root, crmAction("students.edit"), requireAuth, reviewer, limit, async (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  if (!studentMergeReviewEnabled()) { res.sendStatus(404); return; }
  const parsed = requestSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ code: "MERGE_REQUEST_INVALID" }); return; }
  try {
    const review = await reviewTransaction(req, parsed.data.expectedActorId, true, tx => startStudentMergeReview(tx, req.user!.id, parsed.data));
    res.json(review);
  } catch (error) {
    const known = reviewError(error);
    if (known) res.status(known.status).json({ code: known.code });
    else next(error);
  }
});

router.post(root + "/:id/:action", crmAction("students.edit"), requireAuth, reviewer, limit, async (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  if (!studentMergeReviewEnabled()) { res.sendStatus(404); return; }
  const action = req.params.action;
  const reviewId = z.string().uuid().safeParse(req.params.id);
  const parsed = decisionSchema.safeParse(req.body);
  if (!reviewId.success || !parsed.success || (action !== "approve" && action !== "revert")) {
    res.status(400).json({ code: "MERGE_REQUEST_INVALID" }); return;
  }
  try {
    const result = await reviewTransaction(req, parsed.data.expectedActorId, true,
      tx => decideStudentMergeReview(tx, req.user!.id, reviewId.data, parsed.data.planHash, action));
    res.json(result);
  } catch (error) {
    const known = reviewError(error);
    if (known) res.status(known.status).json({ code: known.code });
    else next(error);
  }
});
export default router;
