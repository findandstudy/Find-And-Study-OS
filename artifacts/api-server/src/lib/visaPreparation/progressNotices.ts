import { visaStageBindingKey, type VisaCatalog, type VisaCase, type VisaWorkflowState } from "@workspace/api-zod";
import { assessVisaCase, currentVisaRules, visaHash, visaReportCurrent } from "./workflow";
import { VisaPreparationError } from "./catalog";
export type VisaProgressKind = "documents_missing" | "report_ready";
/** Recomputed both at enqueue and delivery. No model, addresses, raw documents,
 * public report link or authority to access a portal is produced here. */
export function visaProgressSnapshot(catalog: VisaCatalog, item: VisaCase, kind: VisaProgressKind, today: string) {
  if (!item.active || !item.application.recordBinding) return null;
  try {
    const {route}=currentVisaRules(catalog,item,today);
    if(kind === "report_ready"){
      const report=[...item.reports].reverse().find(row=>visaReportCurrent(catalog,item,row,today));
      return report ? {fingerprint:visaHash([kind,report.id,report.snapshotHash]),reportId:report.id} : null;
    }
    let checks:ReturnType<typeof assessVisaCase>["checks"]=[];
    try{checks=assessVisaCase(catalog,item,today+'T12:00:00.000Z').checks;}catch(error){if(!(error instanceof VisaPreparationError))throw error;}
    const missing=route.data.requirements.filter(row=>{
      if(row.requirement === "optional")return false;
      const check=checks.find(check=>check.code===row.code);
      if(row.requirement === "conditional" && (check?.state === "not_applicable" || item.conditions[row.code] === false || !check && item.conditions[row.code] !== true))return false;
      const doc=item.documents.filter(doc=>doc.requirementCode===row.code).at(-1);
      return !doc || doc.deleted || Boolean(check && ["expired","unreadable","conflicting"].includes(check.state));
    }).map(row=>row.code).sort();
    if(!missing.length)return null;
    return {fingerprint:visaHash({kind,missing,routeVersion:route.version,sources:route.sourceVersions,
      missingVersions:item.documents.filter(doc=>missing.includes(doc.requirementCode)).map(doc=>[doc.requirementCode,doc.version,Boolean(doc.deleted)])}),documentCount:missing.length};
  }catch(error){if(error instanceof VisaPreparationError)return null;throw error;}
}
/** Test transport outbox only, in the same transaction as the workflow change.
 * Uses the stage's existing central sender/template selection. Real delivery is
 * still impossible; production needs its separately approved event templates. */
export function reconcileVisaProgressNotices(state: VisaWorkflowState, catalog: VisaCatalog, now: string){
  for(const item of Object.values(state.cases)){
    const earned=new Set(Object.values(state.invitations).filter(row=>row.applicationCode===item.application.code && (!row.kind || row.kind==='access')).map(visaStageBindingKey));
    const rule=state.rules.find(rule=>rule.enabled && visaStageBindingKey(rule)===visaStageBindingKey({...item.application.trigger,stageKey:item.application.stageKey})) ??
      state.rules.find(rule=>rule.enabled && earned.has(visaStageBindingKey(rule)));
    const recipient=item.application.agentActorId===null?'student':'agent';
    const allowed=rule && (rule.audience==='both' || rule.audience===(recipient==='agent'?'agent':'individual'));
    for(const kind of ['documents_missing','report_ready'] as const){
      const snapshot=allowed ? visaProgressSnapshot(catalog,item,kind,now.slice(0,10)) : null;
      for(const invitation of Object.values(state.invitations)){
        if(invitation.applicationCode===item.application.code && invitation.kind===kind && invitation.status==='recorded' &&
          (!snapshot || invitation.fingerprint!==snapshot.fingerprint)){
          invitation.status='cancelled';invitation.reason='progress_changed';
        }
      }
      if(!snapshot || !rule)continue;
      for(const channel of rule.channels){
        const key=visaHash([item.application.code,visaStageBindingKey(rule),kind,snapshot.fingerprint,channel.channel]);
        if(state.invitations[key])continue;
        if(Object.keys(state.invitations).length>=2000)throw new VisaPreparationError(422,'workflow_limit');
        state.invitations[key]={key,applicationCode:item.application.code,stageKey:rule.stageKey,
          ...(rule.entityType?{entityType:rule.entityType}:{}),...(rule.boardId?{boardId:rule.boardId}:{}),
          ...channel,recipient,configRevision:state.configRevision,status:'recorded',recordedAt:now,kind,...snapshot};
      }
    }
  }
}
