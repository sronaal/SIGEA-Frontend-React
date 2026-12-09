import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, createHttpClient } from "@/services/http";
import { sessionStore } from "@/services/sessionStore";
import type { AuthSession } from "@/types/auth";

const SESSION: AuthSession = {
  accessToken: "old-access",
  tokenType: "Bearer",
  scope: "STUDENT",
  role: "ESTUDIANTE",
  expiresAt: "2026-10-19T22:00:00Z",
  refreshToken: "refresh-1",
  refreshExpiresAt: "2026-10-26T22:00:00Z",
  user: {
    id: 1,
    nombres: "Mariana",
    apellidos: "Gómez",
    correo: "mariana.gomez@sigea.local",
    rol: "ESTUDIANTE",
    estudianteId: 1,
  },
};

const RENEWED: AuthSession = {
  ...SESSION,
  accessToken: "new-access",
  expiresAt: "2026-10-19T23:00:00Z",
  refreshToken: "refresh-2",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function expired(): Response {
  return json({ status: 401, error: "SESSION_EXPIRED", message: "The session expired." }, 401);
}

function authorizationOf(init?: RequestInit): string | null {
  return new Headers(init?.headers).get("Authorization");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("http client refresh", () => {
  it("renews the access token on 401 and replays the request", async () => {
    sessionStore.set(SESSION);

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/v1/auth/refresh")) {
        return json(RENEWED);
      }
      return authorizationOf(init) === "Bearer new-access" ? json({ ok: true }) : expired();
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = createHttpClient("http://api.test");
    const result = await client.get<{ ok: boolean }>("/api/v1/students/me/dashboard", "old-access");

    expect(result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sessionStore.get()?.accessToken).toBe("new-access");
    expect(sessionStore.get()?.refreshToken).toBe("refresh-2");
  });

  it("clears the session when the refresh is rejected", async () => {
    sessionStore.set(SESSION);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/api/v1/auth/refresh")) {
          return json({ status: 401, error: "INVALID_REFRESH_TOKEN", message: "not valid" }, 401);
        }
        return expired();
      }),
    );

    const client = createHttpClient("http://api.test");
    await expect(client.get("/api/v1/students/me/dashboard", "old-access")).rejects.toBeInstanceOf(
      ApiError,
    );
    expect(sessionStore.get()).toBeNull();
  });

  it("shares a single refresh across concurrent 401 responses", async () => {
    sessionStore.set(SESSION);
    let refreshCalls = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/v1/auth/refresh")) {
        refreshCalls += 1;
        return json(RENEWED);
      }
      return authorizationOf(init) === "Bearer new-access" ? json({ ok: true }) : expired();
    });
    vi.stubGlobal("fetch", fetchMock);

    const client = createHttpClient("http://api.test");
    const [first, second] = await Promise.all([
      client.get<{ ok: boolean }>("/a", "old-access"),
      client.get<{ ok: boolean }>("/b", "old-access"),
    ]);

    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true });
    expect(refreshCalls).toBe(1);
  });
});
