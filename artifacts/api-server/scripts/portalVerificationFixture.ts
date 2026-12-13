import assert from "node:assert/strict";
import { encryptString } from "../src/lib/encryption.js";
import {
  applicationsTable,
  db,
  portalAdapterSpecsTable,
  portalCredentialsTable,
  portalSubmissionsTable,
  studentsTable,
} from "@workspace/db";
import {
  loadPortalPartnerVerificationBinding,
  recordPortalPartnerVerificationReceipt,
} from "@workspace/portal-runner";

const TEST_RELEASE_ID = "portal-test-runtime-v1";

/**
 * Verification receipts are intentionally immutable. Tests that create them
 * therefore run only against the repository's disposable PostgreSQL target.
 */
export function assertDisposablePortalVerificationTarget(): void {
  const databaseUrl = new URL(process.env.DATABASE_URL ?? "");
  if (
    process.env.ALLOW_DISPOSABLE_PORTAL_VERIFICATION_TEST !== "true" ||
    databaseUrl.hostname !== "127.0.0.1" ||
    databaseUrl.port !== "5433" ||
    databaseUrl.pathname !== "/fasos_apply_local"
  ) {
    throw new Error(
      "Portal verification fixtures require the explicit disposable 127.0.0.1:5433/fasos_apply_local target",
    );
  }
  process.env.RELEASE_ID = TEST_RELEASE_ID;
}

function strictFixtureSpec(adapterKey: string, universityName: string) {
  return {
    specVersion: 2 as const,
    meta: {
      key: adapterKey,
      name: `${universityName} verification fixture`,
      baseUrl: "https://portal.example.com",
      matches: [universityName.toLocaleLowerCase("en-US")],
      dryRunPolicy: "strict" as const,
    },
    auth: {
      loginUrl: "https://portal.example.com/login",
      loginSteps: [
        { action: "fill" as const, selector: "#username", value: "fixture" },
      ],
    },
    steps: [
      {
        action: "fill" as const,
        selector: "#first-name",
        valueFrom: "profile.firstName" as const,
        readback: {
          source: "value" as const,
          comparison: "trimmed" as const,
          rejectAriaInvalid: true,
        },
      },
    ],
    success: { successSelector: "[data-status='submitted']" },
  };
}

/**
 * Seed the same immutable evidence chain required in production:
 * enabled strict v2 spec + encrypted DB credential + Test Login + Strict Dry
 * Run receipts, all bound to the current partner generation and runtime.
 */
export async function seedVerifiedPortalPartnerFixture(input: {
  portalUniversityId: number;
  universityKey: string;
  universityName: string;
  adapterKey: string;
  usableCredentials?: boolean;
}): Promise<void> {
  assertDisposablePortalVerificationTarget();
  const fixtureKey = `${input.adapterKey}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  await db.insert(portalAdapterSpecsTable).values({
    key: input.adapterKey,
    name: `${input.universityName} verification fixture`,
    spec: strictFixtureSpec(input.adapterKey, input.universityName),
    version: 1,
    enabled: true,
    source: "uploaded",
  });
  await db.insert(portalCredentialsTable).values({
    organizationId: null,
    portalKey: input.adapterKey,
    label: `${input.universityName} verification fixture`,
    usernameEnc: input.usableCredentials ? encryptString(`${fixtureKey}:user`) : `enc::v1::${fixtureKey}:user`,
    passwordEnc: input.usableCredentials ? encryptString(`${fixtureKey}:password`) : `enc::v1::${fixtureKey}:password`,
    isActive: true,
  });

  await seedCurrentPortalPartnerReceipts(input);
}

/** Re-verify an existing current spec/credential binding after a mutation. */
export async function seedCurrentPortalPartnerReceipts(input: {
  portalUniversityId: number;
  universityKey: string;
  universityName: string;
  adapterKey: string;
}): Promise<void> {
  assertDisposablePortalVerificationTarget();
  const fixtureKey = `${input.adapterKey}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const binding = await loadPortalPartnerVerificationBinding(input.portalUniversityId);
  assert.ok(binding, "version-bound verification binding should resolve");
  assert.equal(binding.strictDryRunCapable, true, "fixture spec must be strict dry-run capable");

  await recordPortalPartnerVerificationReceipt({
    binding,
    verificationType: "TEST_LOGIN",
    outcome: "PASSED",
    requestKey: `test-login:${fixtureKey}`,
    performedBy: null,
    evidence: { fixture: true, authenticated: true },
  });

  // Strict Dry Run evidence must be tied to a concrete application/submission,
  // never to a free-floating button click or an arbitrary portal URL token.
  const [student] = await db
    .insert(studentsTable)
    .values({
      firstName: "Verification",
      lastName: "Fixture",
      email: `${fixtureKey}@test.local`,
    })
    .returning({ id: studentsTable.id });
  const [application] = await db
    .insert(applicationsTable)
    .values({
      studentId: student.id,
      universityName: input.universityName,
      stage: "inquiry",
    })
    .returning({ id: applicationsTable.id });
  const [submission] = await db
    .insert(portalSubmissionsTable)
    .values({
      applicationId: application.id,
      studentId: student.id,
      universityKey: input.universityKey,
      universityName: input.universityName,
      adapterKey: input.adapterKey,
      mode: "dry",
      status: "dry_run",
      attempts: 1,
      resultJson: { fixture: true, strictDryRun: true },
    })
    .returning({ id: portalSubmissionsTable.id });

  await recordPortalPartnerVerificationReceipt({
    binding,
    verificationType: "STRICT_DRY_RUN",
    outcome: "PASSED",
    requestKey: `strict-dry-run:${fixtureKey}`,
    performedBy: null,
    applicationId: application.id,
    portalSubmissionId: submission.id,
    evidence: { fixture: true, finalMutationBlocked: true },
  });
}

// Real catalog, declaration and eligibility evidence for network-isolated queue tests.
// These fixtures produce immutable partner receipts and are discarded with the DB.
export async function seedApplicationTarget(universityName: string, tag: string) {
  assertDisposablePortalVerificationTarget();
  assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
  assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
  assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
  const { countriesTable, catalogOptionsTable, universitiesTable, programsTable,
    usersTable, studentRegistrationProfilesTable } = await import("@workspace/db");
  const { eq } = await import("drizzle-orm");
  const past = new Date(Date.now() - 86400000);
  await db.insert(countriesTable).values({ name: "Türkiye", code: "TR" }).onConflictDoNothing();
  const scales = await db.select().from(catalogOptionsTable).where(eq(catalogOptionsTable.category, "grading_systems"));
  if (!scales.some(g => g.isActive && (g.metadata as { scale?: number })?.scale === 100)) {
    await db.insert(catalogOptionsTable).values({
      category: "grading_systems", value: "TEST 100 " + tag, isActive: true,
      metadata: { schemaVersion: 1, min: 0, max: 100, scale: 100, step: 0.01 },
    });
  }
  const exam = "PT_" + tag.split("_").at(-1)!.toUpperCase();
  await db.insert(catalogOptionsTable).values({
    category: "exams", value: "Portal exam " + tag, isActive: true,
    metadata: { schemaVersion: 1, code: exam, kind: "numeric", min: 0, max: 9, step: 0.5,
      inputMode: "select", sourceUrl: "https://example.org", checkedAt: past.toISOString().slice(0, 10) },
  });
  const [uni] = await db.insert(universitiesTable).values({
    name: universityName, country: "Türkiye", city: "Test", status: "open", isActive: true,
    nationalityPolicy: "restricted", acceptedNationalityCodes: ["TR"], admissionSourceUrl: "https://example.org",
    admissionVerifiedAt: past, admissionValidUntil: new Date(Date.now() + 86400000),
    defaultRequiredEducationLevel: "high_school", defaultMinGradeValue: 65, defaultGradeScale: "100",
    defaultLanguageRequirements: [{ test: exam, overall: 6 }], defaultConditionalAdmission: false,
  }).returning();
  const [program] = await db.insert(programsTable).values({
    universityId: uni.id, name: "Test degree " + tag, degree: "Bachelor", language: "English",
    currency: "USD", tuitionFee: 10000, feeType: "Per Year", isActive: true,
  }).returning();
  let sequence = 0;
  return {
    universityId: uni.id, programId: program.id,
    async applicant() {
      const [user] = await db.insert(usersTable).values({
        email: tag + "-" + (++sequence) + "@example.invalid", role: "student", isActive: true, emailVerified: true,
      }).returning();
      await db.insert(studentRegistrationProfilesTable).values({
        userId: user.id, nationalityCode: "TR", completedEducationLevel: "high_school", gradeValue: 80, gradeScale: "100",
        languageTest: exam, languageOverall: 7, languageTestDate: past,
      });
      return { userId: user.id, nationality: "TR", gpa: "80 / 100", languageScore: exam + " 7" };
    },
  };
}
