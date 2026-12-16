import assert from "node:assert/strict";
import test, { after } from "node:test";

const originalFetch = globalThis.fetch;
const originalEnvironment = {
  SOCIAL_OPERATIONS_TENANT_ID: process.env.SOCIAL_OPERATIONS_TENANT_ID,
  SOCIAL_OPERATIONS_ORGANIZATION_ID: process.env.SOCIAL_OPERATIONS_ORGANIZATION_ID,
  SOCIAL_PROVIDER_CONNECTIVITY_ENABLED:
    process.env.SOCIAL_PROVIDER_CONNECTIVITY_ENABLED,
  SOCIAL_PUBLICATION_WORKER_ENABLED:
    process.env.SOCIAL_PUBLICATION_WORKER_ENABLED,
  SOCIAL_PROVIDER_PUBLISHING_ENABLED:
    process.env.SOCIAL_PROVIDER_PUBLISHING_ENABLED,
  SOCIAL_AD_WORKER_ENABLED: process.env.SOCIAL_AD_WORKER_ENABLED,
  SOCIAL_PROVIDER_ADVERTISING_ENABLED:
    process.env.SOCIAL_PROVIDER_ADVERTISING_ENABLED,
  SOCIAL_AD_PROVIDER_ALLOWLIST: process.env.SOCIAL_AD_PROVIDER_ALLOWLIST,
  SOCIAL_AD_MAX_CAMPAIGN_BUDGET_MINOR:
    process.env.SOCIAL_AD_MAX_CAMPAIGN_BUDGET_MINOR,
  SOCIAL_PUBLICATION_PROVIDER_ALLOWLIST:
    process.env.SOCIAL_PUBLICATION_PROVIDER_ALLOWLIST,
  SOCIAL_PUBLISHER_BASE_URL: process.env.SOCIAL_PUBLISHER_BASE_URL,
  SOCIAL_PUBLISHER_ALLOWED_HOST: process.env.SOCIAL_PUBLISHER_ALLOWED_HOST,
  SOCIAL_PUBLISHER_TOKEN: process.env.SOCIAL_PUBLISHER_TOKEN,
  ALLOW_LIVE_INTEGRATIONS: process.env.ALLOW_LIVE_INTEGRATIONS,
};

after(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(originalEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test("managed social provider adapter is allowlisted, bounded and schema-strict", async () => {
  process.env.SOCIAL_PROVIDER_CONNECTIVITY_ENABLED = "true";
  process.env.SOCIAL_PUBLICATION_WORKER_ENABLED = "true";
  process.env.SOCIAL_PROVIDER_PUBLISHING_ENABLED = "true";
  process.env.SOCIAL_AD_WORKER_ENABLED = "true";
  process.env.SOCIAL_PROVIDER_ADVERTISING_ENABLED = "true";
  process.env.SOCIAL_AD_PROVIDER_ALLOWLIST = "meta";
  process.env.SOCIAL_AD_MAX_CAMPAIGN_BUDGET_MINOR = "100000";
  process.env.SOCIAL_PUBLICATION_PROVIDER_ALLOWLIST = "meta";
  process.env.SOCIAL_PUBLISHER_BASE_URL = "https://publisher.example.test/";
  process.env.SOCIAL_PUBLISHER_ALLOWED_HOST = "publisher.example.test";
  process.env.SOCIAL_PUBLISHER_TOKEN = "test-token-never-log";
  process.env.ALLOW_LIVE_INTEGRATIONS = "true";

  const scope = {
    tenantId: "0199a200-0000-7000-8000-000000000004",
    organizationId: "0199a200-0000-7000-8000-000000000005",
  };
  process.env.SOCIAL_OPERATIONS_TENANT_ID = scope.tenantId;
  process.env.SOCIAL_OPERATIONS_ORGANIZATION_ID = scope.organizationId;
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  let invalidMetrics = false;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, init });
    const payload = url.endsWith("/v1/accounts/verify")
      ? {
          receiptId: "verification-receipt-0001",
          externalAccountId: "provider-account-123",
          displayName: "Verified Account",
        }
      : url.endsWith("/v1/performance")
        ? {
            receiptId: "performance-receipt-0001",
            observedAt: new Date().toISOString(),
            metrics: invalidMetrics
              ? { impressions: -1 }
              : { impressions: 200, clicks: 12, leads: 2 },
          }
        : url.endsWith("/v1/ads/campaigns/mutate")
          ? {
              receiptId: "advertising-receipt-0001",
              campaignId: "provider-campaign-123",
              state: "PAUSED",
            }
          : {
              receiptId: "publication-receipt-0001",
              postId: "provider-post-123",
            };
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const {
    fetchSocialPerformance,
    executeSocialAdOperation,
    publishSocialJob,
    socialPublisherFailureFromThrown,
    verifySocialAccount,
  } = await import("../src/lib/socialPublisherAdapter");
  assert.deepEqual(
    socialPublisherFailureFromThrown(new Error("SOCIAL_PROVIDER_NOT_ALLOWED")),
    {
      ok: false,
      retryable: false,
      errorCode: "SOCIAL_PROVIDER_NOT_ALLOWED",
    },
  );
  assert.deepEqual(socialPublisherFailureFromThrown(new TypeError("boom")), {
    ok: false,
    retryable: true,
    errorCode: "PROVIDER_EXECUTION_ERROR",
  });
  const verified = await verifySocialAccount({
    ...scope,
    requestKey: "verify-account-0001",
    provider: "meta",
    accountKey: "meta:test",
    integrationKey: "meta_ads",
  });
  assert.equal(verified.ok, true);
  const privateClaim = {
    leaseToken: "internal-only-token",
    ...scope,
    attemptNumber: 2,
    maxAttempts: 5,
    claimedAt: new Date(),
    futureField: "internal-only-new-field",
  };
  const ref = "/objects/social-media/assets/" + scope.tenantId + "/" + scope.organizationId + "/" + "c".repeat(64) + ".jpg";
  const media = { kind: "image" as const, ref, ...privateClaim };
  const publication = {
    ...privateClaim,
    id: "0199a200-0000-7000-8000-000000000001",
    provider: "meta",
    accountKey: "meta:test",
    integrationKey: "meta_ads",
    title: "Test",
    caption: "Test",
    contentKind: "POST",
    locales: ["tr"],
    channels: ["instagram"],
    mediaRefs: [media],
    utm: { content: "tracking-key", source: "instagram", extra: "internal-only-value" },
    scheduledFor: new Date().toISOString(),
  };
  const published = await publishSocialJob(publication);
  assert.equal(published.ok, true);
  const performance = await fetchSocialPerformance({
    ...scope,
    idempotencyKey: "performance-account-0001",
    publicationId: "0199a200-0000-7000-8000-000000000001",
    provider: "meta",
    accountKey: "meta:test",
    integrationKey: "meta_ads",
  });
  assert.equal(performance.ok, true);
  const ad = {
    ...privateClaim,
    expectedProviderCampaignRefHash: null,
    operationId: "0199a200-0000-7000-8000-000000000010",
    campaignId: "0199a200-0000-7000-8000-000000000011",
    operationType: "CREATE" as const,
    provider: "meta",
    accountKey: "meta:ads:test",
    integrationKey: "meta_ads",
    name: "Safe campaign",
    objective: "LEADS",
    destinationUrl: "https://findandstudy.com/programs",
    countryCodes: ["TR"],
    languageCodes: ["tr"],
    ageMin: 18,
    ageMax: 45,
    currencyCode: "USD",
    dailyBudgetMinor: 1000,
    lifetimeBudgetMinor: 10000,
    startsAt: new Date(Date.now() + 3_600_000).toISOString(),
    endsAt: new Date(Date.now() + 86_400_000).toISOString(),
  };
  await assert.rejects(executeSocialAdOperation(ad),/CREATIVE_CONTRACT_NOT_ENABLED/);
  assert.equal(calls.length,3);
  const advertising = await executeSocialAdOperation({...ad,operationType:"PAUSE",expectedProviderCampaignRefHash:"a".repeat(64),dailyBudgetMinor:null,lifetimeBudgetMinor:null});
  assert.deepEqual(advertising, {
    ok: true,
    providerReceipt: "advertising-receipt-0001",
    providerCampaignRef: "provider-campaign-123",
    state: "PAUSED",
  });
  assert.equal(calls.length, 4);
  const publicationBody = JSON.parse(String(calls[1].init?.body));
  assert.deepEqual(publicationBody.mediaRefs, [{ kind: "image", ref }]);
  assert.deepEqual(publicationBody.utm, { content: "tracking-key", source: "instagram" });
  assert.equal(publicationBody.title, "Test");
  const adBody = JSON.parse(String(calls[3].init?.body));
  assert.equal(adBody.lifetimeBudgetMinor, null);
  assert.equal(adBody.expectedProviderCampaignRefHash, "a".repeat(64));
  for (const call of [calls[1], calls[3]]) {
    const serialized = String(call.init?.body);
    assert.doesNotMatch(serialized, /internal-only/);
    for (const key of Object.keys(privateClaim)) assert.equal(key in JSON.parse(serialized), false);
  }
  for (const call of calls) {
    assert.equal(new URL(call.url).hostname, "publisher.example.test");
    assert.equal(call.init?.redirect, "error");
    assert.equal(call.init?.method, "POST");
    assert.match(
      String((call.init?.headers as Record<string, string>)["idempotency-key"]),
      /\S/,
    );
  }

  invalidMetrics = true;
  const rejectedMetrics = await fetchSocialPerformance({
    ...scope,
    idempotencyKey: "performance-account-0002",
    publicationId: "0199a200-0000-7000-8000-000000000001",
    provider: "meta",
    accountKey: "meta:test",
    integrationKey: "meta_ads",
  });
  assert.deepEqual(rejectedMetrics, {
    ok: false,
    retryable: false,
    errorCode: "PROVIDER_RESPONSE_SCHEMA_INVALID",
  });

  await assert.rejects(
    verifySocialAccount({
    ...scope,
      requestKey: "verify-account-0002",
      provider: "not-allowed",
      accountKey: "other:test",
      integrationKey: "other",
    }),
    /SOCIAL_PROVIDER_NOT_ALLOWED/,
  );
  const before = calls.length;
  const verification = { ...scope, requestKey:"verify-account-0003", provider:"meta", accountKey:"meta:test", integrationKey:"meta_ads" };
  await assert.rejects(verifySocialAccount({...verification,organizationId:scope.tenantId}),/SCOPE_CHANGED/);
  await assert.rejects(verifySocialAccount({...verification,requestKey:"invalid\\key"}),/REQUEST_KEY_INVALID/);
  await assert.rejects(publishSocialJob({...publication,tenantId:scope.organizationId}),/SCOPE_CHANGED/);
  await assert.rejects(publishSocialJob({...publication,mediaRefs:[{...media,ref:ref.replace(scope.tenantId,scope.organizationId)}]}),/MEDIA_SCOPE_INVALID/);
  await assert.rejects(publishSocialJob({...publication,mediaRefs:[{...media,ref:ref.replace(".jpg",".mp4")}]}),/MEDIA_SCOPE_INVALID/);
  await assert.rejects(executeSocialAdOperation({...ad,tenantId:scope.organizationId}),/SCOPE_CHANGED/);
  await assert.rejects(executeSocialAdOperation({...ad,operationType:"RESUME"}),/CAMPAIGN_SCOPE_INVALID/);
  await assert.rejects(executeSocialAdOperation({...ad,operationType:"PAUSE",expectedProviderCampaignRefHash:"a".repeat(64)}),/BUDGET_INVALID/);
  await assert.rejects(executeSocialAdOperation({...ad,destinationUrl:"http://localhost/"}),/DESTINATION_INVALID/);
  process.env.SOCIAL_PUBLISHER_BASE_URL="https://publisher.example.test:8443/";
  await assert.rejects(verifySocialAccount(verification),/ENDPOINT_INVALID/);
  assert.equal(calls.length,before);
  process.env.SOCIAL_PUBLISHER_BASE_URL="https://publisher.example.test/";
  globalThis.fetch = async () => new Response("{}",{headers:{"content-type":"application/jsonp"}});
  assert.deepEqual(await verifySocialAccount(verification), {ok:false,retryable:false,errorCode:"PROVIDER_RESPONSE_TYPE_INVALID"});
  let cancelled=false;
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller){controller.enqueue(new Uint8Array(65537));},
    cancel(){cancelled=true;},
  }));
  await assert.rejects(verifySocialAccount(verification),/RESPONSE_TOO_LARGE/);
  assert.equal(cancelled,true);
  process.env.SOCIAL_PUBLICATION_WORKER_ENABLED = "false";
  await assert.rejects(
    publishSocialJob({
      ...scope,
      id: "0199a200-0000-7000-8000-000000000002",
      provider: "meta",
      accountKey: "meta:test",
      integrationKey: "meta_ads",
      title: "Blocked",
      caption: "Blocked",
      contentKind: "POST",
      locales: ["tr"],
      channels: ["instagram"],
      mediaRefs: [],
      utm: {},
      scheduledFor: new Date().toISOString(),
    }),
    /SOCIAL_PUBLICATION_WORKER_DISABLED/,
  );
});
