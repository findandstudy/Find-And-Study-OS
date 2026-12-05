import type { Request, Response, NextFunction } from "express";
import { getSession, SESSION_COOKIE } from "./replitAuth";

import { directStudentConsentSnapshot } from "./studentDocumentIntake";

export async function hasDirectStudentConsent(req:Request):Promise<boolean>{
  const bearer=!!req.apiTokenAuth || req.headers.authorization !== undefined;
  const sid=req.cookies?.[SESSION_COOKIE];
  const session=!bearer && typeof sid === "string" && /^[a-f0-9]{64}$/.test(sid) ? await getSession(sid) : null;
  return directStudentConsentSnapshot(req.user,bearer,session);
}

/** Student consent is never supplied by an administrator/agent impersonating the student. */
export async function requireDirectStudentConsent(req:Request,res:Response,next:NextFunction):Promise<void> {
  res.set("Cache-Control","private, no-store");
  try {
    if(!await hasDirectStudentConsent(req)) {
      res.status(403).json({error:"INTAKE_DIRECT_STUDENT_SESSION_REQUIRED"});return;
    }
    next();
  }catch{res.status(503).json({error:"INTAKE_AUTHORITY_UNAVAILABLE"});}
}
