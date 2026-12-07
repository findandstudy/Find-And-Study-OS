-- Allow staff-created campaigns for agents and track CRM email through the durable queue.
SET LOCAL lock_timeout = '3s';
ALTER TABLE message_campaigns DROP CONSTRAINT message_campaigns_entity_type_chk;
ALTER TABLE message_campaigns ADD CONSTRAINT message_campaigns_entity_type_chk
  CHECK (source_entity_type IN ('lead','student','application','work','agent')) NOT VALID;
ALTER TABLE message_campaigns DROP CONSTRAINT message_campaigns_channel_chk;
ALTER TABLE message_campaigns ADD CONSTRAINT message_campaigns_channel_chk
  CHECK (channel IN ('whatsapp','email')) NOT VALID;
ALTER TABLE message_campaign_recipients DROP CONSTRAINT message_campaign_recipients_entity_type_chk;
ALTER TABLE message_campaign_recipients ADD CONSTRAINT message_campaign_recipients_entity_type_chk
  CHECK (entity_type IN ('lead','student','application','work','agent')) NOT VALID;
ALTER TABLE message_campaign_recipients DROP CONSTRAINT message_campaign_recipients_email_scope_chk;
ALTER TABLE message_campaign_recipients ADD CONSTRAINT message_campaign_recipients_email_scope_chk
  CHECK (email_queue_id IS NULL OR (email_address IS NOT NULL AND phone_e164 IS NULL)) NOT VALID;
ALTER TABLE message_campaign_recipients ADD CONSTRAINT message_campaign_recipients_agent_scope_chk
  CHECK (entity_type <> 'agent' OR (
    entity_id > 0 AND lead_id IS NULL AND student_id IS NULL AND application_id IS NULL
    AND source_snapshot->>'entityType' IS NOT DISTINCT FROM 'agent'
    AND source_snapshot->>'entityId' IS NOT DISTINCT FROM entity_id::text
  )) NOT VALID;

CREATE OR REPLACE FUNCTION work_email_campaign_receipt() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE rid integer; cid integer; owner_id integer; target_status text;
BEGIN
  IF NEW.idempotency_key IS NULL THEN RETURN NEW; END IF;
  SELECT r.id,c.id,c.created_by_id INTO rid,cid,owner_id
    FROM public.message_campaign_recipients r JOIN public.message_campaigns c ON c.id=r.campaign_id
    WHERE r.email_queue_id=NEW.id
      AND NEW.idempotency_key=(CASE WHEN r.entity_type='work' THEN 'work-email:' ELSE 'crm-email:' END)||r.id::text
      AND c.channel='email' AND c.source_entity_type=r.entity_type;
  IF rid IS NULL THEN RAISE EXCEPTION 'CAMPAIGN_EMAIL_RECEIPT_SCOPE_MISSING'; END IF;
  PERFORM 1 FROM public.message_campaigns WHERE id=cid FOR UPDATE;
  target_status := CASE NEW.status WHEN 'pending' THEN 'queued' WHEN 'processing' THEN 'processing'
    WHEN 'sent' THEN 'sent' ELSE 'failed' END;
  UPDATE public.message_campaign_recipients SET status=target_status, attempts=NEW.retry_count+CASE WHEN NEW.status IN ('processing','sent') THEN 1 ELSE 0 END,
    external_message_id=NEW.provider_message_id,error_code=NEW.delivery_error_code,
    last_attempt_at=NEW.claimed_at,updated_at=now() WHERE id=rid;
  WITH totals AS (SELECT count(*) FILTER (WHERE status IN ('queued','retrying','processing'))::integer pending,
    count(*) FILTER (WHERE status='sent')::integer sent,count(*) FILTER (WHERE status='failed')::integer failed,
    count(*) FILTER (WHERE status='skipped')::integer skipped FROM public.message_campaign_recipients WHERE campaign_id=cid)
  UPDATE public.message_campaigns SET queued_count=totals.pending,sent_count=totals.sent,failed_count=totals.failed,skipped_count=totals.skipped,
    status=CASE WHEN message_campaigns.status='cancelled' THEN 'cancelled' WHEN totals.pending>0 THEN 'running' WHEN totals.failed>0 AND totals.sent>0 THEN 'partial' WHEN totals.failed>0 THEN 'failed' ELSE 'completed' END,
    started_at=coalesce(started_at,now()),completed_at=CASE WHEN totals.pending=0 THEN now() ELSE NULL END,updated_at=now() FROM totals WHERE id=cid;
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('sent','failed','blocked','unknown') THEN
    INSERT INTO public.audit_logs(user_id,action,resource,resource_id,changes) VALUES(owner_id,'message_campaign.email_receipt','message_campaign',cid,
      jsonb_build_object('recipientId',rid,'queueId',NEW.id,'status',NEW.status,'code',NEW.delivery_error_code)::text);
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER crm_email_campaign_receipt AFTER UPDATE ON email_queue FOR EACH ROW
  WHEN (NEW.idempotency_key LIKE 'crm-email:%') EXECUTE FUNCTION work_email_campaign_receipt();
