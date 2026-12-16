ALTER TABLE social_content_briefs ADD COLUMN previous_versions jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint
ALTER TABLE social_creative_requests ADD COLUMN source_version bigint CHECK (source_version > 0);
--> statement-breakpoint
CREATE FUNCTION social_capture_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.previous_versions IS DISTINCT FROM OLD.previous_versions THEN
   RAISE EXCEPTION 'immutable social revision history' USING ERRCODE='23514';
 END IF;
 IF OLD.version IS DISTINCT FROM NEW.version OR OLD.caption IS DISTINCT FROM NEW.caption OR OLD.media_refs IS DISTINCT FROM NEW.media_refs THEN
   IF OLD.status NOT IN ('DRAFT','REJECTED') OR NEW.status <> 'DRAFT' OR NEW.version <> OLD.version+1 THEN
     RAISE EXCEPTION 'invalid social revision' USING ERRCODE='23514';
   END IF;
   NEW.previous_versions := OLD.previous_versions || jsonb_build_array(jsonb_build_object('version',OLD.version::text,'caption',OLD.caption,'media',OLD.media_refs,'updatedAt',OLD.updated_at));
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER social_capture_revision BEFORE UPDATE ON social_content_briefs FOR EACH ROW EXECUTE FUNCTION social_capture_revision();
