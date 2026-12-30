const GMAIL_MESSAGE_ID = /^[a-zA-Z0-9_-]{8,128}$/;

export function gmailSentUrl(messageId?: string): string | null {
  if (typeof messageId !== "string") return null;
  const id = messageId.trim();
  if (!GMAIL_MESSAGE_ID.test(id)) return null;
  return `https://mail.google.com/mail/#sent/${id}`;
}
