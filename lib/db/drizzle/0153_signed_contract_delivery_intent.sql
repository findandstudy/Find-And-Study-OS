-- Additive only. No historical enrollment, queue backfill or external delivery.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
ALTER TABLE signed_contracts ADD COLUMN delivery_intent_version integer;
ALTER TABLE signed_contracts ADD COLUMN delivery_requested_at timestamptz;
ALTER TABLE signed_contracts ADD CONSTRAINT signed_contract_delivery_intent_pair
  CHECK ((delivery_intent_version IS NULL AND delivery_requested_at IS NULL)
    OR (delivery_intent_version IS NOT NULL AND delivery_intent_version = 1
      AND delivery_requested_at IS NOT NULL AND delivery_requested_at = signed_at));
CREATE INDEX signed_contract_delivery_intent_pending_idx
  ON signed_contracts(delivery_requested_at,id)
  WHERE delivery_intent_version = 1 AND emailed_at IS NULL;
CREATE FUNCTION guard_signed_contract_delivery_intent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.delivery_intent_version,NEW.delivery_requested_at)
    IS DISTINCT FROM (OLD.delivery_intent_version,OLD.delivery_requested_at) THEN
    RAISE EXCEPTION 'Contract delivery intent is immutable; historical enrollment requires separate adoption';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER signed_contract_delivery_intent_guard BEFORE UPDATE ON signed_contracts
  FOR EACH ROW EXECUTE FUNCTION guard_signed_contract_delivery_intent();
