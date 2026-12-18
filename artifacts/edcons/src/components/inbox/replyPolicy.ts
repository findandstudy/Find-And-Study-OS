// Display hints only. Account ownership and delivery are always decided by the API.
export function replyPolicy(channel?: string | null, provider?: string | null) {
  const templates = channel === "whatsapp";
  const windowed = templates || channel === "instagram" || channel === "messenger";
  return {
    templates, windowed,
    setupOnly: channel === "telegram" && provider === "direct",
    windowHint: templates ? "messagesPage.useTemplateInstead" : "messagesPage.outside24hReplyWindowMeta",
  } as const;
}
