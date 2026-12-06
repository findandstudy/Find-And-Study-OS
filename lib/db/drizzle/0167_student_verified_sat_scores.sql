CREATE TABLE "student_verified_sat_scores" (
  "student_id" integer PRIMARY KEY REFERENCES "students"("id") ON DELETE CASCADE,
  "document_id" integer REFERENCES "documents"("id") ON DELETE SET NULL,
  "document_version" text NOT NULL,
  "total" integer NOT NULL CHECK ("total" BETWEEN 400 AND 1600 AND "total" % 10 = 0),
  "verified_by" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "verified_at" timestamptz NOT NULL,
  "revoked_at" timestamptz
);
