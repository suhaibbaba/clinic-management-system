import { AsyncLocalStorage } from "node:async_hooks";

interface SupportContext {
  sessionId: string | null;
}

const storage = new AsyncLocalStorage<SupportContext>();

export const openSupportContext = (next: () => void): void => {
  storage.run({ sessionId: null }, next);
};

export function markSupport(sessionId: string): void {
  const context = storage.getStore();

  if (!context) {
    throw new Error("A support session needs the request context that audits it");
  }

  context.sessionId = sessionId;
}

export const currentSupportSession = (): string | null => storage.getStore()?.sessionId ?? null;
