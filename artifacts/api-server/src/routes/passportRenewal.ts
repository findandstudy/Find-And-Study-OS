
import { randomBytes } from "node:crypto";
import { Router, json, type IRouter } from "express";
import rateLimit from "express-rate-limit";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db, applicationsTable, applicationPassportRenewalsTable as renewals } from "@workspace/db";
import { requireAuth, requireRole } from "../lib/auth";
import { getRateLimitIp } from "../lib/clientIp";
import { PgRateLimitStore } from "../lib/pgRateLimiter";
import { STAFF_ROLES } from "../lib/roles";
import { APPLICATION_DOCUMENT_MAX_SIZE, validateStudentDocumentBuffer, validateStudentDocumentFile } from "../lib/fileUploadValidation";
import { checkMandatoryDocs } from "../lib/mandatoryDocs";
import { finishPassportRenewal, storePassportReplacement, validReplacementPassport, verifyPassportRenewalTicket } from "../lib/passportRenewal";
import { verifyApplicationAccess } from "./applicationStageDocuments";

const router: IRouter = Router();
const windowMs = 15 * 60_000;
const uploadLimiter = rateLimit({
  windowMs, limit: 15, standardHeaders: true, legacyHeaders: false,
  keyGenerator: req => getRateLimitIp(req), store: new PgRateLimitStore(windowMs, "passport-renewal-upload"),
});
const uploadInput = z.object({
  token: z.string().max(80),
  mime: z.enum(["application/pdf","image/png","image/jpeg"]),
  base64: z.string().max(Math.ceil(APPLICATION_DOCUMENT_MAX_SIZE * 4 / 3) + 8).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict();

// Write-only link. Its fragment stays out of request headers and page logs.
router.get("/public/passport-renewal", (_req, res) => {
  const nonce = randomBytes(16).toString("base64");
  res.set({
    "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
    "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; connect-src 'self'; script-src 'nonce-" + nonce + "'; style-src 'nonce-" + nonce + "'",
  });
  res.type("html").send(`<!doctype html>
  <html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Upload your passport | Find & Study</title>
  <style nonce="${nonce}">body{margin:0;background:#f2f5fa;color:#172640;font:16px/1.6 system-ui,sans-serif}main{max-width:32rem;margin:8vh auto;padding:1.5rem;background:white;border:1px solid #dbe3f0;border-radius:16px}h1{line-height:1.2;margin:.3rem 0}p{margin:.8rem 0}label{display:block;font-weight:600;margin:1rem 0 .25rem}input{max-width:100%;padding:.6rem 0}button{display:block;background:#14347c;color:white;border:0;border-radius:8px;padding:.7rem 1.1rem;font:inherit;font-weight:600;margin-top:1rem}button:disabled{opacity:.6}#status{min-height:1.7em} @media(max-width:550px){main{margin:1rem}}</style>
  <main><h1>Upload your passport</h1><p>Add a clear copy of the identity page to your existing application. Our team will check it.</p>
  <form id="upload"><label for="passport">Passport file</label><input id="passport" type="file" accept="application/pdf,image/jpeg,image/png" required>
  <p>PDF, JPG or PNG. Up to ${Math.floor(APPLICATION_DOCUMENT_MAX_SIZE / 1024 / 1024)} MB.</p><button id="send">Upload passport</button></form><p id="status" role="status" aria-live="polite"></p></main>
  <script nonce="${nonce}">
  const token=location.hash.slice(1);
  history.replaceState(null,'',location.pathname);
  const form=document.querySelector('#upload'),input=document.querySelector('#passport'),message=document.querySelector('#status'),button=document.querySelector('#send');
  if(!token){ form.hidden=true; message.textContent='Open the complete upload link from your notification.'; }
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const file=input.files[0];
    if(!file||file.size>${APPLICATION_DOCUMENT_MAX_SIZE}){message.textContent='Choose a supported file within the size limit.';return;}
    button.disabled=true;
    message.textContent='Uploading your passport…';
    try{
      const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file);});
      const response=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,mime:file.type,base64:data}),redirect:'error'});
      if(response.ok){form.hidden=true;message.textContent='Passport received. Our team will review it in your existing application.';}
      else {message.textContent=response.status===404?'This upload link has expired or the request is closed. Contact Find & Study for help.':response.status===409?'A passport is already waiting for review.':'The file could not be uploaded. Check the format and try again.';}
    }catch{message.textContent='The upload was interrupted. You can try again.';}
    finally{button.disabled=false;}
  });
  </script></html>`);
});

router.post("/public/passport-renewal", uploadLimiter, json({ limit: "8mb" }), async (req,res): Promise<void> => {
  res.set("Cache-Control","no-store");
  const input = uploadInput.safeParse(req.body);
  if (!input.success) { res.status(400).json({ code:"PASSPORT_UPLOAD_INVALID" }); return; }
  const ticket = verifyPassportRenewalTicket(input.data.token);
  if (!ticket) { res.status(404).json({ code:"PASSPORT_RENEWAL_LINK_CLOSED" }); return; }
  const { base64, mime } = input.data;
  const bytes = Buffer.from(base64,"base64");
  const name = mime === "application/pdf" ? "passport.pdf" : mime === "image/png" ? "passport.png" : "passport.jpg";
  if (bytes.toString("base64") !== base64 || validateStudentDocumentFile("passport",name,mime,bytes.length) ||
      await validateStudentDocumentBuffer("passport",name,mime,bytes)) {
    res.status(400).json({ code:"PASSPORT_UPLOAD_INVALID" }); return;
  }
  const result = await storePassportReplacement(ticket,{base64,mime,size:bytes.length});
  if (!result) { res.status(404).json({ code:"PASSPORT_RENEWAL_LINK_CLOSED" }); return; }
  if (result === "awaiting_review") { res.status(409).json({ code:"PASSPORT_RENEWAL_AWAITING_REVIEW" }); return; }
  res.json({ received:true });
});

const reviewRoles = requireRole(...STAFF_ROLES);
function requestedApplicationId(input: string | string[]) {
  const value = Number(input);
  return Number.isInteger(value) && value > 0 && value <= 2147483647 ? value : null;
}

router.get("/applications/:id/passport-renewal",requireAuth,reviewRoles,async (req,res):Promise<void>=>{
  res.set("Cache-Control","private, no-store");
  const id = requestedApplicationId(req.params.id);
  if (!id || !await verifyApplicationAccess(req,id)) { res.sendStatus(404); return; }
  const [record] = await db.select({
    reason:renewals.reason, documentId:renewals.replacementDocumentId, resolvedAt:renewals.resolvedAt,
  }).from(renewals).where(eq(renewals.applicationId,id));
  res.json(record ?? null);
});

const reviewInput = z.object({
  documentId:z.number().int().positive(), passportNumber:z.string().trim().min(1).max(30),
  expiry:z.string().length(10), issueDate:z.string().length(10).nullable(),
}).strict();

router.post("/applications/:id/passport-renewal/verify",requireAuth,reviewRoles,async (req,res):Promise<void>=>{
  const id = requestedApplicationId(req.params.id);
  if (!id || !await verifyApplicationAccess(req,id)) { res.sendStatus(404); return; }
  const input = reviewInput.safeParse(req.body);
  if (!input.success || !validReplacementPassport(input.data.passportNumber,input.data.expiry,input.data.issueDate)) {
    res.status(422).json({ code:"PASSPORT_REPLACEMENT_INVALID" }); return;
  }
  const [app] = await db.select({programId:applicationsTable.programId,level:applicationsTable.level}).from(applicationsTable)
    .where(and(eq(applicationsTable.id,id),isNull(applicationsTable.deletedAt)));
  if (!app) { res.sendStatus(404); return; }
  const { mandatory } = await checkMandatoryDocs(app.programId,[],app.level);
  const verified = await finishPassportRenewal(id,input.data.documentId,req.user!.id,input.data.passportNumber,input.data.expiry,input.data.issueDate,mandatory);
  if (!verified) { res.status(409).json({ code:"PASSPORT_RENEWAL_CHANGED" }); return; }
  res.json({ verified:true });
});

export default router;
