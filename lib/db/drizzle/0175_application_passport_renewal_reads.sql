CREATE TABLE "application_passport_renewal_reads" (
  "document_id" integer PRIMARY KEY REFERENCES "documents"("id") ON DELETE CASCADE,
  "application_id" integer NOT NULL REFERENCES "application_passport_renewals"("application_id") ON DELETE CASCADE,
  "policy_hash" text NOT NULL CHECK ("policy_hash" ~ '^[a-f0-9]{64}$'),
  "state" text NOT NULL DEFAULT 'queued' CHECK ("state" IN ('queued', 'reading', 'ready', 'manual')),
  "suggestion" jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "started_at" timestamptz,
  CHECK (("state" = 'ready') = ("suggestion" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX "application_passport_renewal_reads_queue_idx"
  ON "application_passport_renewal_reads" ("created_at", "document_id") WHERE "state" = 'queued';
