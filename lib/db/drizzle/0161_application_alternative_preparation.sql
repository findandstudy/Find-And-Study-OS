-- Providerless drafts for NEW review intents only. No history backfill,
-- recipient, grant, publication, messaging or institution submission.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE TABLE application_alternative_preparations (
  receipt_id integer PRIMARY KEY,
  application_id integer NOT NULL UNIQUE,
  student_id integer NOT NULL,
  program_id integer NOT NULL REFERENCES programs(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','ready','empty','limited','cancelled','dead')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 6),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  content_hash text,
  snapshot jsonb,
  reason text CHECK(reason IN ('prepared','no_alternatives','search_limit','case_changed','retryable_failure','retry_exhausted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  FOREIGN KEY(receipt_id,application_id,student_id) REFERENCES application_eligibility_receipts(id,application_id,student_id) ON DELETE RESTRICT,
  CHECK(content_hash IS NULL OR content_hash ~ '^[0-9a-f]{64}$'),
  CHECK(snapshot IS NULL OR (jsonb_typeof(snapshot)='object' AND octet_length(snapshot::text)<=131072
    AND coalesce(snapshot->>'authorizationEffect','')='NONE' AND coalesce(snapshot->'alternativeOffer'->>'communicationAuthorized','')='false')),
  CHECK((status IN ('ready','empty','limited')) = (snapshot IS NOT NULL AND content_hash IS NOT NULL)),
  CHECK((status='queued') = (completed_at IS NULL))
);
CREATE INDEX application_alternative_preparations_due_idx ON application_alternative_preparations(next_attempt_at,receipt_id) WHERE status='queued';
CREATE FUNCTION enqueue_application_alternative_preparation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.purpose='creation' AND NEW.decision='review_required' THEN
    INSERT INTO application_alternative_preparations(receipt_id,application_id,student_id,program_id)
      SELECT NEW.id,a.id,a.student_id,a.program_id FROM applications a
      WHERE a.id=NEW.application_id AND a.student_id=NEW.student_id AND a.program_id IS NOT NULL
        AND a.deleted_at IS NULL AND a.stage='eligibility_review' AND NEW.snapshot->'program'->>'id'=a.program_id::text
      ON CONFLICT(application_id) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER application_alternative_preparation_intent AFTER INSERT ON application_eligibility_receipts
  FOR EACH ROW EXECUTE FUNCTION enqueue_application_alternative_preparation();
CREATE FUNCTION guard_application_alternative_preparation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Alternative preparation history is retained'; END IF;
  IF OLD.status<>'queued' OR (NEW.receipt_id,NEW.application_id,NEW.student_id,NEW.program_id,NEW.created_at)
    IS DISTINCT FROM (OLD.receipt_id,OLD.application_id,OLD.student_id,OLD.program_id,OLD.created_at)
    OR NEW.attempts<OLD.attempts THEN RAISE EXCEPTION 'Alternative preparation identity or terminal result is immutable'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER application_alternative_preparation_guard BEFORE UPDATE OR DELETE ON application_alternative_preparations
  FOR EACH ROW EXECUTE FUNCTION guard_application_alternative_preparation();
