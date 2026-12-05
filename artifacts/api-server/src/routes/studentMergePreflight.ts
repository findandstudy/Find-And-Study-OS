import { Router, type IRouter } from "express";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { sql } from "drizzle-orm";
import { db, auditLogsTable } from "@workspace/db";
import { requireAuth, requireRole } from "../lib/auth";
import { PgRateLimitStore } from "../lib/pgRateLimiter";
import { lockMergeReviewer, studentMergePreflight, MergePreflightError } from "../lib/studentMergePreflight";

const router:IRouter=Router();
const id=z.number().int().positive().max(2147483647);
const input=z.object({sourceId:id,targetId:id,expectedActorId:id}).strict().refine(v=>v.sourceId!==v.targetId);
const windowMs=60000;
const limit=rateLimit({windowMs,max:10,store:new PgRateLimitStore(windowMs,"student-merge-preflight"),keyGenerator:req=>`user:${req.user!.id}`,standardHeaders:true,legacyHeaders:false,handler:(_req,res)=>{res.status(429).json({code:"MERGE_PREVIEW_RATE_LIMIT"});}});
let pending=0;
router.post("/admin/data-quality/student-merge/preview",requireAuth,requireRole("super_admin"),limit,async(req,res,next):Promise<void>=>{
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
      await tx.insert(auditLogsTable).values({userId:req.user!.id,action:"student_merge_previewed",resource:"student",resourceId:parsed.data.sourceId,
        changes:JSON.stringify({targetId:parsed.data.targetId,contentHash:snapshot.contentHash,coverage:snapshot.coverage,recordsChanged:0,authorizationEffect:"NONE"})});
      return snapshot;
    });
    res.json(result);
  }catch(error){if(error instanceof MergePreflightError)res.status(error.status).json({code:error.code});else next(error);}
  finally{pending--;}
});
export default router;
