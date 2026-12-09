import type { ApiErrorPayload } from "@/types/guardian";
import type { AuthSession } from "@/types/auth";
import { sessionStore } from "@/services/sessionStore";

/** Fallback used when `VITE_API_URL` is not provided at build time. */
export const DEFAULT_API_BASE_URL = "http://localhost:8080";

/** Base URL of the SIGEA API, taken from `VITE_API_URL` at build time. */
export const API_BASE_URL = (import.meta.env.VITE_API_URL ?? DEFAULT_API_BASE_URL).replace(/\/+$/, "");

/** Error raised for every failed HTTP interaction, carrying the backend `ApiError` contract. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly path: string | null;

  constructor(status: number, code: string, message: string, path: string | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.path = path;
  }

  /** True when the session is missing, expired or no longer valid. */
  get isUnauthorized(): boolean {
    return this.status === 401;
  }

  /** True when the challenge was locked after too many failed attempts. */
  get isTooManyAttempts(): boolean {
    return this.status === 429;
  }

  /** True when the request body was rejected by the backend validation. */
  get isValidation(): boolean {
    return this.status === 400;
  }

  /** True when the relationship behind the session was revoked. */
  get isForbidden(): boolean {
    return this.status === 403;
  }

  /** True when the request never reached the API. */
  get isNetworkError(): boolean {
    return this.status === 0;
  }
}

export interface HttpClient {
  get<T>(path: string, accessToken?: string): Promise<T>;
  post<T>(path: string, body: unknown, accessToken?: string): Promise<T>;
  /** Sends a `multipart/form-data` body. The browser sets the boundary, so no `Content-Type` is sent. */
  postForm<T>(path: string, body: FormData, accessToken?: string): Promise<T>;
  patch<T>(path: string, body: unknown, accessToken?: string): Promise<T>;
  put<T>(path: string, body: unknown, accessToken?: string): Promise<T>;
  delete<T>(path: string, body?: unknown, accessToken?: string): Promise<T>;
  /** Fetches a binary payload (a file preview or a download) with the session token. */
  blob(path: string, accessToken?: string): Promise<Blob>;
}

function isApiErrorPayload(value: unknown): value is ApiErrorPayload {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<ApiErrorPayload>;
  return typeof candidate.status === "number" && typeof candidate.message === "string";
}

async function toApiError(response: Response): Promise<ApiError> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }

  if (isApiErrorPayload(payload)) {
    return new ApiError(
      payload.status,
      payload.error,
      payload.message,
      typeof payload.path === "string" ? payload.path : null,
    );
  }

  return new ApiError(
    response.status,
    response.statusText || "UNKNOWN_ERROR",
    `The API answered with status ${response.status}.`,
    response.url,
  );
}

function buildHeaders(accessToken?: string, json = true): Headers {
  const headers = new Headers({ Accept: "application/json" });
  if (json) {
    headers.set("Content-Type", "application/json");
  }
  if (accessToken) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  }
  return headers;
}

/**
 * Creates an HTTP client bound to a base URL. The guardian session token is never persisted
 * here: it is passed per call and kept in memory by the session context.
 */
export function createHttpClient(baseUrl: string): HttpClient {
  const url = (path: string): string => `${baseUrl.replace(/\/+$/, "")}${path}`;

  // A single in-flight refresh is shared by every concurrent 401, so the rotation of the refresh
  // token happens once even when several requests fail at the same time.
  let refreshInFlight: Promise<AuthSession | null> | null = null;

  const renewSession = (): Promise<AuthSession | null> => {
    if (!refreshInFlight) {
      refreshInFlight = refreshSession(baseUrl).finally(() => {
        refreshInFlight = null;
      });
    }
    return refreshInFlight;
  };

  const dispatch = async (
    path: string,
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    body: unknown,
    accessToken: string | undefined,
    isForm: boolean,
  ): Promise<Response> => {
    try {
      return await fetch(url(path), {
        method,
        headers: buildHeaders(accessToken, !isForm),
        ...(method !== "GET" && body !== undefined
          ? { body: isForm ? (body as FormData) : JSON.stringify(body) }
          : {}),
      });
    } catch {
      throw new ApiError(0, "NETWORK_ERROR", "The API is unreachable.");
    }
  };

  const send = async <T>(
    path: string,
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    body: unknown,
    accessToken?: string,
    isForm = false,
  ): Promise<T> => {
    let response = await dispatch(path, method, body, accessToken, isForm);

    // An expired access token answers 401. Renew it through the refresh token and replay the
    // request once; the session is only discarded when the refresh itself is rejected.
    if (response.status === 401 && accessToken) {
      const renewed = await renewSession();
      if (renewed?.accessToken) {
        response = await dispatch(path, method, body, renewed.accessToken, isForm);
      }
    }

    if (!response.ok) {
      throw await toApiError(response);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const text = await response.text();
    if (!text) {
      return undefined as T;
    }

    return JSON.parse(text) as T;
  };

  return {
    get: <T>(path: string, accessToken?: string) => send<T>(path, "GET", undefined, accessToken),
    post: <T>(path: string, body: unknown, accessToken?: string) => send<T>(path, "POST", body, accessToken),
    postForm: <T>(path: string, body: FormData, accessToken?: string) =>
      send<T>(path, "POST", body, accessToken, true),
    patch: <T>(path: string, body: unknown, accessToken?: string) =>
      send<T>(path, "PATCH", body, accessToken),
    put: <T>(path: string, body: unknown, accessToken?: string) => send<T>(path, "PUT", body, accessToken),
    delete: <T>(path: string, body?: unknown, accessToken?: string) =>
      send<T>(path, "DELETE", body, accessToken),
    blob: async (path: string, accessToken?: string): Promise<Blob> => {
      let response = await dispatchBlob(url(path), accessToken);
      if (response.status === 401 && accessToken) {
        const renewed = await renewSession();
        if (renewed?.accessToken) {
          response = await dispatchBlob(url(path), renewed.accessToken);
        }
      }
      if (!response.ok) {
        throw await toApiError(response);
      }
      return response.blob();
    },
  };
}

/** POSTs the stored refresh token and publishes the renewed session, or clears it on rejection. */
async function refreshSession(baseUrl: string): Promise<AuthSession | null> {
  const refreshToken = sessionStore.get()?.refreshToken;
  if (!refreshToken) {
    return null;
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl.replace(/\/+$/, "")}/api/v1/auth/refresh`, {
      method: "POST",
      headers: new Headers({ Accept: "application/json", "Content-Type": "application/json" }),
      body: JSON.stringify({ refreshToken }),
    });
  } catch {
    return null;
  }

  if (!response.ok) {
    // The refresh token is no longer valid: the session cannot be renewed, so it ends here.
    sessionStore.set(null);
    return null;
  }

  const session = (await response.json()) as AuthSession;
  sessionStore.set(session);
  return session;
}

/** Fetches a binary payload; the bearer token travels in the header, never in the URL. */
async function dispatchBlob(url: string, accessToken?: string): Promise<Response> {
  try {
    return await fetch(url, { headers: buildHeaders(accessToken, false) });
  } catch {
    throw new ApiError(0, "NETWORK_ERROR", "The API is unreachable.");
  }
}

/** Default client, pointed at the configured API base URL. */
export const httpClient: HttpClient = createHttpClient(API_BASE_URL);
