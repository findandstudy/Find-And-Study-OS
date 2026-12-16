-- Legacy campaigns retain their prior evidence. A plan contains immutable approved copy, SHA-256 asset references and placement, never credentials.
ALTER TABLE social_ad_campaigns ADD COLUMN approved_plan jsonb,
 ADD COLUMN approved_plan_sha256 text,
 ADD CONSTRAINT ad_plan_present CHECK (
  (approved_plan IS NULL AND approved_plan_sha256 IS NULL AND tracking_key IS NULL)
  OR (jsonb_typeof(approved_plan)='object' AND approved_plan IS NOT NULL AND approved_plan_sha256 IS NOT NULL
      AND tracking_key IS NOT NULL AND approved_plan_sha256 ~ '^[a-f0-9]{64}$'
      AND approved_plan->>'status' IS NOT DISTINCT FROM 'PAUSED'));
--> statement-breakpoint
CREATE FUNCTION social_freeze_ad_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (OLD.approved_plan,OLD.approved_plan_sha256) IS DISTINCT FROM (NEW.approved_plan,NEW.approved_plan_sha256)
 THEN RAISE EXCEPTION 'immutable social creative plan'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER social_freeze_ad_plan BEFORE UPDATE ON social_ad_campaigns FOR EACH ROW EXECUTE FUNCTION social_freeze_ad_plan();
--> statement-breakpoint
DROP POLICY spend_scope ON social_spend_statements;
CREATE POLICY spend_read ON social_spend_statements FOR SELECT USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid AND organization_id=nullif(current_setting('app.organization_id',true),'')::uuid);
CREATE POLICY spend_create ON social_spend_statements FOR INSERT WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid AND organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND created_by=nullif(current_setting('app.legacy_user_id',true),'')::integer);
CREATE POLICY spend_review ON social_spend_statements FOR UPDATE USING (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid AND organization_id=nullif(current_setting('app.organization_id',true),'')::uuid)
 WITH CHECK (tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid AND organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND reviewed_by=nullif(current_setting('app.legacy_user_id',true),'')::integer);
