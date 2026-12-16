-- Keep every old brief key valid. New keys are registered on delivery, never on draft creation.
ALTER TABLE social_ad_campaigns ADD COLUMN tracking_key text UNIQUE
 CHECK (tracking_key='fas_'||replace(id::text,'-',''));
--> statement-breakpoint
CREATE TRIGGER protect_ad_tracking BEFORE UPDATE OF tracking_key ON social_ad_campaigns
 FOR EACH ROW EXECUTE FUNCTION protect_social_brief_tracking_key();
--> statement-breakpoint
CREATE TABLE social_source_keys (
 tracking_key text PRIMARY KEY CHECK (tracking_key ~ '^fas_[0-9a-f]{32}$'),
 tenant_id uuid NOT NULL, organization_id uuid NOT NULL, brief_id uuid NOT NULL,
 FOREIGN KEY (tenant_id,brief_id) REFERENCES social_content_briefs(tenant_id,id),
 FOREIGN KEY (tenant_id,organization_id) REFERENCES organizations(tenant_id,id)
);
ALTER TABLE social_source_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_source_keys FORCE ROW LEVEL SECURITY;
REVOKE ALL ON social_source_keys FROM PUBLIC;
CREATE POLICY resolve_source ON social_source_keys FOR SELECT USING (pg_trigger_depth()>0);
CREATE POLICY register_source ON social_source_keys FOR INSERT WITH CHECK (pg_trigger_depth()>0);
--> statement-breakpoint
CREATE FUNCTION social_bind_delivered_source() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.tracking_key IS NULL THEN RETURN NEW; END IF;
 IF NEW.tracking_key <> 'fas_'||replace(NEW.id::text,'-','')
   OR NOT EXISTS (SELECT 1 FROM public.social_content_briefs b WHERE b.tenant_id=NEW.tenant_id
    AND b.organization_id=NEW.organization_id AND b.id=NEW.brief_id)
   OR EXISTS (SELECT 1 FROM public.social_content_briefs b WHERE b.tracking_key=NEW.tracking_key)
 THEN RAISE EXCEPTION 'invalid social tracking source'; END IF;
 INSERT INTO public.social_source_keys(tenant_id,organization_id,brief_id,tracking_key)
 VALUES (NEW.tenant_id,NEW.organization_id,NEW.brief_id,NEW.tracking_key);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION social_bind_delivered_source() FROM PUBLIC;
CREATE TRIGGER social_track_publication AFTER UPDATE OF status ON social_publication_intents
 FOR EACH ROW WHEN (NEW.status='PUBLISHED' AND OLD.status IS DISTINCT FROM 'PUBLISHED')
 EXECUTE FUNCTION social_bind_delivered_source();
CREATE TRIGGER social_track_campaign AFTER UPDATE OF provider_campaign_ref_hash ON social_ad_campaigns
 FOR EACH ROW WHEN (NEW.provider_campaign_ref_hash IS NOT NULL AND OLD.provider_campaign_ref_hash IS NULL)
 EXECUTE FUNCTION social_bind_delivered_source();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "sync_social_attribution_from_lead"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  brief_row record;
  attributed_row record;
BEGIN
  -- Once a lead has a first-touch owner, later UTM edits may refresh its CRM
  -- outcome but can never move it to another brief, organization, or tenant.
  SELECT "tenant_id", "organization_id", "brief_id", "lead_id"
    INTO attributed_row
  FROM public."social_attributed_leads"
  WHERE "lead_id" = NEW."id"
  LIMIT 1;

  IF FOUND THEN
    UPDATE public."social_attributed_leads"
    SET "lead_status" = NEW."status",
        "converted_student_id" = NEW."converted_student_id",
        "lead_deleted_at" = NEW."deleted_at",
        "last_observed_at" = now()
    WHERE "tenant_id" = attributed_row."tenant_id"
      AND "lead_id" = NEW."id";
  ELSE
  IF NEW."utm_content" IS NULL
     OR NEW."utm_content" !~ '^fas_[0-9a-f]{32}$' THEN
    RETURN NEW;
  END IF;

  SELECT "tenant_id", "organization_id", "id", "tracking_key"
    INTO brief_row
  FROM public."social_content_briefs"
  WHERE "tracking_key" = NEW."utm_content"
  UNION ALL
  SELECT tenant_id,organization_id,brief_id AS id,tracking_key
    FROM public.social_source_keys WHERE tracking_key=NEW.utm_content;
  IF NOT FOUND THEN RETURN NEW; END IF;

  INSERT INTO public."social_attributed_leads"
    ("tenant_id", "organization_id", "brief_id", "tracking_key", "lead_id",
     "lead_status", "converted_student_id", "lead_deleted_at", "first_touch_at",
     "last_observed_at")
  VALUES
    (brief_row."tenant_id", brief_row."organization_id", brief_row."id",
     brief_row."tracking_key", NEW."id", NEW."status", NEW."converted_student_id",
     NEW."deleted_at", NEW."created_at", now())
  ON CONFLICT ("lead_id") DO UPDATE SET
    "lead_status" = EXCLUDED."lead_status",
    "converted_student_id" = EXCLUDED."converted_student_id",
    "lead_deleted_at" = EXCLUDED."lead_deleted_at",
    "last_observed_at" = now()
  RETURNING "tenant_id", "organization_id", "brief_id", "lead_id"
    INTO attributed_row;
  END IF;

  INSERT INTO public."social_attributed_applications"
    ("tenant_id", "organization_id", "brief_id", "lead_id", "application_id",
     "application_stage", "application_deleted_at", "application_created_at",
     "last_observed_at")
  SELECT attributed_row."tenant_id", attributed_row."organization_id",
         attributed_row."brief_id", attributed_row."lead_id", app."id",
         app."stage", app."deleted_at", app."created_at", now()
  FROM public."applications" app
  WHERE app."lead_id" = NEW."id"
  ON CONFLICT ("application_id") DO UPDATE SET
    "application_stage" = EXCLUDED."application_stage",
    "application_deleted_at" = EXCLUDED."application_deleted_at",
    "last_observed_at" = now();

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE INDEX social_source_cohort ON social_attributed_leads(tenant_id,organization_id,first_touch_at,tracking_key)
 WHERE lead_deleted_at IS NULL;
--> statement-breakpoint
-- One independently checked campaign statement per UTC day. Rejections permit a corrected entry.
CREATE UNIQUE INDEX social_ad_campaign_scope_ref ON social_ad_campaigns(tenant_id,organization_id,id,currency_code,provider_campaign_ref_hash);
CREATE TABLE social_spend_statements (
 id uuid PRIMARY KEY,tenant_id uuid NOT NULL,organization_id uuid NOT NULL,campaign_id uuid NOT NULL,
 day date NOT NULL, currency_code text NOT NULL,amount_minor bigint NOT NULL CHECK(amount_minor BETWEEN 0 AND 9007199254740991),
 provider_campaign_ref_hash text NOT NULL, evidence_sha256 text NOT NULL CHECK(evidence_sha256 ~ '^[0-9a-f]{64}$'),
 created_by integer NOT NULL REFERENCES users(id),created_at timestamptz NOT NULL DEFAULT now(),
 decision text CHECK(decision IN ('APPROVE','REJECT')),reviewed_by integer REFERENCES users(id),reviewed_at timestamptz,
 FOREIGN KEY (tenant_id,organization_id,campaign_id,currency_code,provider_campaign_ref_hash)
   REFERENCES social_ad_campaigns(tenant_id,organization_id,id,currency_code,provider_campaign_ref_hash),
 CHECK((decision IS NULL AND reviewed_by IS NULL AND reviewed_at IS NULL) OR
   (decision IS NOT NULL AND reviewed_by IS NOT NULL AND reviewed_by<>created_by AND reviewed_at IS NOT NULL))
);
CREATE UNIQUE INDEX social_spend_once ON social_spend_statements(tenant_id,organization_id,campaign_id,day) WHERE decision IS DISTINCT FROM 'REJECT';
ALTER TABLE social_spend_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_spend_statements FORCE ROW LEVEL SECURITY;
CREATE POLICY spend_scope ON social_spend_statements USING (
 tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid AND organization_id=nullif(current_setting('app.organization_id',true),'')::uuid);
CREATE FUNCTION guard_social_statement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.decision IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.decision IS NULL AND NEW.decision IS NOT NULL
 AND (to_jsonb(OLD)-'{decision,reviewed_at,reviewed_by}'::text[])=(to_jsonb(NEW)-'{decision,reviewed_at,reviewed_by}'::text[]) THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'immutable social expenditure statement';
END $$;
CREATE TRIGGER social_spend_immutable BEFORE INSERT OR UPDATE OR DELETE ON social_spend_statements
 FOR EACH ROW EXECUTE FUNCTION guard_social_statement();
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='fas_social_executor') THEN
 GRANT SELECT,INSERT,UPDATE(decision,reviewed_by,reviewed_at) ON social_spend_statements TO fas_social_executor;
 END IF;
END $$;
