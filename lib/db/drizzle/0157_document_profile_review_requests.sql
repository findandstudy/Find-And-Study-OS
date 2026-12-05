-- Request metadata only. No profile, education record, document or provider changes.
CREATE TABLE document_profile_reviews (
  id serial PRIMARY KEY,
  student_id integer NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  document_id integer NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  requested_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz
);
CREATE UNIQUE INDEX document_profile_reviews_document_student_uidx ON document_profile_reviews(student_id,document_id);
CREATE INDEX document_profile_reviews_pending_idx ON document_profile_reviews(student_id,created_at) WHERE approved_at IS NULL;
