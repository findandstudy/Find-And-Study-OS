CREATE TABLE "embed_attribution_receipts" (
  "id" serial PRIMARY KEY,
  "lead_id" integer REFERENCES "leads"("id") ON DELETE CASCADE,
  "application_id" integer REFERENCES "applications"("id") ON DELETE CASCADE,
  "widget_slug" text NOT NULL,
  "site_origin" text NOT NULL,
  "landing_page" text NOT NULL,
  "referrer_origin" text,
  "utm_source" text,
  "utm_medium" text,
  "utm_campaign" text,
  "form_language" text,
  "captured_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "embed_attribution_receipts_lead_id_unique" UNIQUE ("lead_id"),
  CONSTRAINT "embed_attribution_receipts_application_id_unique" UNIQUE ("application_id"),
  CONSTRAINT "embed_attribution_single_record" CHECK (num_nonnulls("lead_id", "application_id") = 1)
);
