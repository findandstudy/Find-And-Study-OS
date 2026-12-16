ALTER TABLE social_content_briefs ADD COLUMN channel_copy jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(channel_copy)='object');
--> statement-breakpoint
CREATE FUNCTION freeze_social_channel_copy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.channel_copy IS DISTINCT FROM NEW.channel_copy THEN
   RAISE EXCEPTION 'immutable channel copy' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER freeze_social_channel_copy BEFORE UPDATE OF channel_copy ON social_content_briefs FOR EACH ROW EXECUTE FUNCTION freeze_social_channel_copy();
