import test from 'node:test';
import assert from 'node:assert/strict';
import {VISA_TEST_NOTICE} from '@workspace/api-zod';
import {workflowFixture} from './visa-workflow-fixture';
import {activateVisaCase,attachVisaTestDocument,consentVisaCase,submitVisaCase,createVisaReport,withdrawVisaConsent} from '../src/lib/visaPreparation/workflow';
import {reconcileVisaProgressNotices,visaProgressSnapshot} from '../src/lib/visaPreparation/progressNotices';
import {visaInvitationDecision,recordVisaMockDelivery} from '../src/lib/visaPreparation/mockDelivery';
const now='2026-11-29T12:00:00.000Z',today=now.slice(0,10),admin={id:1,role:'admin',synthetic:false};
function setup(agent=false){
 const f=workflowFixture();if(agent)f.application.agentActorId=980222;
 const item=activateVisaCase(f.state,f.catalog,f.application,admin,now,true);
 item.application.recordBinding={applicationId:77,studentId:88,...(agent?{agentId:99}:{}),finalDocumentId:66,finalDocumentHash:'a'.repeat(64),confirmedAt:now,confirmedBy:1};
 const student={id:980111,role:'student',synthetic:true,recordAccess:{applicationId:77,studentId:88,student:true,agency:false}};
 return{...f,item,student};
}
test('required missing notices are per application/stage/channel and repeated changes do not duplicate',()=>{
 const {state,catalog,item}=setup();reconcileVisaProgressNotices(state,catalog,now);
 const notices=Object.values(state.invitations).filter(row=>row.kind==='documents_missing');assert.equal(notices.length,2);
 assert.ok(notices.every(row=>row.documentCount===1&&row.recipient==='student'));
 const keys=Object.keys(state.invitations);reconcileVisaProgressNotices(state,catalog,now);assert.deepEqual(Object.keys(state.invitations),keys);
 attachVisaTestDocument(catalog,item,admin,'TEST-IDENTITY','unverified','new',now);
 reconcileVisaProgressNotices(state,catalog,now);assert.ok(notices.every(row=>row.status==='cancelled'));
});
test('agency case routes progress to agent only and transport never reveals documents',()=>{
 const {state,catalog}=setup(true);reconcileVisaProgressNotices(state,catalog,now);
 const notices=Object.values(state.invitations).filter(row=>row.kind==='documents_missing');
 assert.equal(notices.length,2);assert.ok(notices.every(row=>row.recipient==='agent'));
 for(const notice of notices){assert.equal(visaInvitationDecision(state,catalog,notice,now),'ready');assert.equal(recordVisaMockDelivery(notice,'ready',now),true);assert.equal(notice.portalPath,'/agent/visa-preparation');assert.equal(recordVisaMockDelivery(notice,'ready',now),false);}
 assert.ok(!JSON.stringify(notices).includes('documentHash'));
});
test('report notices follow current report, survive stage advancement and cancel on withdrawal',()=>{
 const {state,catalog,item,student}=setup();
 attachVisaTestDocument(catalog,item,student,'TEST-IDENTITY','verified','new',now);
 consentVisaCase(catalog,item,student,VISA_TEST_NOTICE,now);submitVisaCase(catalog,item,student,now);
 const report=createVisaReport(catalog,item,student,'completed',now);
 item.application.stageKey='next-stage';reconcileVisaProgressNotices(state,catalog,now);
 const notices=Object.values(state.invitations).filter(row=>row.kind==='report_ready');assert.equal(notices.length,2);
 assert.ok(notices.every(row=>row.reportId===report.id));assert.equal(visaInvitationDecision(state,catalog,notices[0]!,now),'ready');
 withdrawVisaConsent(item,student,now);reconcileVisaProgressNotices(state,catalog,now);
 assert.ok(notices.every(row=>row.status==='cancelled'));assert.equal(item.reports[0]?.id,report.id);
});
test('execution rechecks source changes, quiet hours, suppression and configured channels',()=>{
 const {state,catalog,item}=setup();reconcileVisaProgressNotices(state,catalog,now);
 const notice=Object.values(state.invitations).find(row=>row.kind==='documents_missing'&&row.channel==='email')!;
 item.application.contacts.student.email.quietUntil='2026-11-29T13:00:00Z';assert.equal(visaInvitationDecision(state,catalog,notice,now),'wait');
 item.application.contacts.student.email.suppressed=true;assert.equal(visaInvitationDecision(state,catalog,notice,now),'recipient_not_permitted');
 item.application.contacts.student.email.suppressed=false;delete item.application.contacts.student.email.quietUntil;
 catalog.sources['TEST-SOURCE']!.versions[0]!.data.conflict=true;assert.equal(visaInvitationDecision(state,catalog,notice,now),'progress_changed');
 assert.equal(visaProgressSnapshot(catalog,item,'documents_missing',today),null);
});
