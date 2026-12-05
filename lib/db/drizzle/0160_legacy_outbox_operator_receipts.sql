CREATE TABLE legacy_outbox_operator_receipts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_key uuid NOT NULL,
  actor_user_id integer NOT NULL REFERENCES users(id),
  outbox_id uuid NOT NULL REFERENCES legacy_notification_outbox(id),
  action text NOT NULL CHECK (action IN ('retry','cancel')),
  reason_code text NOT NULL CHECK (reason_code IN ('TRANSIENT_FAILURE_REVIEWED','NO_LONGER_REQUIRED','MANUAL_RECONCILIATION_REQUIRED')),
  expected_hash text NOT NULL CHECK (expected_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(actor_user_id,request_key),
  CHECK ((action='retry' AND reason_code='TRANSIENT_FAILURE_REVIEWED') OR
    (action='cancel' AND reason_code IN ('NO_LONGER_REQUIRED','MANUAL_RECONCILIATION_REQUIRED')))
);
--> statement-breakpoint
CREATE UNIQUE INDEX legacy_outbox_one_manual_retry ON legacy_outbox_operator_receipts(outbox_id) WHERE action='retry';
--> statement-breakpoint
CREATE FUNCTION legacy_outbox_operator_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Outbox operator receipts are immutable'; END $$;
--> statement-breakpoint
CREATE TRIGGER legacy_outbox_operator_immutable BEFORE UPDATE OR DELETE ON legacy_outbox_operator_receipts
FOR EACH ROW EXECUTE FUNCTION legacy_outbox_operator_immutable();
