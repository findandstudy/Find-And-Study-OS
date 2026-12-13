// Both the public link and staff download accept only a flat file in the
// private contract namespace. Generated originals and repairs encode the
// signing session in their file name. Older opaque file names remain valid.
export function signedPdfPath(key: string, signingSessionId: number): string | null {
  const relative = key.replace(/^\/?objects\//, "");
  if (!/^signed-contracts\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,244}\.pdf$/.test(relative)) return null;
  const generated = relative.match(/-contract-(\d+)(?:-repair-[a-f0-9]{16})?\.pdf$/);
  if (generated && generated[1] !== String(signingSessionId)) return null;
  return "/objects/" + relative;
}
