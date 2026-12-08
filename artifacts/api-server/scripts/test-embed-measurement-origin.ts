import assert from "node:assert/strict";
import test from "node:test";
import {
  embedMeasurementPage,
  registeredEmbedMeasurementOrigin,
  signEmbedMeasurementContext,
  verifyEmbedMeasurementOrigin,
} from "../src/lib/embedMeasurementOrigin";

const secret = "synthetic-measurement-test";
const slug = "test-widget";
const parent = "https://partner.example";
const domains = ["partner.example", "https://preview.example:8443"];
const now = Date.parse("2026-12-08T12:00:00Z");

test("measurement requires an exact registered scheme, hostname and port", () => {
  assert.equal(registeredEmbedMeasurementOrigin(parent + "/landing", domains), parent);
  assert.equal(registeredEmbedMeasurementOrigin("https://preview.example:8443/form", domains), "https://preview.example:8443");
  assert.equal(registeredEmbedMeasurementOrigin("https://preview.example/form", domains), null);
  assert.equal(registeredEmbedMeasurementOrigin("https://www.partner.example/form", domains), null);
  assert.equal(registeredEmbedMeasurementOrigin("http://partner.example/form", domains), null);
  assert.equal(registeredEmbedMeasurementOrigin(undefined, domains), null);
  assert.equal(registeredEmbedMeasurementOrigin(parent, []), null);
});

test("signed measurement context expires and follows the current widget configuration", () => {
  const { token } = signEmbedMeasurementContext(secret, slug, parent, now);
  assert.equal(verifyEmbedMeasurementOrigin(secret, token, slug, domains, now), parent);
  assert.equal(verifyEmbedMeasurementOrigin(secret, token, "other-widget", domains, now), null);
  assert.equal(verifyEmbedMeasurementOrigin(secret, token, slug, ["elsewhere.example"], now), null);
  assert.equal(verifyEmbedMeasurementOrigin(secret, token, slug, domains, now + 60 * 60_000), null);
  assert.equal(verifyEmbedMeasurementOrigin("other-test-key", token, slug, domains, now), null);
  assert.equal(verifyEmbedMeasurementOrigin(secret, undefined, slug, domains, now), null);
});

test("source pages stay on the verified origin and omit query and fragment", () => {
  assert.equal(embedMeasurementPage(parent, parent + "/contact?campaign=test#form"), parent + "/contact");
  assert.equal(embedMeasurementPage(parent, undefined), parent);
  assert.equal(embedMeasurementPage(parent, "https://other.example/contact"), null);
});
