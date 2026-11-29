-- Staging-only synthetic workflow. No foreign keys to real applicants, no send queue.
CREATE TABLE visa_preparation.workflow_states (
  tenant_id uuid PRIMARY KEY,
  revision integer NOT NULL CHECK (revision > 0),
  document jsonb NOT NULL CHECK (jsonb_typeof(document)='object' AND document->>'schemaVersion'='1'
    AND octet_length(document::text)<=4194304)
);
CREATE TABLE visa_preparation.workflow_receipts (
  tenant_id uuid NOT NULL REFERENCES visa_preparation.workflow_states(tenant_id),
  revision integer NOT NULL,
  actor_id integer NOT NULL,
  operation text NOT NULL CHECK (operation IN ('rules','activation','consent','submission','document','report','revocation','mock_delivery','ai_help')),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,revision)
);
CREATE TABLE visa_preparation.report_artifacts (
  tenant_id uuid NOT NULL REFERENCES visa_preparation.workflow_states(tenant_id),
  case_code text NOT NULL CHECK (case_code ~ '^TEST-[A-Z0-9][A-Z0-9_-]{0,60}$'),
  report_id uuid NOT NULL,
  locale text NOT NULL CHECK (locale ~ '^[a-z]{2}$'),
  snapshot_hash text NOT NULL CHECK (snapshot_hash ~ '^[a-f0-9]{64}$'),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 8 AND 2097152),
  created_by integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, report_id, locale)
);
DO $$ DECLARE item text; BEGIN
  FOREACH item IN ARRAY ARRAY['workflow_states','workflow_receipts','report_artifacts'] LOOP
    EXECUTE format('ALTER TABLE visa_preparation.%I ENABLE ROW LEVEL SECURITY',item);
    EXECUTE format('ALTER TABLE visa_preparation.%I FORCE ROW LEVEL SECURITY',item);
    EXECUTE format('CREATE POLICY visa_tenant ON visa_preparation.%I USING (tenant_id::text=current_setting(''app.visa_preparation_tenant'',true)) WITH CHECK (tenant_id::text=current_setting(''app.visa_preparation_tenant'',true))',item);
  END LOOP;
END $$;
CREATE FUNCTION visa_preparation.deny_workflow_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Immutable visa preparation artifact'; END $$;
CREATE TRIGGER visa_receipt_immutable BEFORE UPDATE OR DELETE ON visa_preparation.workflow_receipts
  FOR EACH ROW EXECUTE FUNCTION visa_preparation.deny_workflow_history_mutation();
CREATE TRIGGER visa_artifact_immutable BEFORE UPDATE OR DELETE ON visa_preparation.report_artifacts
  FOR EACH ROW EXECUTE FUNCTION visa_preparation.deny_workflow_history_mutation();
GRANT SELECT,INSERT,UPDATE ON visa_preparation.workflow_states TO fas_app;
GRANT SELECT,INSERT ON visa_preparation.workflow_receipts,visa_preparation.report_artifacts TO fas_app;
