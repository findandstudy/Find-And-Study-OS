import { customFetch } from "@workspace/api-client-react";
import { finalizeObjectUpload } from "./finalizeObjectUpload";

export const POPUP_IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";
const EXTENSIONS = new Map([
  ["image/jpeg", /\.jpe?g$/i],
  ["image/png", /\.png$/i],
  ["image/webp", /\.webp$/i],
]);
const MAX_BYTES = 5 * 1024 * 1024;
const POPUP_OBJECT = /^\/objects\/branding\/popups\/[0-9a-f-]{36}$/i;
const LOCAL_UPLOAD = /^\/api\/storage\/local-upload\/[A-Za-z0-9_-]+$/;

export async function uploadPopupImage(file: File): Promise<string> {
  if (!EXTENSIONS.get(file.type)?.test(file.name)) {
    throw new Error("Choose a JPG, PNG or WebP image.");
  }
  if (file.size < 1 || file.size > MAX_BYTES) {
    throw new Error("Choose an image between 1 byte and 5 MB.");
  }

  const upload = await customFetch<{ uploadURL?: string; objectPath?: string }>(
    "/api/storage/uploads/request-url",
    {
      method: "POST",
      redirect: "error",
      responseType: "json",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: file.name, size: file.size, contentType: file.type, prefix: "branding/popups" }),
    },
  );
  if (!upload || typeof upload.uploadURL !== "string" || !upload.uploadURL ||
      typeof upload.objectPath !== "string" || !POPUP_OBJECT.test(upload.objectPath)) {
    throw new Error("The server did not reserve a popup image upload.");
  }

  // Apply uses the local storage driver. Keep session credentials and the
  // CSRF header on the same origin for both parts of the upload.
  const target = new URL(upload.uploadURL, window.location.origin);
  if (target.origin !== window.location.origin || !LOCAL_UPLOAD.test(target.pathname) || target.search || target.hash) {
    throw new Error("The server returned an invalid popup image upload address.");
  }
  const uploaded = await customFetch<{ ok?: boolean }>(target.pathname, {
    method: "PUT",
    redirect: "error",
    responseType: "json",
    headers: { "Content-Type": file.type },
    body: file,
  });
  if (uploaded?.ok !== true) throw new Error("The server did not confirm the image upload.");
  await finalizeObjectUpload(upload.objectPath);

  return `/api/storage/objects${upload.objectPath.slice("/objects".length)}`;
}
