ALTER TABLE website_navigation_items ADD COLUMN localizations jsonb NOT NULL DEFAULT '{}'::jsonb;
--> statement-breakpoint
INSERT INTO website_navigation_menus (name, slug, location)
VALUES ('Header Main Menu', 'header-main', 'header') ON CONFLICT (slug) DO NOTHING;
--> statement-breakpoint
WITH empty_header AS (
  SELECT id FROM website_navigation_menus m WHERE m.slug = 'header-main' AND m.location = 'header'
    AND NOT EXISTS (SELECT 1 FROM website_navigation_items i WHERE i.menu_id = m.id)
), defaults(label, url, sort_order) AS (
  VALUES ('Home','/',10), ('About Us','/about',20), ('Countries','/countries',30),
         ('Programs','/programs',40), ('Blog','/blog',50), ('Services','/services',60), ('Contact','/contact',70)
), seeded AS (
  INSERT INTO website_navigation_items (menu_id, label, url, sort_order)
  SELECT id, label, url, sort_order FROM empty_header CROSS JOIN defaults RETURNING id, menu_id, url
), children(label, url, sort_order) AS (
  VALUES ('Airport Transfer','/airport-transfer',10), ('Health Insurance','/health-insurance',20),
         ('SIM Card','/sim-card',30), ('Accommodation','/student-accommodation',40),
         ('Translation & Notary','/translation-notary',50), ('Student Service Packages','/packages',60)
)
INSERT INTO website_navigation_items (menu_id, parent_id, label, url, sort_order)
SELECT menu_id, id, label, children.url, sort_order FROM seeded CROSS JOIN children WHERE seeded.url='/services';
