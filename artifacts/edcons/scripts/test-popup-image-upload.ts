import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { uploadPopupImage } from "../src/lib/uploadPopupImage";

const origin = "https://apply.test";
const key = "branding/popups/9655e800-ef68-4a40-b34f-1bcbce9b2375";
const objectPath = `/objects/${key}`;
const uploadURL = `/api/storage/local-upload/${Buffer.from(key).toString("base64url")}`;
const csrf = "synthetic-popup-csrf";
const image = new File(["test bytes"], "popup.png", { type: "image/png" });

const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
before(() => {
  Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { origin } } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { cookie: `other=1; csrf_token=${csrf}` } });
});
after(() => {
  if (windowDescriptor) Object.defineProperty(globalThis, "window", windowDescriptor);
  else Reflect.deleteProperty(globalThis, "window");
  if (documentDescriptor) Object.defineProperty(globalThis, "document", documentDescriptor);
  else Reflect.deleteProperty(globalThis, "document");
});

test("Reserves and uploads through the same CSRF-protected session before setting the image URL", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.credentials, "include");
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("x-csrf-token"), csrf);
    if (url === "/api/storage/uploads/request-url") {
      assert.equal(init.method, "POST");
      assert.deepEqual(JSON.parse(String(init.body)), {
        name: image.name, size: image.size, contentType: image.type, prefix: "branding/popups",
      });
      return Response.json({ uploadURL, objectPath });
    }
    if (url === "/api/storage/uploads/finalize") {
      assert.equal(init.method, "POST");
      assert.deepEqual(JSON.parse(String(init.body)), { objectPath });
      return Response.json({ ok: true });
    }
    assert.equal(url, uploadURL);
    assert.equal(init.method, "PUT");
    assert.equal(new Headers(init.headers).get("content-type"), "image/png");
    assert.equal(init.body, image);
    return Response.json({ ok: true });
  });
  assert.equal(await uploadPopupImage(image), `/api/storage/objects/${key}`);
  assert.equal(fetch.mock.callCount(), 3);
});

test("Rejects unsupported, mislabeled and empty files before requesting storage", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("Unexpected API request"));
  await assert.rejects(uploadPopupImage(new File(["content"], "popup.svg", { type: "image/svg+xml" })), /JPG/);
  await assert.rejects(uploadPopupImage(new File(["content"], "popup.jpg", { type: "image/png" })), /JPG/);
  await assert.rejects(uploadPopupImage(new File([], "empty.webp", { type: "image/webp" })), /5 MB/);
  await assert.rejects(uploadPopupImage(new File([new Uint8Array(5 * 1024 * 1024 + 1)], "large.png", { type: "image/png" })), /5 MB/);
  assert.equal(fetch.mock.callCount(), 0);
});

test("Stops before sending the file when the storage address is on another origin", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ uploadURL: "https://other.test" + uploadURL, objectPath }));
  await assert.rejects(uploadPopupImage(image), /invalid popup image upload address/);
  assert.equal(fetch.mock.callCount(), 1);
});

test("Rejects an unrelated object key returned by the storage service", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ uploadURL, objectPath: "/objects/documents/contract.pdf" }));
  await assert.rejects(uploadPopupImage(image), /did not reserve/);
  assert.equal(fetch.mock.callCount(), 1);
});

test("The failed byte upload does not return an image URL", async (t) => {
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => init.method === "POST"
    ? Response.json({ uploadURL, objectPath })
    : Response.json({ error: "Storage unavailable" }, { status: 503 }));
  await assert.rejects(uploadPopupImage(image), { status: 503 });
});

test("A failed finalization never returns a usable popup image URL", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.endsWith("request-url")) return Response.json({ uploadURL, objectPath });
    if (url.endsWith("finalize")) return Response.json({ error: "Finalization denied" }, { status: 403 });
    return Response.json({ ok: true });
  });
  await assert.rejects(uploadPopupImage(image), /Finalization denied/);
});
