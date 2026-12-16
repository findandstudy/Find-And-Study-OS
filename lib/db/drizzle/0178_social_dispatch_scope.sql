ALTER TABLE social_publication_intents
 ADD COLUMN channel text,
 ADD COLUMN time_zone text NOT NULL DEFAULT 'UTC',
 ADD COLUMN caption_override text CHECK(length(caption_override) BETWEEN 1 AND 10000),
 ADD COLUMN brief_version bigint,
 ADD COLUMN target_hash text CHECK(target_hash ~ '^[0-9a-f]{64}$'),
 ADD COLUMN tracking_key text UNIQUE CHECK(tracking_key ~ '^fas_[0-9a-f]{32}$'),
 ADD COLUMN reconciliation jsonb;
--> statement-breakpoint
-- Pre-existing intents retain their provider key and legacy tracking. No retroactive attribution.
CREATE UNIQUE INDEX social_dispatch_unique_slot ON social_publication_intents
 (tenant_id,organization_id,account_id,brief_id,scheduled_for)
 WHERE channel IS NOT NULL AND status NOT IN ('REJECTED','CANCELED');
--> statement-breakpoint
CREATE INDEX social_calendar_time ON social_publication_intents(tenant_id,organization_id,scheduled_for,id);
--> statement-breakpoint
CREATE FUNCTION freeze_social_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (OLD.channel,OLD.time_zone,OLD.caption_override,OLD.brief_version,OLD.target_hash,OLD.tracking_key)
    IS DISTINCT FROM (NEW.channel,NEW.time_zone,NEW.caption_override,NEW.brief_version,NEW.target_hash,NEW.tracking_key) THEN
    RAISE EXCEPTION 'immutable social publication destination' USING ERRCODE='23514';
 END IF;
 IF OLD.reconciliation IS DISTINCT FROM NEW.reconciliation
    AND (OLD.status <> 'DEAD_LETTER' OR OLD.reconciliation IS NOT NULL) THEN
    RAISE EXCEPTION 'immutable social delivery evidence' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER freeze_social_dispatch BEFORE UPDATE ON social_publication_intents FOR EACH ROW EXECUTE FUNCTION freeze_social_dispatch();
