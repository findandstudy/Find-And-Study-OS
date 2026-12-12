CREATE TABLE "application_passport_renewals" (
  "application_id" integer PRIMARY KEY REFERENCES "applications"("id") ON DELETE CASCADE,
  "task_id" integer REFERENCES "tasks"("id") ON DELETE SET NULL,
  "reason" text NOT NULL CHECK ("reason" IN ('expired', 'needs_review')),
  "resume_stage" text NOT NULL,
  "channel_consent" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "request_key_hash" text UNIQUE CHECK ("request_key_hash" ~ '^[a-f0-9]{64}$'),
  "request_body_hash" text CHECK ("request_body_hash" ~ '^[a-f0-9]{64}$'),
  "replacement_document_id" integer REFERENCES "documents"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "resolved_at" timestamptz
);
--> statement-breakpoint
CREATE TABLE "application_passport_renewal_deliveries" (
  "application_id" integer NOT NULL REFERENCES "application_passport_renewals"("application_id") ON DELETE CASCADE,
  "channel" text NOT NULL CHECK ("channel" IN ('email', 'whatsapp')),
  "state" text NOT NULL DEFAULT 'queued' CHECK ("state" IN ('queued', 'attempting', 'accepted', 'review')),
  "operation_id" uuid NOT NULL UNIQUE,
  "provider_receipt" text,
  PRIMARY KEY ("application_id", "channel")
);
