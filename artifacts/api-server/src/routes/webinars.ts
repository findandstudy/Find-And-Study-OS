import { Router, type Request, type Response, type NextFunction } from "express";
import { ZodError } from "zod";
import { crmAction, requireAuth } from "../lib/auth";
import { WriteAuthorityChanged } from "../lib/writeAuthority";
import { WorkError } from "../lib/workPipelines";
import { withViewer, eventPipelines, options, listEvents, media, saveEvent, attendance, answer, type Context } from "../lib/webinars";

const router=Router();
function route(manage:boolean,fn:(ctx:Context,req:Request)=>Promise<unknown>){
  return async(req:Request,res:Response,next:NextFunction)=>{
    res.set("Cache-Control","private, no-store");
    try{
      const result=await withViewer(req,manage,ctx=>fn(ctx,req));
      if(Buffer.isBuffer(result)) res.type("image/webp").set("X-Content-Type-Options","nosniff").send(result);
      else res.json(result);
    }catch(err){
      if(err instanceof WorkError) res.status(err.status).json({error:err.message});
      else if(err instanceof WriteAuthorityChanged) res.status(403).json({error:"Session changed"});
      else if(err instanceof ZodError) res.status(400).json({error:"Invalid event details"});
      else if((err as {code?:string}).code==="23505")res.status(409).json({error:"Event already exists"});
      else next(err);
    }
  };
}
router.get("/webinars/pipelines",crmAction("dashboard.view"),requireAuth,route(true,(x,r)=>
  eventPipelines(x,typeof r.query.branchId==="string"?Number(r.query.branchId):NaN)));
router.get("/webinars/options",crmAction("dashboard.view"),requireAuth,route(true,x=>options(x.c)));
router.get("/webinars",crmAction("session.self"),requireAuth,route(false,x=>listEvents(x)));
router.get("/webinars/:id",crmAction("session.self"),requireAuth,route(false,(x,r)=>listEvents(x,String(r.params.id))));
router.get("/webinars/:id/media/:slot",crmAction("session.self"),requireAuth,route(false,(x,r)=>media(x,String(r.params.id),String(r.params.slot))));
router.post("/webinars",crmAction("dashboard.view"),requireAuth,route(true,(x,r)=>saveEvent(x,r.body)));
router.post("/webinars/:id/answer",crmAction("session.self"),requireAuth,route(false,(x,r)=>answer(x,String(r.params.id),r.body)));
router.post("/webinars/:id/attendance",crmAction("dashboard.view"),requireAuth,route(true,(x,r)=>attendance(x,String(r.params.id),r.body)));
export default router;
