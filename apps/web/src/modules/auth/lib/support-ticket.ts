export const supportTicketOf = (hash: string): string =>
  new URLSearchParams(hash.replace(/^#/, "")).get("ticket") ?? "";
