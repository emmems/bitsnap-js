import { clientHeaders } from "../client.header";
import { BitsnapApiError } from "../errors";

const DEFAULT_HOST = "https://bitsnap.pl";
const DEFAULT_REFRESH_LEEWAY_SEC = 60;
const DEFAULT_TIMEOUT_MS = 30_000;

export type OAuthClientAuthMethod = "client_secret_basic" | "client_secret_post";
export type OAuthEnvironment = "test" | "live";

export type OAuthTokenContext = {
  /** Bypass the cached token and request a fresh one from the token endpoint. */
  forceRefresh?: boolean;
  signal?: AbortSignal;
};

export type OAuthTokenMetadata = {
  /** Epoch timestamp (ms) when the cached access token expires. */
  expiresAtMs: number;
  scope?: string;
  environment?: OAuthEnvironment;
  projectId?: number | string;
};

export type TokenProvider = {
  /** Returns a valid Bearer access token, refreshing proactively when near expiry. */
  getToken(ctx?: OAuthTokenContext): Promise<string>;
  /** Bound alias of `getToken`, suitable for passing as `createBitsnapClient({ getAccessToken })`. */
  getAccessToken(ctx?: OAuthTokenContext): Promise<string>;
  /** Clears the in-memory token cache and metadata. */
  clearCache(): void;
  /** Returns cached metadata from the last token response (never exposes the token). */
  getMetadata(): OAuthTokenMetadata | undefined;
};

export type OAuthTokenProvider = TokenProvider;

export type OAuthClientCredentialsConfig = {
  clientId: string;
  clientSecret: string;
  /** Optional scopes to request (subset of the app's allowed scopes). */
  scopes?: string[];
  /** Optional RFC 8707 target resource URI (server defaults to `${host}/api/v1`). */
  resource?: string;
  /** Override the token endpoint URL. Default `${host}/oauth/token`. */
  tokenEndpoint?: string;
  /** Bitsnap origin. Default `https://bitsnap.pl`. */
  host?: string;
  /** Proactively refresh this many seconds before expiry. Default 60. */
  refreshLeewaySec?: number;
  /** Client authentication method. Default `"client_secret_basic"`. */
  authMethod?: OAuthClientAuthMethod;
  /** Replace `fetch` (tests, proxies, custom agents). */
  fetch?: typeof fetch;
  /** Abort a token request after this many ms. Default 30000. */
  timeoutMs?: number;
  /** Clock override in epoch milliseconds (primarily for tests). Default `Date.now`. */
  now?: () => number;
};

export type PkcePair = {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
};

export type BuildAuthorizeUrlParams = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod?: "S256";
  state: string;
  scope?: string | readonly string[];
  scopes?: readonly string[];
  resource?: string;
  host?: string;
  authorizationEndpoint?: string;
  extraParams?: Record<string, string>;
};

export type OAuthTokenResponse = {
  accessToken: string;
  tokenType: string;
  expiresIn?: number;
  refreshToken?: string;
  scope?: string;
  environment?: OAuthEnvironment;
  projectId?: number | string;
  /** Raw parsed JSON response from `/oauth/token`. */
  raw: Record<string, unknown>;
};

export type ExchangeCodeParams = {
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
  clientSecret?: string;
  authMethod?: OAuthClientAuthMethod;
  resource?: string;
  host?: string;
  tokenEndpoint?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type RefreshTokenParams = {
  refreshToken: string;
  clientId: string;
  clientSecret?: string;
  authMethod?: OAuthClientAuthMethod;
  scope?: string | readonly string[];
  scopes?: readonly string[];
  resource?: string;
  host?: string;
  tokenEndpoint?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type RevokeTokenParams = {
  token: string;
  tokenTypeHint?: "access_token" | "refresh_token";
  clientId: string;
  clientSecret?: string;
  authMethod?: OAuthClientAuthMethod;
  host?: string;
  revocationEndpoint?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
};

type CachedToken = OAuthTokenMetadata & {
  accessToken: string;
};

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function encodeBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triplet >> 18) & 0x3f];
    out += BASE64_ALPHABET[(triplet >> 12) & 0x3f];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[(triplet >> 6) & 0x3f] : "=";
    out += i + 2 < bytes.length ? BASE64_ALPHABET[triplet & 0x3f] : "=";
  }
  return out;
}

function encodeBase64Url(bytes: Uint8Array): string {
  return encodeBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** RFC 6749 §2.3.1 application/x-www-form-urlencoded encoding for Basic credentials. */
function formUrlEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "+");
}

function basicAuthHeader(clientId: string, clientSecret: string): string {
  const credentials = `${formUrlEncode(clientId)}:${formUrlEncode(clientSecret)}`;
  return `Basic ${encodeBase64(new TextEncoder().encode(credentials))}`;
}

function normalizeHost(host?: string): string {
  return (host ?? DEFAULT_HOST).replace(/\/+$/, "");
}

function normalizeScopes(
  scope?: string | readonly string[],
  scopes?: readonly string[],
): string | undefined {
  const source = scope !== undefined ? scope : scopes;
  if (source == null) return undefined;
  if (typeof source === "string") {
    const trimmed = source.trim();
    return trimmed === "" ? undefined : trimmed;
  }
  const parts = source.map((s) => s.trim()).filter((s) => s.length > 0);
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function assertNonEmptyString(value: unknown, field: string, context: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${context}: ${field} is required.`);
  }
  return value;
}

function assertServerRuntime(context: string): void {
  if (typeof window !== "undefined") {
    throw new Error(
      `${context}: OAuth clientSecret must only be used on the server and is blocked in browser runtimes.`,
    );
  }
}

function requireWebCrypto(): Crypto {
  const c = globalThis.crypto;
  if (
    !c ||
    typeof c.getRandomValues !== "function" ||
    !c.subtle ||
    typeof c.subtle.digest !== "function"
  ) {
    throw new Error(
      "bitsnap-js/oauth: Web Crypto API (globalThis.crypto.subtle and getRandomValues) is required.",
    );
  }
  return c;
}

function deadline(ms: number, signal?: AbortSignal): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`Bitsnap OAuth request timed out after ${ms} ms`)),
    ms,
  );
  const onAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error("Aborted"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("Aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function applyClientAuth(
  params: URLSearchParams,
  headers: Record<string, string>,
  opts: {
    clientId: string;
    clientSecret?: string;
    authMethod?: OAuthClientAuthMethod;
    context: string;
  },
): void {
  const clientId = assertNonEmptyString(opts.clientId, "clientId", opts.context);
  if (opts.clientSecret !== undefined) {
    assertServerRuntime(opts.context);
    const clientSecret = assertNonEmptyString(opts.clientSecret, "clientSecret", opts.context);
    const method = opts.authMethod ?? "client_secret_basic";
    if (method !== "client_secret_basic" && method !== "client_secret_post") {
      throw new Error(
        `${opts.context}: authMethod must be "client_secret_basic" or "client_secret_post".`,
      );
    }
    if (method === "client_secret_basic") {
      headers["Authorization"] = basicAuthHeader(clientId, clientSecret);
    } else {
      params.set("client_id", clientId);
      params.set("client_secret", clientSecret);
    }
    return;
  }
  params.set("client_id", clientId);
}

async function postOAuthForm(
  endpoint: string,
  form: URLSearchParams,
  extraHeaders: Record<string, string>,
  opts: {
    fetch?: typeof fetch;
    signal?: AbortSignal;
    timeoutMs?: number;
  },
): Promise<{ status: number; headers: Headers; parsed: unknown }> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const limit = deadline(timeoutMs, opts.signal);
  let response: Response;
  let text: string;
  try {
    response = await (opts.fetch ?? globalThis.fetch)(endpoint, {
      method: "POST",
      headers: {
        ...clientHeaders,
        ...extraHeaders,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form.toString(),
      signal: limit.signal,
    });
    text = await response.text();
  } finally {
    limit.done();
  }

  let parsed: unknown = text;
  try {
    parsed = text === "" ? {} : JSON.parse(text);
  } catch {}

  if (!response.ok) {
    throw BitsnapApiError.fromResponse(
      response.status,
      parsed,
      response.headers.get("x-request-id") ?? undefined,
      response.headers,
    );
  }

  return { status: response.status, headers: response.headers, parsed };
}

function parseTokenResponse(parsed: unknown, status: number, headers: Headers): OAuthTokenResponse {
  if (parsed == null || typeof parsed !== "object") {
    throw BitsnapApiError.fromResponse(
      status,
      parsed,
      headers.get("x-request-id") ?? undefined,
      headers,
    );
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.access_token !== "string" || obj.access_token.trim() === "") {
    throw new Error("Bitsnap OAuth token response is missing access_token.");
  }
  const expiresIn =
    typeof obj.expires_in === "number" && Number.isFinite(obj.expires_in) && obj.expires_in >= 0
      ? obj.expires_in
      : undefined;
  const environment: OAuthEnvironment | undefined =
    obj.bitsnap_environment === "test" || obj.bitsnap_environment === "live"
      ? obj.bitsnap_environment
      : undefined;
  const projectId =
    typeof obj.bitsnap_project_id === "number" || typeof obj.bitsnap_project_id === "string"
      ? obj.bitsnap_project_id
      : undefined;

  return {
    accessToken: obj.access_token,
    tokenType: typeof obj.token_type === "string" ? obj.token_type : "Bearer",
    ...(expiresIn !== undefined ? { expiresIn } : {}),
    ...(typeof obj.refresh_token === "string" ? { refreshToken: obj.refresh_token } : {}),
    ...(typeof obj.scope === "string" ? { scope: obj.scope } : {}),
    ...(environment !== undefined ? { environment } : {}),
    ...(projectId !== undefined ? { projectId } : {}),
    raw: obj,
  };
}

/**
 * Creates an in-memory OAuth 2.1 `client_credentials` token provider with
 * proactive refresh and single-flight deduplication.
 *
 * Server-side only: throws immediately if called in a browser runtime.
 */
export function createClientCredentialsProvider(
  config: OAuthClientCredentialsConfig,
): TokenProvider {
  const context = "createClientCredentialsProvider";
  assertServerRuntime(context);
  const clientId = assertNonEmptyString(config.clientId, "clientId", context);
  const clientSecret = assertNonEmptyString(config.clientSecret, "clientSecret", context);
  const authMethod = config.authMethod ?? "client_secret_basic";
  if (authMethod !== "client_secret_basic" && authMethod !== "client_secret_post") {
    throw new Error(
      `${context}: authMethod must be "client_secret_basic" or "client_secret_post".`,
    );
  }
  const refreshLeewaySec = config.refreshLeewaySec ?? DEFAULT_REFRESH_LEEWAY_SEC;
  if (
    typeof refreshLeewaySec !== "number" ||
    !Number.isFinite(refreshLeewaySec) ||
    refreshLeewaySec < 0
  ) {
    throw new Error(`${context}: refreshLeewaySec must be a non-negative number.`);
  }
  const host = normalizeHost(config.host);
  const tokenEndpoint = config.tokenEndpoint ?? `${host}/oauth/token`;
  const scopeStr = normalizeScopes(undefined, config.scopes);
  const resource =
    config.resource != null && config.resource.trim() !== ""
      ? config.resource.trim()
      : undefined;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = config.now ?? Date.now;
  const refreshLeewayMs = refreshLeewaySec * 1000;

  let cached: CachedToken | undefined;
  let inflightRefresh: Promise<CachedToken> | undefined;
  let inflightForced = false;
  let generation = 0;

  async function fetchFreshToken(expectedGeneration: number): Promise<CachedToken> {
    assertServerRuntime(context);
    const startedAt = now();
    const form = new URLSearchParams();
    form.set("grant_type", "client_credentials");
    if (scopeStr !== undefined) form.set("scope", scopeStr);
    if (resource !== undefined) form.set("resource", resource);

    const headers: Record<string, string> = {};
    applyClientAuth(form, headers, {
      clientId,
      clientSecret,
      authMethod,
      context,
    });

    const { status, headers: responseHeaders, parsed } = await postOAuthForm(
      tokenEndpoint,
      form,
      headers,
      { fetch: config.fetch, timeoutMs },
    );
    const token = parseTokenResponse(parsed, status, responseHeaders);
    const expiresInSec = token.expiresIn ?? 0;
    const entry: CachedToken = {
      accessToken: token.accessToken,
      expiresAtMs: startedAt + expiresInSec * 1000,
      ...(token.scope !== undefined ? { scope: token.scope } : {}),
      ...(token.environment !== undefined ? { environment: token.environment } : {}),
      ...(token.projectId !== undefined ? { projectId: token.projectId } : {}),
    };
    if (expectedGeneration === generation) {
      cached = entry;
    }
    return entry;
  }

  async function getToken(ctx?: OAuthTokenContext): Promise<string> {
    assertServerRuntime(context);
    if (ctx?.signal?.aborted) {
      throw ctx.signal.reason ?? new Error("Aborted");
    }
    const force = ctx?.forceRefresh === true;
    if (force) {
      cached = undefined;
    } else if (cached != null && now() < cached.expiresAtMs - refreshLeewayMs) {
      return cached.accessToken;
    }
    if (!inflightRefresh || (force && !inflightForced)) {
      if (force) {
        generation += 1;
      }
      const currentGen = generation;
      const pending = fetchFreshToken(currentGen);
      inflightRefresh = pending;
      inflightForced = force;
      pending.then(
        () => {
          if (inflightRefresh === pending) {
            inflightRefresh = undefined;
            inflightForced = false;
          }
        },
        () => {
          if (inflightRefresh === pending) {
            inflightRefresh = undefined;
            inflightForced = false;
          }
        },
      );
    }
    const entry = await raceWithSignal(inflightRefresh, ctx?.signal);
    return entry.accessToken;
  }

  function clearCache(): void {
    generation += 1;
    cached = undefined;
    inflightRefresh = undefined;
    inflightForced = false;
  }

  function getMetadata(): OAuthTokenMetadata | undefined {
    if (!cached) return undefined;
    return {
      expiresAtMs: cached.expiresAtMs,
      ...(cached.scope !== undefined ? { scope: cached.scope } : {}),
      ...(cached.environment !== undefined ? { environment: cached.environment } : {}),
      ...(cached.projectId !== undefined ? { projectId: cached.projectId } : {}),
    };
  }

  return {
    getToken,
    getAccessToken: (ctx?: OAuthTokenContext) => getToken(ctx),
    clearCache,
    getMetadata,
  };
}

/**
 * Generates an OAuth 2.1 PKCE verifier and S256 challenge using Web Crypto.
 * `byteLength` defaults to 32 bytes (43 base64url chars; valid range 32–96).
 */
export async function generatePkce(byteLength = 32): Promise<PkcePair> {
  if (!Number.isInteger(byteLength) || byteLength < 32 || byteLength > 96) {
    throw new RangeError("generatePkce: byteLength must be an integer between 32 and 96.");
  }
  const c = requireWebCrypto();
  const verifierBytes = new Uint8Array(byteLength);
  c.getRandomValues(verifierBytes);
  const codeVerifier = encodeBase64Url(verifierBytes);
  const digest = await c.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier));
  const codeChallenge = encodeBase64Url(new Uint8Array(digest));
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: "S256",
  };
}

/** Builds an OAuth 2.1 `/oauth/authorize` URL with PKCE S256 parameters. */
export function buildAuthorizeUrl(params: BuildAuthorizeUrlParams): string {
  const context = "buildAuthorizeUrl";
  const clientId = assertNonEmptyString(params.clientId, "clientId", context);
  const redirectUri = assertNonEmptyString(params.redirectUri, "redirectUri", context);
  const codeChallenge = assertNonEmptyString(params.codeChallenge, "codeChallenge", context);
  const state = assertNonEmptyString(params.state, "state", context);
  if (params.codeChallengeMethod != null && params.codeChallengeMethod !== "S256") {
    throw new Error(`${context}: codeChallengeMethod must be "S256".`);
  }

  const endpoint = params.authorizationEndpoint ?? `${normalizeHost(params.host)}/oauth/authorize`;
  const url = new URL(endpoint);

  if (params.extraParams) {
    for (const [key, value] of Object.entries(params.extraParams)) {
      url.searchParams.set(key, value);
    }
  }

  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);

  const scopeStr = normalizeScopes(params.scope, params.scopes);
  if (scopeStr !== undefined) url.searchParams.set("scope", scopeStr);
  if (params.resource != null && params.resource.trim() !== "") {
    url.searchParams.set("resource", params.resource.trim());
  }

  return url.toString();
}

/** Exchanges an OAuth 2.1 authorization code + PKCE verifier at `POST /oauth/token`. */
export async function exchangeCode(params: ExchangeCodeParams): Promise<OAuthTokenResponse> {
  const context = "exchangeCode";
  const code = assertNonEmptyString(params.code, "code", context);
  const redirectUri = assertNonEmptyString(params.redirectUri, "redirectUri", context);
  const codeVerifier = assertNonEmptyString(params.codeVerifier, "codeVerifier", context);

  const form = new URLSearchParams();
  form.set("grant_type", "authorization_code");
  form.set("code", code);
  form.set("redirect_uri", redirectUri);
  form.set("code_verifier", codeVerifier);
  if (params.resource != null && params.resource.trim() !== "") {
    form.set("resource", params.resource.trim());
  }

  const headers: Record<string, string> = {};
  applyClientAuth(form, headers, {
    clientId: params.clientId,
    clientSecret: params.clientSecret,
    authMethod: params.authMethod,
    context,
  });

  const endpoint = params.tokenEndpoint ?? `${normalizeHost(params.host)}/oauth/token`;
  const { status, headers: responseHeaders, parsed } = await postOAuthForm(
    endpoint,
    form,
    headers,
    { fetch: params.fetch, signal: params.signal, timeoutMs: params.timeoutMs },
  );
  return parseTokenResponse(parsed, status, responseHeaders);
}

/** Refreshes an OAuth 2.1 token at `POST /oauth/token` with `grant_type=refresh_token`. */
export async function refreshToken(params: RefreshTokenParams): Promise<OAuthTokenResponse> {
  const context = "refreshToken";
  const token = assertNonEmptyString(params.refreshToken, "refreshToken", context);

  const form = new URLSearchParams();
  form.set("grant_type", "refresh_token");
  form.set("refresh_token", token);
  const scopeStr = normalizeScopes(params.scope, params.scopes);
  if (scopeStr !== undefined) form.set("scope", scopeStr);
  if (params.resource != null && params.resource.trim() !== "") {
    form.set("resource", params.resource.trim());
  }

  const headers: Record<string, string> = {};
  applyClientAuth(form, headers, {
    clientId: params.clientId,
    clientSecret: params.clientSecret,
    authMethod: params.authMethod,
    context,
  });

  const endpoint = params.tokenEndpoint ?? `${normalizeHost(params.host)}/oauth/token`;
  const { status, headers: responseHeaders, parsed } = await postOAuthForm(
    endpoint,
    form,
    headers,
    { fetch: params.fetch, signal: params.signal, timeoutMs: params.timeoutMs },
  );
  return parseTokenResponse(parsed, status, responseHeaders);
}

/** Revokes an OAuth 2.1 access or refresh token at `POST /oauth/revoke`. */
export async function revokeToken(params: RevokeTokenParams): Promise<void> {
  const context = "revokeToken";
  const token = assertNonEmptyString(params.token, "token", context);

  const form = new URLSearchParams();
  form.set("token", token);
  if (params.tokenTypeHint !== undefined) {
    form.set("token_type_hint", params.tokenTypeHint);
  }

  const headers: Record<string, string> = {};
  applyClientAuth(form, headers, {
    clientId: params.clientId,
    clientSecret: params.clientSecret,
    authMethod: params.authMethod,
    context,
  });

  const endpoint = params.revocationEndpoint ?? `${normalizeHost(params.host)}/oauth/revoke`;
  await postOAuthForm(endpoint, form, headers, {
    fetch: params.fetch,
    signal: params.signal,
    timeoutMs: params.timeoutMs,
  });
}
