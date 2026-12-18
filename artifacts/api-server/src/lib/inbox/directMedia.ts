// Single message only. Never fall back to a URL, another account or a second provider.
export type LocalMedia = {
  kind: "image" | "document" | "video" | "audio";
  mimeType: string;
  filename: string;
  bytes: Uint8Array;
};
export type MediaInput = {
  channel: string; recipient: string; account: string; text: string;
  file: LocalMedia;
  pageId?: string;
};
type Post = (path: string, data: FormData | Record<string, unknown>) => Promise<unknown>;

export function mediaProblem(channel: string, files: number, text: string, kind?: LocalMedia["kind"]) {
  if (files !== 1) return "one_attachment_required";
  if(channel==="telegram") return text.length>1024?"caption_too_long":null;
  if (!["whatsapp","messenger","instagram"].includes(channel)) return "direct_media_unavailable";
  if (channel !== "whatsapp" && text.trim()) return "separate_caption_required";
  if (kind === "audio" && text.trim()) return "separate_caption_required";
  if (text.length > 1024) return "caption_too_long";
  return null;
}

export function supportsInstagramMedia(mime: string) {
  return ["image/jpeg","image/png","application/pdf","video/mp4","video/webm","video/quicktime",
    "audio/mp4","audio/wav","audio/aac"].includes(mime);
}

export async function deliverPrivateMedia(input: MediaInput, post: Post) {
  const { channel, recipient, account, text, file } = input;
  const invalid = mediaProblem(channel, 1, text, file.kind);
  if (invalid || !recipient || !account || !file.bytes.length) throw Error(invalid || "invalid_media_target");
  const form = new FormData();
  const blob = new Blob([new Uint8Array(file.bytes)], { type: file.mimeType });
  const field = (value: unknown, name: string) => {
    const id = (value as Record<string, unknown> | null)?.[name];
    if (typeof id !== "string" || !id.trim()) throw Error("unconfirmed");
    return id;
  };
  if (channel === "whatsapp") {
    if (!/^\d+$/.test(account) || !/^\+?\d+$/.test(recipient)) throw Error("invalid_media_target");
    form.set("messaging_product", "whatsapp");
    form.set("type", file.mimeType);
    form.set("file", blob, file.filename);
    const id = field(await post(account + "/media", form), "id");
    const media = { id, ...(text ? { caption: text } : {}),
      ...(file.kind === "document" ? { filename: file.filename } : {}) };
    const result = await post(account + "/messages", {
      messaging_product: "whatsapp", to: recipient.replace(/^\+/, ""),
      type: file.kind, [file.kind]: media,
    }) as { messages?: unknown[] };
    return field(result?.messages?.[0], "id");
  }
  form.set("recipient", JSON.stringify({ id: recipient }));
  if (channel === "instagram") {
    // Page-linked Instagram, single upload + send. Never expose a storage URL.
    if (!input.pageId || !/^\d+$/.test(input.pageId) || !/^\d+$/.test(recipient) ||
        !supportsInstagramMedia(file.mimeType)) throw Error("invalid_media_target");
    form.set("message", JSON.stringify({ attachment: {
      type: file.kind === "document" ? "FILE" : file.kind.toUpperCase(),
    }}));
    form.set("filedata", blob, file.filename);
    const receipt = await post(input.pageId + "/messages", form);
    if (field(receipt, "recipient_id") !== recipient) throw Error("unconfirmed");
    return field(receipt, "message_id");
  }
  form.set("messaging_type", "RESPONSE");
  form.set("message", JSON.stringify({ attachment: {
    type: file.kind === "document" ? "file" : file.kind, payload: {},
  }}));
  form.set("filedata", blob, file.filename);
  return field(await post("me/messages", form), "message_id");
}
