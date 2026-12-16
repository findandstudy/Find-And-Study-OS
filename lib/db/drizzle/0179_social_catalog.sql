ALTER TABLE social_content_briefs
 ADD COLUMN destination_id integer REFERENCES countries(id) ON DELETE RESTRICT,
 ADD COLUMN university_id integer REFERENCES universities(id) ON DELETE RESTRICT,
 ADD COLUMN program_id integer REFERENCES programs(id) ON DELETE RESTRICT,
 ADD COLUMN heygen_plan jsonb,
 ADD CONSTRAINT social_catalog_hierarchy CHECK ((program_id IS NULL OR university_id IS NOT NULL)
     AND (university_id IS NULL OR destination_id IS NOT NULL)),
 ADD CONSTRAINT social_video_plan_kind CHECK (heygen_plan IS NULL OR
     (content_kind IN ('REEL','VIDEO') AND jsonb_typeof(heygen_plan)='object'));
--> statement-breakpoint
CREATE INDEX social_catalog_filter ON social_content_briefs(tenant_id,organization_id,destination_id,university_id,program_id);
--> statement-breakpoint
CREATE FUNCTION guard_social_catalog() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.status NOT IN ('DRAFT','REJECTED') AND
    (OLD.destination_id,OLD.university_id,OLD.program_id,OLD.heygen_plan) IS DISTINCT FROM
    (NEW.destination_id,NEW.university_id,NEW.program_id,NEW.heygen_plan) THEN
   RAISE EXCEPTION 'approved social plan is immutable' USING ERRCODE='23514';
 END IF;
 IF NEW.destination_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM countries c LEFT JOIN universities u ON u.id=NEW.university_id AND u.country=c.name AND u.is_active
   LEFT JOIN programs p ON p.id=NEW.program_id AND p.university_id=u.id AND p.is_active
   WHERE c.id=NEW.destination_id AND c.is_active AND (NEW.university_id IS NULL OR u.id IS NOT NULL)
     AND (NEW.program_id IS NULL OR p.id IS NOT NULL)
 ) THEN RAISE EXCEPTION 'invalid social catalogue association' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER guard_social_catalog BEFORE INSERT OR UPDATE OF destination_id,university_id,program_id,heygen_plan ON social_content_briefs
 FOR EACH ROW EXECUTE FUNCTION guard_social_catalog();
