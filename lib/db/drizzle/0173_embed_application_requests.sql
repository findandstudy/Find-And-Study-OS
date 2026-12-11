CREATE TABLE "embed_application_requests" (
  "key_hash" text PRIMARY KEY CHECK ("key_hash" ~ '^[a-f0-9]{64}$'),
  "submission_id" integer NOT NULL UNIQUE REFERENCES "embed_submissions"("id") ON DELETE CASCADE,
  "request_hash" text CHECK ("request_hash" ~ '^[a-f0-9]{64}$'),
  "response" jsonb CHECK (jsonb_typeof("response") = 'object'),
  CONSTRAINT "embed_application_request_receipt_pair" CHECK (num_nonnulls("request_hash", "response") IN (0, 2))
);
