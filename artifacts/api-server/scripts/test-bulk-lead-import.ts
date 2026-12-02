import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  findBulkLeadIdentityConflict,
  normalizeBulkLeadEmail,
  rememberBulkLeadIdentity,
} from "../src/lib/bulkLeadImport";

test("normalizes email identities without creating empty keys", () => {
  assert.equal(
    normalizeBulkLeadEmail("  Person@Example.COM "),
    "person@example.com",
  );
  assert.equal(normalizeBulkLeadEmail("   "), null);
  assert.equal(normalizeBulkLeadEmail(undefined), null);
});

test("detects duplicates already stored or repeated within the same upload", () => {
  const existing = {
    emails: new Set(["existing@example.com"]),
    phones: new Set(["+905551112233"]),
  };

  assert.equal(
    findBulkLeadIdentityConflict(
      { email: "existing@example.com", phoneE164: null },
      existing,
    ),
    "email",
  );
  assert.equal(
    findBulkLeadIdentityConflict(
      { email: null, phoneE164: "+905551112233" },
      existing,
    ),
    "phone",
  );
  assert.equal(
    findBulkLeadIdentityConflict(
      { email: "existing@example.com", phoneE164: "+905551112233" },
      existing,
    ),
    "email and phone",
  );

  const newIdentity = { email: "new@example.com", phoneE164: "+905559998877" };
  assert.equal(findBulkLeadIdentityConflict(newIdentity, existing), null);
  rememberBulkLeadIdentity(newIdentity, existing);
  assert.equal(
    findBulkLeadIdentityConflict(newIdentity, existing),
    "email and phone",
  );
});

test("bulk lead route keeps scoped matching, permissions and request cap", () => {
  const source = readFileSync(new URL("../src/routes/leads.ts", import.meta.url), "utf8");
  const route = source.slice(source.indexOf('router.post("/leads/bulk"'), source.indexOf('router.get("/leads/:id"'));
  assert.match(route, /requireAgentStaffPermission\("leads"\)/);
  assert.match(route, /leads.length > 200/);
  assert.match(route, /eq\(leadsTable.agentId, resolvedAgentId\)/);
  assert.match(route, /eq\(leadsTable.branchId, inheritedBranchId\)/);
  assert.match(route, /ownershipCondition, or\(\.\.\.identityConditions\)/);
  assert.ok(route.indexOf("rememberBulkLeadIdentity(identity") < route.indexOf("await applyLeadAssignmentRules"));
});
