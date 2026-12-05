-- Extend campaign recipients without changing any existing CRM IDs or contents.
-- NOT VALID avoids scanning old rows under the short metadata lock; all new writes are checked.
SET LOCAL lock_timeout = '3s';
ALTER TABLE message_campaigns DROP CONSTRAINT message_campaigns_entity_type_chk;
ALTER TABLE message_campaigns ADD CONSTRAINT message_campaigns_entity_type_chk CHECK (source_entity_type IN ('lead','student','application','work')) NOT VALID;
ALTER TABLE message_campaign_recipients DROP CONSTRAINT message_campaign_recipients_entity_type_chk;
ALTER TABLE message_campaign_recipients ADD CONSTRAINT message_campaign_recipients_entity_type_chk CHECK (entity_type IN ('lead','student','application','work')) NOT VALID;
ALTER TABLE message_campaign_recipients ADD CONSTRAINT message_campaign_recipients_work_scope_chk CHECK (entity_type <> 'work' OR (
  entity_id > 0 AND lead_id IS NULL AND student_id IS NULL AND application_id IS NULL
  AND source_snapshot->>'schemaVersion' = '1'
  AND source_snapshot->>'tenantId' ~ '^[0-9a-f-]{36}$'
  AND source_snapshot->>'boardId' ~ '^[0-9a-f-]{36}$'
  AND source_snapshot->>'cardId' ~ '^[0-9a-f-]{36}$'
  AND source_snapshot->>'revision' ~ '^[1-9][0-9]*$'
  AND source_snapshot ?& ARRAY['schemaVersion','tenantId','boardId','cardId','revision']
)) NOT VALID;
