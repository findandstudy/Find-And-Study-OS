-- Additive, no backfill and no provider/worker activation.
CREATE TABLE legacy_notification_outbox (
  id uuid PRIMARY KEY,
  kind text NOT NULL DEFAULT 'notification' CHECK (kind IN ('notification','application_reconcile','student_reconcile','document_reconcile')),
  actor_user_id integer REFERENCES users(id) ON DELETE SET NULL,
  actor_role text NOT NULL,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object' AND octet_length(payload::text) <= 65536),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','dead','review','cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 8),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claim_token uuid,
  lease_until timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CHECK ((status='running' AND claim_token IS NOT NULL AND lease_until IS NOT NULL) OR (status<>'running' AND claim_token IS NULL AND lease_until IS NULL))
);
CREATE INDEX legacy_notification_outbox_claim_idx ON legacy_notification_outbox(status,next_attempt_at,created_at);
CREATE TABLE legacy_notification_delivery_claims (
  outbox_id uuid NOT NULL REFERENCES legacy_notification_outbox(id) ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('email','whatsapp')),
  state text NOT NULL DEFAULT 'attempting' CHECK (state IN ('attempting','settled','review')),
  outcome text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(outbox_id,user_id,channel)
);
CREATE UNIQUE INDEX notifications_legacy_outbox_recipient_uidx
  ON notifications ((data->>'legacyOutboxId'),user_id)
  WHERE data ? 'legacyOutboxId';

CREATE INDEX legacy_notification_outbox_actor_idx ON legacy_notification_outbox(actor_user_id);
CREATE INDEX legacy_notification_delivery_claims_user_idx ON legacy_notification_delivery_claims(user_id);
