-- Staging-only visa preparation configuration. No applicant data or outbound jobs.
CREATE SCHEMA IF NOT EXISTS visa_preparation;

CREATE TABLE IF NOT EXISTS visa_preparation.catalogs (
  tenant_id uuid PRIMARY KEY,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object' AND octet_length(document::text) <= 4194304)
);

CREATE TABLE IF NOT EXISTS visa_preparation.source_pdfs (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL,
  source_code text NOT NULL CHECK (source_code ~ '^TEST-[A-Z0-9][A-Z0-9_-]{0,33}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 150),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 8 AND 5242880),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, source_code, sha256)
);

CREATE TABLE IF NOT EXISTS visa_preparation.publication_receipts (
  tenant_id uuid NOT NULL,
  revision integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('routes', 'sources', 'instructions')),
  code text NOT NULL,
  action text NOT NULL CHECK (action IN ('publish', 'archive')),
  actor_id integer NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, revision)
);

DO $$
DECLARE item text;
BEGIN
  FOREACH item IN ARRAY ARRAY['catalogs', 'source_pdfs', 'publication_receipts'] LOOP
    EXECUTE format('ALTER TABLE visa_preparation.%I ENABLE ROW LEVEL SECURITY', item);
    EXECUTE format('ALTER TABLE visa_preparation.%I FORCE ROW LEVEL SECURITY', item);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'visa_preparation' AND tablename = item AND policyname = 'visa_tenant'
    ) THEN
      EXECUTE format(
        'CREATE POLICY visa_tenant ON visa_preparation.%I USING (tenant_id::text = current_setting(''app.visa_preparation_tenant'', true)) WITH CHECK (tenant_id::text = current_setting(''app.visa_preparation_tenant'', true))',
        item
      );
    END IF;
  END LOOP;
END $$;

GRANT USAGE ON SCHEMA visa_preparation TO fas_app;
GRANT SELECT, INSERT, UPDATE ON visa_preparation.catalogs TO fas_app;
GRANT SELECT, INSERT ON visa_preparation.source_pdfs, visa_preparation.publication_receipts TO fas_app;
