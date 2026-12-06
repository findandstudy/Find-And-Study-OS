CREATE TABLE "university_onboarding" (
  "id" serial PRIMARY KEY,
  "university_id" integer NOT NULL REFERENCES "universities"("id") ON DELETE CASCADE,
  "academic_year" integer NOT NULL CHECK ("academic_year" BETWEEN 2000 AND 2200),
  "revision" integer NOT NULL DEFAULT 1 CHECK ("revision" > 0),
  "entries" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "requested_fields" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "token_hash" text UNIQUE,
  "expires_at" timestamptz,
  "submitted_at" timestamptz,
  "published_at" timestamptz,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "university_onboarding_school_year_uq" UNIQUE ("university_id", "academic_year")
);
