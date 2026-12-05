-- Additive, append-only student expressions of interest. No admission,
-- application/finance mutation, provider send, permission or backfill.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE UNIQUE INDEX application_eligibility_receipts_subject_uidx
  ON application_eligibility_receipts(id,application_id,student_id);
CREATE TABLE application_alternative_decisions (
  id serial PRIMARY KEY,
  offer_id integer NOT NULL,
  application_id integer NOT NULL,
  student_id integer NOT NULL,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  request_key uuid NOT NULL,
  decision text NOT NULL CHECK(decision IN ('interested','request_adviser','not_interested')),
  program_id integer REFERENCES programs(id) ON DELETE RESTRICT,
  offer_hash text NOT NULL CHECK(offer_hash ~ '^[0-9a-f]{64}$'),
  authorization_effect text NOT NULL DEFAULT 'NONE' CHECK(authorization_effect = 'NONE'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT application_alternative_decisions_subject_fk FOREIGN KEY(offer_id,application_id,student_id)
    REFERENCES application_eligibility_receipts(id,application_id,student_id) ON DELETE RESTRICT,
  CONSTRAINT application_alternative_decisions_choice_chk CHECK
    ((decision = 'interested' AND program_id IS NOT NULL) OR (decision <> 'interested' AND program_id IS NULL)),
  CONSTRAINT application_alternative_decisions_request_uidx UNIQUE(user_id,request_key)
);
CREATE INDEX application_alternative_decisions_offer_idx ON application_alternative_decisions(offer_id,id);
CREATE FUNCTION guard_application_alternative_decision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE offer application_eligibility_receipts%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Alternative decision is immutable'; END IF;
  SELECT * INTO offer FROM application_eligibility_receipts WHERE id=NEW.offer_id FOR SHARE;
  IF offer.purpose <> 'alternative_offer' OR offer.content_hash <> NEW.offer_hash
    OR NOT EXISTS (SELECT 1 FROM students WHERE id=NEW.student_id AND user_id=NEW.user_id AND deleted_at IS NULL)
    OR NOT EXISTS (SELECT 1 FROM users WHERE id=NEW.user_id AND role='student' AND is_active AND deleted_at IS NULL)
  THEN RAISE EXCEPTION 'Alternative decision subject mismatch'; END IF;
  IF NEW.decision='interested' AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(offer.snapshot->'alternativeOffer'->'alternatives') item
    WHERE item->'program'->>'id'=NEW.program_id::text
  ) THEN RAISE EXCEPTION 'Alternative choice is outside frozen offer'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER application_alternative_decision_guard BEFORE INSERT OR UPDATE OR DELETE
  ON application_alternative_decisions FOR EACH ROW EXECUTE FUNCTION guard_application_alternative_decision();
