ALTER TABLE website_blog_categories ADD COLUMN IF NOT EXISTS parent_id integer;
ALTER TABLE website_blog_categories
  ADD CONSTRAINT website_blog_categories_parent_fk
  FOREIGN KEY (parent_id) REFERENCES website_blog_categories(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS website_blog_categories_parent_idx ON website_blog_categories(parent_id);

CREATE OR REPLACE FUNCTION guard_blog_category_tree() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('website_blog_categories_hierarchy'));
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM website_blog_posts WHERE category_id = OLD.id) THEN
      RAISE EXCEPTION 'category_in_use' USING ERRCODE = '23503';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.parent_id = NEW.id OR EXISTS (
    WITH RECURSIVE parents AS (
      SELECT id, parent_id, ARRAY[id] AS visited FROM website_blog_categories WHERE id = NEW.parent_id
      UNION ALL
      SELECT c.id, c.parent_id, p.visited || c.id
      FROM website_blog_categories c JOIN parents p ON c.id = p.parent_id
      WHERE NOT c.id = ANY(p.visited)
    )
    SELECT 1 FROM parents WHERE id = NEW.id
  ) THEN
    RAISE EXCEPTION 'category_cycle' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER website_blog_category_tree_guard
BEFORE INSERT OR UPDATE OR DELETE ON website_blog_categories
FOR EACH ROW EXECUTE FUNCTION guard_blog_category_tree();
