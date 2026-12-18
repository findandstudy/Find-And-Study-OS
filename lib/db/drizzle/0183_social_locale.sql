-- Existing plans retain their original caption and brief languages.
ALTER TABLE social_publication_intents ADD COLUMN copy_locale text
 CHECK (copy_locale IS NULL OR (copy_locale ~ '^[a-z]{2}(-[A-Z]{2})?$' AND channel IS NOT NULL AND caption_override IS NOT NULL));
--> statement-breakpoint
CREATE FUNCTION guard_social_copy_locale() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
   IF NEW.copy_locale IS DISTINCT FROM OLD.copy_locale THEN
     RAISE EXCEPTION 'immutable publication language' USING ERRCODE='23514';
   END IF;
 ELSIF NEW.copy_locale IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM social_content_briefs b
    WHERE b.tenant_id=NEW.tenant_id AND b.organization_id=NEW.organization_id AND b.id=NEW.brief_id
      AND NEW.copy_locale=ANY(b.locales)
      AND b.channel_copy->>(NEW.channel||':'||NEW.copy_locale)=NEW.caption_override
 ) THEN
   RAISE EXCEPTION 'unmatched publication language' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER guard_social_copy_locale BEFORE INSERT OR UPDATE OF copy_locale ON social_publication_intents
 FOR EACH ROW EXECUTE FUNCTION guard_social_copy_locale();
--> statement-breakpoint
CREATE INDEX social_active_account_time ON social_publication_intents(tenant_id,organization_id,account_id,scheduled_for)
 WHERE status NOT IN ('CANCELED','REJECTED','PUBLISHED');
