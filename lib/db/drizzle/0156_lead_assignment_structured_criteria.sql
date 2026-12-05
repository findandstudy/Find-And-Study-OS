-- Additive only: NULL criteria retains the complete legacy matching behavior.
ALTER TABLE lead_assignment_rules ADD COLUMN criteria jsonb;
--> statement-breakpoint
ALTER TABLE leads ADD COLUMN residence_city text, ADD COLUMN target_city text;
--> statement-breakpoint
ALTER TABLE lead_assignment_rules ADD CONSTRAINT lead_assignment_criteria_shape
  CHECK (criteria IS NULL OR (jsonb_typeof(criteria) = 'object' AND criteria->>'version' = '2'
    AND jsonb_typeof(criteria->'filters') = 'object'));
