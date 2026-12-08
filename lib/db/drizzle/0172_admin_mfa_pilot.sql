CREATE TABLE "admin_mfa_credentials" (
  "user_id" integer PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE,
  "version" uuid NOT NULL,
  "secret_encrypted" text NOT NULL,
  "last_totp_counter" bigint NOT NULL CHECK ("last_totp_counter" >= 0),
  "recovery_hashes" jsonb NOT NULL CHECK (jsonb_typeof("recovery_hashes") = 'array' AND jsonb_array_length("recovery_hashes") <= 10),
  "verified_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "admin_mfa_challenges" (
  "user_id" integer PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE,
  "token_hash" text NOT NULL UNIQUE,
  "password_fingerprint" text NOT NULL,
  "credential_version" uuid,
  "setup_secret_encrypted" text,
  "expires_at" timestamptz NOT NULL,
  CONSTRAINT "admin_mfa_challenge_purpose" CHECK (num_nonnulls("credential_version", "setup_secret_encrypted") = 1)
);
