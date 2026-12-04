import assert from "node:assert/strict";
import { test } from "node:test";
import { paymentAttempt } from "../src/lib/paymentAttempt";

test("lost-response retries retain the same command identity", () => {
  let count = 0;
  const create = () => `key-${++count}`;
  const body = JSON.stringify({ staffUserId: 7, currency: "USD", amount: 20 });
  const first = paymentAttempt(null, body, create);
  const retry = paymentAttempt(first, body, create);
  assert.equal(first.key, "key-1");
  assert.equal(retry, first);
  assert.equal(count, 1);
});

test("a changed command or deliberate new form obtains a distinct identity", () => {
  let count = 0;
  const create = () => `key-${++count}`;
  const first = paymentAttempt(null, "20 USD", create);
  assert.equal(paymentAttempt(first, "21 USD", create).key, "key-2");
  assert.equal(paymentAttempt(null, "20 USD", create).key, "key-3");
});
