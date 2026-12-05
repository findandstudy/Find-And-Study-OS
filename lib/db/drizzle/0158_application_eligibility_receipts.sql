-- Empty additive storage only. No adoption/backfill of previous applications,
-- no provider, finance, profile, permission or communication activation.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE UNIQUE INDEX applications_id_student_eligibility_uidx ON applications(id,student_id);
CREATE TABLE application_eligibility_receipts (
  id serial PRIMARY KEY,
  application_id integer NOT NULL,
  student_id integer NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  created_by integer REFERENCES users(id) ON DELETE RESTRICT,
  schema_version integer NOT NULL DEFAULT 1,
  purpose text NOT NULL,
  source text NOT NULL,
  decision text NOT NULL,
  content_hash text NOT NULL,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT application_eligibility_receipts_subject_fk FOREIGN KEY(application_id,student_id) REFERENCES applications(id,student_id) ON DELETE RESTRICT,
  CONSTRAINT application_eligibility_receipts_version_chk CHECK (schema_version = 1),
  CONSTRAINT application_eligibility_receipts_purpose_chk CHECK (purpose IN ('creation','pre_submit','alternative_offer')),
  CONSTRAINT application_eligibility_receipts_source_chk CHECK (source IN ('course_finder','public_apply','embed','staff_application','portal_worker','manual_review')),
  CONSTRAINT application_eligibility_receipts_decision_chk CHECK (decision IN ('compatible','review_required','nationality_required','nationality_blocked')),
  CONSTRAINT application_eligibility_receipts_hash_chk CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT application_eligibility_receipts_snapshot_chk CHECK (jsonb_typeof(snapshot) = 'object' AND octet_length(snapshot::text) <= 131072 AND coalesce(snapshot->>'authorizationEffect', '') = 'NONE')
);
CREATE UNIQUE INDEX application_eligibility_receipts_fact_uidx ON application_eligibility_receipts(application_id,purpose,content_hash);
CREATE INDEX application_eligibility_receipts_application_idx ON application_eligibility_receipts(application_id,created_at);
CREATE INDEX application_eligibility_receipts_student_idx ON application_eligibility_receipts(student_id);
CREATE FUNCTION guard_application_eligibility_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Application eligibility receipt is immutable';
END $$;
CREATE TRIGGER application_eligibility_receipt_immutable BEFORE UPDATE OR DELETE ON application_eligibility_receipts
  FOR EACH ROW EXECUTE FUNCTION guard_application_eligibility_receipt();
