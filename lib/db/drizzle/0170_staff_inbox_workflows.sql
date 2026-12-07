SET LOCAL lock_timeout = '3s';

CREATE INDEX messages_staff_inbox_inbound_recent_idx ON messages (created_at, id)
  WHERE direction = 'inbound';

CREATE TABLE inbox_staff_urgency_reviews (
  message_id integer PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  outcome text NOT NULL DEFAULT 'processing' CHECK (outcome IN ('processing', 'classified', 'unavailable')),
  category text CHECK (category IN ('payment', 'visa_deadline', 'complaint', 'cancellation')),
  priority integer NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 2),
  dismissed_by integer REFERENCES users(id) ON DELETE SET NULL,
  dismissed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((category IS NULL) = (priority = 0))
);

CREATE TABLE inbox_staff_digest_runs (
  user_id integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  local_day date NOT NULL,
  status text NOT NULL CHECK (status IN ('claimed', 'simulated', 'queued', 'sent', 'unavailable')),
  summary jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, local_day)
);

CREATE TABLE student_merge_reviews (
  id uuid PRIMARY KEY,
  source_id integer NOT NULL,
  target_id integer NOT NULL,
  requested_by integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_by integer REFERENCES users(id) ON DELETE RESTRICT,
  reverted_by integer REFERENCES users(id) ON DELETE RESTRICT,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'applied', 'reverted')),
  plan_hash char(64) NOT NULL CHECK (plan_hash ~ '^[0-9a-f]{64}$'),
  plan jsonb NOT NULL,
  applied_links jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  applied_at timestamptz,
  reverted_at timestamptz,
  CHECK (source_id <> target_id),
  CHECK (approved_by IS NULL OR approved_by <> requested_by)
);
CREATE INDEX student_merge_reviews_recent_idx ON student_merge_reviews (created_at DESC);
CREATE INDEX student_merge_reviews_source_idx ON student_merge_reviews (source_id, state);
CREATE INDEX student_merge_reviews_target_idx ON student_merge_reviews (target_id, state);
