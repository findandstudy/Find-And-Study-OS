-- Additive, empty receipt storage only. No historical adoption or backfill.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE TABLE application_creation_requests (
  id serial PRIMARY KEY,
  actor_user_id integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  receipt_version integer NOT NULL DEFAULT 1,
  key_hash text NOT NULL,
  request_hash text NOT NULL,
  student_id integer NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  application_id integer NOT NULL REFERENCES applications(id) ON DELETE RESTRICT,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT application_creation_requests_version_chk CHECK (receipt_version = 1),
  CONSTRAINT application_creation_requests_key_hash_chk CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT application_creation_requests_request_hash_chk CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT application_creation_requests_response_chk CHECK (jsonb_typeof(response) = 'object' AND octet_length(response::text) <= 131072)
);
CREATE UNIQUE INDEX application_creation_requests_actor_key_uidx ON application_creation_requests(actor_user_id,key_hash);
CREATE UNIQUE INDEX application_creation_requests_application_uidx ON application_creation_requests(application_id);
CREATE INDEX application_creation_requests_student_idx ON application_creation_requests(student_id);
CREATE FUNCTION guard_application_creation_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Application creation receipt is immutable';
END $$;
CREATE TRIGGER application_creation_receipt_immutable BEFORE UPDATE OR DELETE ON application_creation_requests
  FOR EACH ROW EXECUTE FUNCTION guard_application_creation_receipt();
