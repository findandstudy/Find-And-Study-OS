import { bigint, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

export const adminMfaCredentialsTable = pgTable("admin_mfa_credentials", {
  userId: integer("user_id").primaryKey().references(() => usersTable.id, { onDelete: "cascade" }),
  version: uuid("version").notNull(),
  secretEncrypted: text("secret_encrypted").notNull(),
  lastTotpCounter: bigint("last_totp_counter", { mode: "number" }).notNull(),
  recoveryHashes: jsonb("recovery_hashes").$type<string[]>().notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull().defaultNow(),
});

export const adminMfaChallengesTable = pgTable("admin_mfa_challenges", {
  userId: integer("user_id").primaryKey().references(() => usersTable.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  passwordFingerprint: text("password_fingerprint").notNull(),
  credentialVersion: uuid("credential_version"),
  setupSecretEncrypted: text("setup_secret_encrypted"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
