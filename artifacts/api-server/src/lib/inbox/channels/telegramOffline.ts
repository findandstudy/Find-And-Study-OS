// Offline intake only. No credentials, API client, webhook registration or delivery.
export function telegramPrivateMessage(account: string, update: unknown) {
  if (!account.trim() || !update || typeof update !== "object") return null;
  const m = (update as {message?: any}).message;
  if (m?.chat?.type !== "private" || m.from?.is_bot !== false ||
      !Number.isSafeInteger(m.chat.id) || m.chat.id <= 0 || m.from.id !== m.chat.id ||
      !Number.isSafeInteger(m.message_id) || m.message_id < 1 ||
      !Number.isSafeInteger(m.date) || m.date <= 0 || m.date > 8640000000000 ||
      typeof m.text !== "string" || !m.text.trim()) return null;
  return {
    channel: "telegram" as const, receivingAccountId: account,
    externalThreadId: String(m.chat.id), externalUserId: String(m.from.id),
    externalMessageId: JSON.stringify([account,m.chat.id,m.message_id]),
    text: m.text, timestamp: new Date(m.date * 1000)
  };
}
