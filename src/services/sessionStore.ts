import type { AuthSession } from "../types/auth";

/**
 * In-memory store of the application session.
 *
 * It exists so the HTTP client can read the refresh token and publish a renewed session without
 * importing React: the provider subscribes to it through {@code useSyncExternalStore}. The session
 * is still memory-only — it is never written to `localStorage`, `sessionStorage`, cookies or the
 * URL — so a page reload discards it and asks for the credentials again.
 */
let current: AuthSession | null = null;

const listeners = new Set<() => void>();

export const sessionStore = {
  /** Current session, or `null` when there is none. */
  get(): AuthSession | null {
    return current;
  },

  /** Replaces the session and notifies every subscriber. */
  set(next: AuthSession | null): void {
    current = next;
    for (const listener of listeners) {
      listener();
    }
  },

  /** Subscribes to changes; the returned function removes the subscription. */
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
