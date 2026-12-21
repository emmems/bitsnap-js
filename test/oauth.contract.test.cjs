const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  createClientCredentialsProvider,
  generatePkce,
  buildAuthorizeUrl,
  exchangeCode,
  refreshToken,
  revokeToken,
} = require("../dist/oauth.js");
const { createBitsnapClient } = require("../dist/client.js");
const { BitsnapBackend } = require("../dist/backend.js");
const { Bitsnap, setCustomHost: setCheckoutHost } = require("../dist/index.js");
const { BitsnapApiError } = require("../dist/errors.js");
const pkg = require("../package.json");

const json = (body, init = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });

function recorder(respond) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const rawBody = init.body;
    let body = rawBody;
    if (typeof rawBody === "string") {
      try {
        body = JSON.parse(rawBody);
      } catch {
        body = rawBody;
      }
    }
    const entry = {
      url: String(url),
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      body,
      rawBody,
      signal: init.signal,
    };
    calls.push(entry);
    return respond(entry, calls.length - 1);
  };
  return { calls, fetch };
}

async function withGlobalFetch(fn, run) {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = fn;
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function withSimulatedBrowser(run) {
  const hadWindow = "window" in globalThis;
  const previousWindow = globalThis.window;
  globalThis.window = {};
  try {
    return await run();
  } finally {
    if (hadWindow) globalThis.window = previousWindow;
    else delete globalThis.window;
  }
}

// ---------------------------------------------------------------------------
// Bundle & runtime safety
// ---------------------------------------------------------------------------

test("bitsnap-js/oauth bundle (CJS + ESM + imported chunks) has zero node:* imports and zero Buffer usage", async () => {
  const distDir = path.join(__dirname, "..", "dist");
  const visited = new Set();
  const queue = ["oauth.mjs", "oauth.js"];

  while (queue.length > 0) {
    const rel = queue.shift();
    if (visited.has(rel)) continue;
    visited.add(rel);
    const content = fs.readFileSync(path.join(distDir, rel), "utf8");
    assert.doesNotMatch(content, /["']node:/, `${rel} must not import node:*`);
    assert.doesNotMatch(content, /\brequire\(["']crypto["']\)/, `${rel} must not require crypto`);
    assert.doesNotMatch(content, /\bBuffer\./, `${rel} must not rely on Node Buffer`);
    for (const match of content.matchAll(/import(?:\s+[\s\S]*?\s+from)?\s+["']\.\/([^"']+)["']/g)) {
      queue.push(match[1]);
    }
  }
  assert.ok(visited.size >= 2);

  // Smoke test ESM entrypoint
  const esm = await import(path.join(distDir, "oauth.mjs"));
  for (const name of [
    "createClientCredentialsProvider",
    "generatePkce",
    "buildAuthorizeUrl",
    "exchangeCode",
    "refreshToken",
    "revokeToken",
  ]) {
    assert.equal(typeof esm[name], "function", `ESM export ${name}`);
  }
});

// ---------------------------------------------------------------------------
// createClientCredentialsProvider
// ---------------------------------------------------------------------------

test("createClientCredentialsProvider uses client_secret_basic with RFC 6749 §2.3.1 encoding", async () => {
  const { calls, fetch } = recorder(() =>
    json({
      access_token: "bsat_m2m_1",
      token_type: "Bearer",
      expires_in: 900,
      scope: "products:read orders:read",
      bitsnap_environment: "live",
      bitsnap_project_id: 42,
    }),
  );

  const provider = createClientCredentialsProvider({
    clientId: "bsm2m_a+b:c d",
    clientSecret: "bscs_s/e=c%r&t!",
    scopes: ["products:read", "orders:read"],
    resource: "https://bitsnap.pl/api/v1",
    host: "https://staging.bitsnap.pl/",
    fetch,
    now: () => 1_700_000_000_000,
  });

  const token = await provider.getToken();
  assert.equal(token, "bsat_m2m_1");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://staging.bitsnap.pl/oauth/token");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers.get("content-type"), "application/x-www-form-urlencoded");
  assert.equal(calls[0].headers.get("x-bitsnap-client"), `bitsnap-js@${pkg.version}`);

  const authHeader = calls[0].headers.get("authorization");
  assert.ok(authHeader && authHeader.startsWith("Basic "));
  const decoded = Buffer.from(authHeader.slice("Basic ".length), "base64").toString("utf8");
  const sep = decoded.indexOf(":");
  assert.ok(sep > 0);
  const decodedId = decodeURIComponent(decoded.slice(0, sep).replace(/\+/g, " "));
  const decodedSecret = decodeURIComponent(decoded.slice(sep + 1).replace(/\+/g, " "));
  assert.equal(decodedId, "bsm2m_a+b:c d");
  assert.equal(decodedSecret, "bscs_s/e=c%r&t!");

  const params = new URLSearchParams(calls[0].rawBody);
  assert.equal(params.get("grant_type"), "client_credentials");
  assert.equal(params.get("scope"), "products:read orders:read");
  assert.equal(params.get("resource"), "https://bitsnap.pl/api/v1");
  assert.equal(params.get("client_id"), null);
  assert.equal(params.get("client_secret"), null);

  const meta = provider.getMetadata();
  assert.deepEqual(meta, {
    expiresAtMs: 1_700_000_900_000,
    scope: "products:read orders:read",
    environment: "live",
    projectId: 42,
  });
  assert.equal("accessToken" in meta, false, "getMetadata must not leak accessToken");
});

test("createClientCredentialsProvider supports client_secret_post", async () => {
  const { calls, fetch } = recorder(() =>
    json({ access_token: "bsat_post_1", token_type: "Bearer", expires_in: 900 }),
  );

  const provider = createClientCredentialsProvider({
    clientId: "bsm2m_1",
    clientSecret: "bscs_secret",
    authMethod: "client_secret_post",
    tokenEndpoint: "https://auth.example/token",
    fetch,
  });

  assert.equal(await provider.getToken(), "bsat_post_1");
  assert.equal(calls[0].url, "https://auth.example/token");
  assert.equal(calls[0].headers.get("authorization"), null);
  const params = new URLSearchParams(calls[0].rawBody);
  assert.equal(params.get("grant_type"), "client_credentials");
  assert.equal(params.get("client_id"), "bsm2m_1");
  assert.equal(params.get("client_secret"), "bscs_secret");
});

test("createClientCredentialsProvider caches, refreshes proactively before leeway, and clearCache resets state", async () => {
  let clock = 1_700_000_000_000;
  let seq = 0;
  const { calls, fetch } = recorder(() => {
    seq += 1;
    return json({
      access_token: `bsat_tok_${seq}`,
      token_type: "Bearer",
      expires_in: 300,
      bitsnap_environment: "test",
    });
  });

  const provider = createClientCredentialsProvider({
    clientId: "bsm2m_1",
    clientSecret: "bscs_1",
    refreshLeewaySec: 60,
    fetch,
    now: () => clock,
  });

  assert.equal(provider.getMetadata(), undefined);
  assert.equal(await provider.getToken(), "bsat_tok_1");
  assert.equal(calls.length, 1);

  // 239s elapsed (61s left > 60s leeway): served from cache
  clock += 239_000;
  assert.equal(await provider.getToken(), "bsat_tok_1");
  assert.equal(calls.length, 1);

  // 240s elapsed (60s left <= 60s leeway): proactive refresh triggers
  clock += 1_000;
  assert.equal(await provider.getToken(), "bsat_tok_2");
  assert.equal(calls.length, 2);

  // clearCache forces a fresh fetch and clears metadata
  provider.clearCache();
  assert.equal(provider.getMetadata(), undefined);
  assert.equal(await provider.getToken(), "bsat_tok_3");
  assert.equal(calls.length, 3);
});

test("createClientCredentialsProvider single-flight lock deduplicates concurrent callers", async () => {
  let resolveFetch;
  let fetchCount = 0;
  const fetch = () => {
    fetchCount += 1;
    return new Promise((resolve) => {
      resolveFetch = () =>
        resolve(
          json({
            access_token: `bsat_shared_${fetchCount}`,
            token_type: "Bearer",
            expires_in: 900,
          }),
        );
    });
  };

  const provider = createClientCredentialsProvider({
    clientId: "bsm2m_1",
    clientSecret: "bscs_1",
    fetch,
  });

  const promises = Array.from({ length: 10 }, () => provider.getToken());
  assert.equal(fetchCount, 1, "10 concurrent callers must issue only 1 token request");
  resolveFetch();
  const tokens = await Promise.all(promises);
  assert.deepEqual(tokens, Array(10).fill("bsat_shared_1"));
});

test("createClientCredentialsProvider clears inflightRefresh on rejection so subsequent call retries cleanly", async () => {
  let fetchCount = 0;
  const fetch = async () => {
    fetchCount += 1;
    if (fetchCount === 1) {
      return json(
        { error: "temporarily_unavailable", error_description: "Try again" },
        { status: 503 },
      );
    }
    return json({
      access_token: `bsat_recovered_${fetchCount}`,
      token_type: "Bearer",
      expires_in: 900,
    });
  };

  const provider = createClientCredentialsProvider({
    clientId: "bsm2m_1",
    clientSecret: "bscs_1",
    fetch,
  });

  const [r1, r2] = await Promise.allSettled([provider.getToken(), provider.getToken()]);
  assert.equal(fetchCount, 1);
  assert.equal(r1.status, "rejected");
  assert.equal(r2.status, "rejected");
  assert.ok(r1.reason instanceof BitsnapApiError);
  assert.equal(r1.reason.status, 503);

  // Subsequent call must retry cleanly instead of reusing the rejected promise
  const recovered = await provider.getToken();
  assert.equal(recovered, "bsat_recovered_2");
  assert.equal(fetchCount, 2);
});

test("createClientCredentialsProvider isolates sibling AbortSignals on a shared flight", async () => {
  let resolveFetch;
  let fetchCount = 0;
  const fetch = () => {
    fetchCount += 1;
    return new Promise((resolve) => {
      resolveFetch = () =>
        resolve(
          json({
            access_token: "bsat_isolated_shared",
            token_type: "Bearer",
            expires_in: 900,
          }),
        );
    });
  };

  const provider = createClientCredentialsProvider({
    clientId: "bsm2m_1",
    clientSecret: "bscs_1",
    fetch,
  });

  const ac1 = new AbortController();
  const ac2 = new AbortController();
  const ac3 = new AbortController();

  const p1 = provider.getToken({ signal: ac1.signal });
  const p2 = provider.getToken({ signal: ac2.signal });
  const p3 = provider.getToken({ signal: ac3.signal });
  assert.equal(fetchCount, 1);

  // Caller 1 aborting must not cancel the shared fetch or sibling callers
  ac1.abort(new Error("caller 1 canceled"));
  await assert.rejects(() => p1, /caller 1 canceled/);

  // Caller 3 aborting also rejects only Caller 3
  ac3.abort(new Error("caller 3 canceled"));
  await assert.rejects(() => p3, /caller 3 canceled/);

  resolveFetch();
  assert.equal(await p2, "bsat_isolated_shared");
  assert.equal(fetchCount, 1);

  // Pre-aborted signal rejects without touching cache or network
  const preAborted = new AbortController();
  preAborted.abort(new Error("already aborted"));
  await assert.rejects(
    () => provider.getToken({ forceRefresh: true, signal: preAborted.signal }),
    /already aborted/,
  );
  assert.equal(fetchCount, 1);
  assert.equal(await provider.getToken(), "bsat_isolated_shared");
});

test("createClientCredentialsProvider forceRefresh clears stale cache, supersedes non-force flight, and deduplicates concurrent forced callers", async () => {
  const resolvers = [];
  const fetch = () =>
    new Promise((resolve) => {
      const idx = resolvers.length + 1;
      resolvers.push(() =>
        resolve(
          json({
            access_token: `bsat_tok_${idx}`,
            token_type: "Bearer",
            expires_in: 900,
          }),
        ),
      );
    });

  const provider = createClientCredentialsProvider({
    clientId: "bsm2m_1",
    clientSecret: "bscs_1",
    fetch,
  });

  // 1. Non-force flight starts (#1), then forceRefresh arrives before #1 resolves
  const nonForceInitial = provider.getToken();
  assert.equal(resolvers.length, 1);

  // forceRefresh must NOT reuse the older non-force flight (#1); starts forced flight (#2)
  const forcedA = provider.getToken({ forceRefresh: true });
  // Concurrent forceRefresh must deduplicate onto forced flight (#2)
  const forcedB = provider.getToken({ forceRefresh: true });
  // Concurrent non-force caller arriving during forced flight also joins #2
  const nonForceDuringForced = provider.getToken();
  assert.equal(resolvers.length, 2, "must start 1 forced refresh and deduplicate concurrent forced callers");

  // Resolve forced flight (#2) FIRST, then resolve superseded non-force flight (#1) AFTER
  resolvers[1]();
  assert.equal(await forcedA, "bsat_tok_2");
  assert.equal(await forcedB, "bsat_tok_2");
  assert.equal(await nonForceDuringForced, "bsat_tok_2");

  // Superseded non-force flight (#1) settling later must NOT overwrite cache with stale bsat_tok_1
  resolvers[0]();
  assert.equal(await nonForceInitial, "bsat_tok_1");
  assert.equal(await provider.getToken(), "bsat_tok_2", "cache must keep newer forced token");
  assert.equal(resolvers.length, 2);

  // 2. With a fresh cached token (bsat_tok_2), forceRefresh immediately clears cache so
  //    concurrent non-force callers do NOT receive the stale rejected token
  const forcedC = provider.getToken({ forceRefresh: true });
  assert.equal(resolvers.length, 3);
  const nonForceWhileRefreshing = provider.getToken();
  const forcedD = provider.getToken({ forceRefresh: true });
  assert.equal(resolvers.length, 3, "concurrent forced & non-force callers share the forced flight");

  resolvers[2]();
  assert.equal(await forcedC, "bsat_tok_3");
  assert.equal(await nonForceWhileRefreshing, "bsat_tok_3");
  assert.equal(await forcedD, "bsat_tok_3");
});

test("createClientCredentialsProvider throws in browser runtimes without sending clientSecret", async () => {
  let called = false;
  const fetch = async () => {
    called = true;
    return json({ access_token: "bsat_x", expires_in: 900 });
  };

  await withSimulatedBrowser(async () => {
    assert.throws(
      () =>
        createClientCredentialsProvider({
          clientId: "bsm2m_1",
          clientSecret: "bscs_secret",
          fetch,
        }),
      /browser/i,
    );
  });
  assert.equal(called, false);
});

test("createClientCredentialsProvider maps RFC 6749 OAuth errors via BitsnapApiError", async () => {
  const { fetch } = recorder(() =>
    json(
      {
        error: "invalid_client",
        error_description: "Client secret has been revoked.",
      },
      {
        status: 401,
        headers: {
          "Content-Type": "application/json",
          "X-Request-ID": "req-oauth-1",
          "WWW-Authenticate": 'Basic realm="bitsnap-oauth"',
        },
      },
    ),
  );

  const provider = createClientCredentialsProvider({
    clientId: "bsm2m_1",
    clientSecret: "bscs_revoked",
    fetch,
  });

  await assert.rejects(
    () => provider.getToken(),
    (error) => {
      assert.ok(error instanceof BitsnapApiError);
      assert.equal(error.status, 401);
      assert.equal(error.reason, "invalid_client");
      assert.equal(error.code, "INVALID_CLIENT");
      assert.equal(error.detail, "Client secret has been revoked.");
      assert.equal(error.requestId, "req-oauth-1");
      assert.match(error.message, /401 \(invalid_client\): Client secret has been revoked\./);
      return true;
    },
  );
});

// ---------------------------------------------------------------------------
// PKCE helpers
// ---------------------------------------------------------------------------

test("generatePkce produces RFC 7636 S256 verifier and matching SHA-256 challenge", async () => {
  const pkce = await generatePkce();
  assert.equal(pkce.codeChallengeMethod, "S256");
  assert.equal(pkce.codeVerifier.length, 43);
  assert.match(pkce.codeVerifier, /^[A-Za-z0-9_-]+$/);
  assert.match(pkce.codeChallenge, /^[A-Za-z0-9_-]+$/);

  const expectedChallenge = crypto
    .createHash("sha256")
    .update(pkce.codeVerifier, "utf8")
    .digest("base64url");
  assert.equal(pkce.codeChallenge, expectedChallenge);

  await assert.rejects(() => generatePkce(16), RangeError);
  await assert.rejects(() => generatePkce(97), RangeError);
});

test("buildAuthorizeUrl builds OAuth 2.1 /oauth/authorize URL with PKCE S256", () => {
  const raw = buildAuthorizeUrl({
    clientId: "cli_123",
    redirectUri: "http://127.0.0.1:4123/callback",
    codeChallenge: "challenge_abc",
    state: "csrf_xyz",
    scope: ["products:read", "offline_access"],
    resource: "https://bitsnap.pl/api/v1",
    host: "https://bitsnap.pl/",
  });

  const url = new URL(raw);
  assert.equal(url.origin + url.pathname, "https://bitsnap.pl/oauth/authorize");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("client_id"), "cli_123");
  assert.equal(url.searchParams.get("redirect_uri"), "http://127.0.0.1:4123/callback");
  assert.equal(url.searchParams.get("code_challenge"), "challenge_abc");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("state"), "csrf_xyz");
  assert.equal(url.searchParams.get("scope"), "products:read offline_access");
  assert.equal(url.searchParams.get("resource"), "https://bitsnap.pl/api/v1");
});

test("exchangeCode, refreshToken and revokeToken support public and confidential clients", async () => {
  const { calls, fetch } = recorder((call) => {
    if (call.url.endsWith("/oauth/revoke")) {
      return new Response("", { status: 200 });
    }
    return json({
      access_token: "bsat_pkce_1",
      refresh_token: "bsrt_pkce_1",
      token_type: "Bearer",
      expires_in: 3600,
      scope: "products:read offline_access",
      bitsnap_environment: "test",
      bitsnap_project_id: 7,
    });
  });

  // Public PKCE code exchange
  const exchanged = await exchangeCode({
    code: "code_123",
    clientId: "pub_client",
    redirectUri: "http://127.0.0.1:4123/callback",
    codeVerifier: "verifier_123",
    resource: "https://bitsnap.pl/api/v1",
    fetch,
  });
  assert.equal(exchanged.accessToken, "bsat_pkce_1");
  assert.equal(exchanged.refreshToken, "bsrt_pkce_1");
  assert.equal(exchanged.expiresIn, 3600);
  assert.equal(exchanged.environment, "test");
  assert.equal(exchanged.projectId, 7);
  const exParams = new URLSearchParams(calls[0].rawBody);
  assert.equal(exParams.get("grant_type"), "authorization_code");
  assert.equal(exParams.get("code"), "code_123");
  assert.equal(exParams.get("code_verifier"), "verifier_123");
  assert.equal(exParams.get("client_id"), "pub_client");
  assert.equal(calls[0].headers.get("authorization"), null);

  // Refresh token
  const refreshed = await refreshToken({
    refreshToken: "bsrt_pkce_1",
    clientId: "pub_client",
    scope: ["products:read"],
    fetch,
  });
  assert.equal(refreshed.accessToken, "bsat_pkce_1");
  const refParams = new URLSearchParams(calls[1].rawBody);
  assert.equal(refParams.get("grant_type"), "refresh_token");
  assert.equal(refParams.get("refresh_token"), "bsrt_pkce_1");
  assert.equal(refParams.get("scope"), "products:read");

  // Revoke public client
  await revokeToken({
    token: "bsrt_pkce_1",
    tokenTypeHint: "refresh_token",
    clientId: "pub_client",
    fetch,
  });
  assert.equal(calls[2].url, "https://bitsnap.pl/oauth/revoke");
  const revPublic = new URLSearchParams(calls[2].rawBody);
  assert.equal(revPublic.get("token"), "bsrt_pkce_1");
  assert.equal(revPublic.get("token_type_hint"), "refresh_token");
  assert.equal(revPublic.get("client_id"), "pub_client");
  assert.equal(calls[2].headers.get("authorization"), null);

  // Revoke confidential client
  await revokeToken({
    token: "bsat_m2m_1",
    tokenTypeHint: "access_token",
    clientId: "bsm2m_1",
    clientSecret: "bscs_1",
    fetch,
  });
  const revConf = new URLSearchParams(calls[3].rawBody);
  assert.equal(revConf.get("token"), "bsat_m2m_1");
  assert.equal(revConf.get("client_id"), null);
  assert.ok(calls[3].headers.get("authorization").startsWith("Basic "));

  // Browser guard blocks confidential clientSecret in revokeToken too
  await withSimulatedBrowser(async () => {
    await assert.rejects(
      () =>
        revokeToken({
          token: "bsat_m2m_1",
          clientId: "bsm2m_1",
          clientSecret: "bscs_1",
          fetch,
        }),
      /browser/i,
    );
  });
});

// ---------------------------------------------------------------------------
// createBitsnapClient auth variants, 401 retry, Idempotency-Key & resolveEnvironment
// ---------------------------------------------------------------------------

test("createBitsnapClient enforces mutually exclusive auth and preserves /apiKey is required/", () => {
  assert.throws(() => createBitsnapClient({ apiKey: "" }), /apiKey is required/);
  assert.throws(() => createBitsnapClient({}), /apiKey is required/);
  assert.throws(
    () => createBitsnapClient({ apiKey: "bs_test_1", accessToken: "bsat_1" }),
    /only one authentication method/,
  );
  assert.throws(
    () =>
      createBitsnapClient({
        apiKey: "bs_test_1",
        oauth: { clientId: "c", clientSecret: "s" },
      }),
    /only one authentication method/,
  );
  assert.throws(
    () => createBitsnapClient({ accessToken: "bsat_1", getAccessToken: () => "bsat_2" }),
    /only one authentication method/,
  );
  assert.throws(() => createBitsnapClient({ accessToken: "" }), /accessToken/);
  assert.throws(() => createBitsnapClient({ getAccessToken: "not-a-fn" }), /getAccessToken/);
});

test("createBitsnapClient strips case-insensitive Authorization from client and per-call headers", async () => {
  const { calls, fetch } = recorder(() => json({ products: [], nextCursor: "" }));
  const client = createBitsnapClient({
    accessToken: "bsat_real",
    headers: {
      "X-Default": "yes",
      authorization: "Bearer evil-default",
    },
    fetch,
  });

  await client.products.list(
    { limit: 5 },
    {
      headers: {
        "X-Trace-Id": "trace-42",
        AUTHORIZATION: "Bearer evil-call",
        Authorization: "Bearer evil-call-2",
      },
    },
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.get("authorization"), "Bearer bsat_real");
  assert.equal(calls[0].headers.get("x-default"), "yes");
  assert.equal(calls[0].headers.get("x-trace-id"), "trace-42");
});

test("createBitsnapClient retries once on 401 for oauth and reuses exact Idempotency-Key on writes", async () => {
  let tokenCounter = 0;
  let apiAttempts = 0;

  const { calls, fetch } = recorder((call) => {
    if (call.url.endsWith("/oauth/token")) {
      tokenCounter += 1;
      return json({
        access_token: `bsat_m2m_${tokenCounter}`,
        token_type: "Bearer",
        expires_in: 900,
        bitsnap_environment: "test",
      });
    }
    apiAttempts += 1;
    if (apiAttempts === 1) {
      return json(
        { code: "unauthenticated", message: "[unauthenticated] Token expired." },
        { status: 401 },
      );
    }
    return json({ url: "https://pay.example/1", orderId: "ord_1", environment: "ENVIRONMENT_TEST" });
  });

  const client = createBitsnapClient({
    oauth: { clientId: "bsm2m_1", clientSecret: "bscs_1" },
    host: "https://api.example",
    fetch,
  });

  const res = await client.checkout.createCheckoutLink({
    items: [{ productId: "prodv2_1", quantity: 1 }],
    successUrl: "https://shop.example/thanks",
  });
  assert.equal(res.orderId, "ord_1");

  const tokenCalls = calls.filter((c) => c.url.endsWith("/oauth/token"));
  const apiCalls = calls.filter((c) => !c.url.endsWith("/oauth/token"));
  assert.equal(tokenCalls.length, 2, "initial token + 1 forced refresh on 401");
  assert.equal(apiCalls.length, 2, "initial attempt + 1 retry");
  assert.equal(apiCalls[0].headers.get("authorization"), "Bearer bsat_m2m_1");
  assert.equal(apiCalls[1].headers.get("authorization"), "Bearer bsat_m2m_2");

  const key1 = apiCalls[0].headers.get("idempotency-key");
  const key2 = apiCalls[1].headers.get("idempotency-key");
  assert.ok(key1, "auto-generated Idempotency-Key must be set");
  assert.equal(key1, key2, "401 retry MUST reuse the exact same Idempotency-Key");
});

test("createBitsnapClient retries at most once on 401 with getAccessToken and does not retry static accessToken", async () => {
  const refreshFlags = [];
  const { calls, fetch } = recorder(() =>
    json({ code: "unauthenticated", message: "[unauthenticated] Still invalid." }, { status: 401 }),
  );

  const dynamicClient = createBitsnapClient({
    getAccessToken: (ctx) => {
      refreshFlags.push(Boolean(ctx?.forceRefresh));
      return ctx?.forceRefresh ? "bsat_new" : "bsat_old";
    },
    fetch,
  });

  await assert.rejects(
    () => dynamicClient.account.get(),
    (error) => error instanceof BitsnapApiError && error.status === 401,
  );
  assert.deepEqual(refreshFlags, [false, true]);
  assert.equal(calls.length, 2);

  // Static accessToken must NOT retry on 401
  const staticRec = recorder(() =>
    json({ code: "unauthenticated", message: "[unauthenticated] Denied." }, { status: 401 }),
  );
  const staticClient = createBitsnapClient({
    accessToken: "bsat_static",
    fetch: staticRec.fetch,
  });
  await assert.rejects(
    () => staticClient.account.get(),
    (error) => error instanceof BitsnapApiError && error.status === 401,
  );
  assert.equal(staticRec.calls.length, 1);
});

test("createBitsnapClient environment & resolveEnvironment() use bitsnap_environment (0 extra RTT) or GetAccount fallback", async () => {
  // 1. M2M client: uses bitsnap_environment from /oauth/token with ZERO GetAccount RTT
  const m2mRec = recorder((call) => {
    if (call.url.endsWith("/oauth/token")) {
      return json({
        access_token: "bsat_m2m_env",
        token_type: "Bearer",
        expires_in: 900,
        bitsnap_environment: "live",
      });
    }
    throw new Error(`unexpected RPC ${call.url}`);
  });
  const m2mClient = createBitsnapClient({
    oauth: { clientId: "bsm2m_1", clientSecret: "bscs_1" },
    fetch: m2mRec.fetch,
  });
  assert.equal(m2mClient.environment, undefined);
  assert.equal(await m2mClient.resolveEnvironment(), "live");
  assert.equal(await m2mClient.resolveEnvironment(), "live");
  assert.equal(m2mRec.calls.length, 1, "only /oauth/token called, zero GetAccount RTT");

  // 2. Raw accessToken without explicit environment: falls back to AccountService.GetAccount and caches
  const tokenRec = recorder(() =>
    json({
      projectId: "proj_1",
      projectName: "Shop",
      environment: "ENVIRONMENT_TEST",
      credentialType: "CREDENTIAL_TYPE_OAUTH",
      scopes: ["products:read"],
      canWrite: false,
    }),
  );
  const tokenClient = createBitsnapClient({
    accessToken: "bsat_raw",
    fetch: tokenRec.fetch,
  });
  assert.equal(tokenClient.environment, undefined);
  assert.equal(await tokenClient.resolveEnvironment(), "test");
  assert.equal(await tokenClient.resolveEnvironment(), "test");
  assert.equal(tokenRec.calls.length, 1, "GetAccount result must be cached");
  assert.match(tokenRec.calls[0].url, /AccountService\/GetAccount$/);

  // 3. Explicit environment hint: zero network calls
  const hintRec = recorder(() => {
    throw new Error("should not call fetch");
  });
  const hintClient = createBitsnapClient({
    accessToken: "bsat_raw",
    environment: "live",
    fetch: hintRec.fetch,
  });
  assert.equal(hintClient.environment, "live");
  assert.equal(await hintClient.resolveEnvironment(), "live");
  assert.equal(hintRec.calls.length, 0);
});

test("createBitsnapClient resolveEnvironment() isolates sibling AbortSignals across shared flight", async () => {
  // 1. GetAccount fallback path: Caller 1 aborts -> Caller 2 still resolves; Caller 2 aborts -> Caller 1 still resolves
  let resolveAccount;
  let accountFetchCount = 0;
  let receivedSignal;
  const accountFetch = (_url, init) => {
    accountFetchCount += 1;
    receivedSignal = init?.signal;
    return new Promise((resolve, reject) => {
      if (init?.signal?.aborted) {
        reject(init.signal.reason ?? new Error("Aborted"));
        return;
      }
      init?.signal?.addEventListener(
        "abort",
        () => reject(init.signal.reason ?? new Error("Aborted")),
        { once: true },
      );
      resolveAccount = () =>
        resolve(
          json({
            projectId: "proj_1",
            projectName: "Shop",
            environment: "ENVIRONMENT_TEST",
            credentialType: "CREDENTIAL_TYPE_OAUTH",
            scopes: [],
            canWrite: false,
          }),
        );
    });
  };

  const tokenClient = createBitsnapClient({
    accessToken: "bsat_raw",
    fetch: accountFetch,
  });

  const ac1 = new AbortController();
  const ac2 = new AbortController();
  const ac3 = new AbortController();

  const p1 = tokenClient.resolveEnvironment({ signal: ac1.signal });
  const p2 = tokenClient.resolveEnvironment({ signal: ac2.signal });
  const p3 = tokenClient.resolveEnvironment({ signal: ac3.signal });
  assert.equal(accountFetchCount, 1);

  // Caller 1 aborts -> must NOT abort the shared fetch or Caller 2
  ac1.abort(new Error("caller 1 aborted"));
  await assert.rejects(() => p1, /caller 1 aborted/);
  assert.equal(receivedSignal?.aborted, false, "underlying GetAccount request must not be aborted");

  // Caller 3 aborts -> only Caller 3 rejects
  ac3.abort(new Error("caller 3 aborted"));
  await assert.rejects(() => p3, /caller 3 aborted/);

  resolveAccount();
  assert.equal(await p2, "test");
  assert.equal(accountFetchCount, 1);

  // Pre-aborted signal rejects even when cached
  const preAborted = new AbortController();
  preAborted.abort(new Error("already canceled"));
  await assert.rejects(
    () => tokenClient.resolveEnvironment({ signal: preAborted.signal }),
    /already canceled/,
  );

  // 2. OAuth token metadata path: Caller 1 aborts -> Caller 2 still resolves "live"
  let resolveToken;
  let tokenFetchCount = 0;
  const oauthFetch = () => {
    tokenFetchCount += 1;
    return new Promise((resolve) => {
      resolveToken = () =>
        resolve(
          json({
            access_token: "bsat_m2m_live",
            token_type: "Bearer",
            expires_in: 900,
            bitsnap_environment: "live",
          }),
        );
    });
  };

  const m2mClient = createBitsnapClient({
    oauth: { clientId: "bsm2m_1", clientSecret: "bscs_1" },
    fetch: oauthFetch,
  });

  const mAc1 = new AbortController();
  const mAc2 = new AbortController();
  const mp1 = m2mClient.resolveEnvironment({ signal: mAc1.signal });
  const mp2 = m2mClient.resolveEnvironment({ signal: mAc2.signal });
  assert.equal(tokenFetchCount, 1);

  mAc1.abort(new Error("m2m caller 1 aborted"));
  await assert.rejects(() => mp1, /m2m caller 1 aborted/);

  resolveToken();
  assert.equal(await mp2, "live");
  assert.equal(tokenFetchCount, 1);
});

// ---------------------------------------------------------------------------
// BitsnapBackend.setAuth
// ---------------------------------------------------------------------------

test("BitsnapBackend.setAuth caches OAuth token across API & sendNotification calls and retries sendNotification on 401", async () => {
  let tokenSeq = 0;
  let notifyAttempts = 0;
  const rec = recorder((call) => {
    if (call.url.endsWith("/oauth/token")) {
      tokenSeq += 1;
      return json({
        access_token: `bsat_backend_${tokenSeq}`,
        token_type: "Bearer",
        expires_in: 900,
        bitsnap_environment: "test",
      });
    }
    if (call.url.endsWith("ProductsService/GetProduct")) {
      return json({
        product: {
          id: "prodv2_1",
          name: "Ebook",
          status: "PRODUCT_STATUS_PUBLISHED",
          price: { amount: 4900, currency: "PLN" },
          images: [],
          variants: [],
          revision: 1,
        },
      });
    }
    if (call.url.endsWith("ProductsService/ListProducts")) {
      return json({
        products: [
          {
            id: "prodv2_draft",
            name: "Draft Ebook",
            status: "PRODUCT_STATUS_DRAFT",
            price: { amount: 1900, currency: "PLN" },
            images: [],
            variants: [],
            revision: 1,
          },
        ],
        nextCursor: "",
      });
    }
    if (call.url.endsWith("/api/notification/send")) {
      notifyAttempts += 1;
      if (notifyAttempts === 1) {
        return json({ error: "unauthorized" }, { status: 401 });
      }
      return json({ ok: true });
    }
    throw new Error(`unexpected URL ${call.url}`);
  });

  await BitsnapBackend.setCustomHost("https://backend-test.example");
  await BitsnapBackend.setAuth({
    oauth: { clientId: "bsm2m_be", clientSecret: "bscs_be" },
  });

  try {
    await withGlobalFetch(rec.fetch, async () => {
      // 2 managed product calls + getProducts(includeDrafts) -> only 1 /oauth/token fetch; per-call headers forwarded, auth stripped
      await BitsnapBackend.getManagedProduct("proj_1", "prodv2_1", {
        headers: { "X-Custom": "one", authorization: "Bearer spoof" },
      });
      await BitsnapBackend.getManagedProduct("proj_1", "prodv2_1", {
        headers: { "X-Custom": "two" },
      });
      const drafts = await BitsnapBackend.getProducts("proj_1", 10, 0, undefined, {
        includeDrafts: true,
      });
      assert.equal(drafts.data.result[0].id, "prodv2_draft");

      const tokenCallsBeforeNotify = rec.calls.filter((c) => c.url.endsWith("/oauth/token"));
      assert.equal(tokenCallsBeforeNotify.length, 1, "OAuth token must be cached across BitsnapBackend calls");
      assert.equal(rec.calls[1].headers.get("authorization"), "Bearer bsat_backend_1");
      assert.equal(rec.calls[1].headers.get("x-custom"), "one");
      assert.equal(rec.calls[2].headers.get("authorization"), "Bearer bsat_backend_1");
      assert.equal(rec.calls[2].headers.get("x-custom"), "two");
      assert.equal(rec.calls[3].headers.get("authorization"), "Bearer bsat_backend_1");

      // sendNotification reuses the cached token first, gets 401, refreshes once, and succeeds
      const status = await BitsnapBackend.sendNotification(
        { to: ["buyer@example.com"], title: "Order confirmed", type: "email" },
        { headers: { "X-Notify": "yes", Authorization: "Bearer spoof" } },
      );
      assert.equal(status, "success");

      const notifyCalls = rec.calls.filter((c) => c.url.endsWith("/api/notification/send"));
      assert.equal(notifyCalls.length, 2);
      assert.equal(notifyCalls[0].headers.get("authorization"), "Bearer bsat_backend_1");
      assert.equal(notifyCalls[1].headers.get("authorization"), "Bearer bsat_backend_2");
      assert.equal(notifyCalls[1].headers.get("x-notify"), "yes");

      // Changing host invalidates the cached client & OAuth token provider
      await BitsnapBackend.setCustomHost("https://backend-test-2.example");
      await BitsnapBackend.getManagedProduct("proj_1", "prodv2_1");
      const tokenCallsAfterHost = rec.calls.filter((c) => c.url.endsWith("/oauth/token"));
      assert.equal(tokenCallsAfterHost.length, 3);
      assert.equal(tokenCallsAfterHost[2].url, "https://backend-test-2.example/oauth/token");
    });
  } finally {
    await BitsnapBackend.setCustomHost("https://bitsnap.pl");
    await BitsnapBackend.setApiKey("");
  }
});

test("BitsnapBackend.setAuth validates mutual exclusivity and auth shapes", async () => {
  try {
    await assert.rejects(() => BitsnapBackend.setAuth(null), /apiKey is required/);
    await assert.rejects(() => BitsnapBackend.setAuth({}), /apiKey is required/);
    await assert.rejects(
      () => BitsnapBackend.setAuth({ apiKey: "bs_test_1", accessToken: "bsat_1" }),
      /only one authentication method/,
    );
    await assert.rejects(
      () =>
        BitsnapBackend.setAuth({
          apiKey: "bs_test_1",
          oauth: { clientId: "c", clientSecret: "s" },
        }),
      /only one authentication method/,
    );
    await assert.rejects(
      () => BitsnapBackend.setAuth({ accessToken: "bsat_1", getAccessToken: () => "bsat_2" }),
      /only one authentication method/,
    );
    await assert.rejects(() => BitsnapBackend.setAuth({ apiKey: "   " }), /apiKey/);
    await assert.rejects(() => BitsnapBackend.setAuth({ accessToken: "" }), /accessToken/);
    await assert.rejects(() => BitsnapBackend.setAuth({ accessToken: "  \t " }), /accessToken/);
    await assert.rejects(() => BitsnapBackend.setAuth({ getAccessToken: "not-a-fn" }), /getAccessToken/);
    await assert.rejects(() => BitsnapBackend.setAuth({ oauth: null }), /oauth/);
    await assert.rejects(
      () => BitsnapBackend.setAuth({ oauth: { clientId: "", clientSecret: "s" } }),
      /clientId/,
    );
    await assert.rejects(
      () => BitsnapBackend.setAuth({ oauth: { clientId: "c", clientSecret: "   " } }),
      /clientSecret/,
    );
  } finally {
    await BitsnapBackend.setApiKey("");
  }
});

// ---------------------------------------------------------------------------
// Bitsnap.createCheckout
// ---------------------------------------------------------------------------

test("Bitsnap.createCheckout does not mutate input, retries 401 with getAccessToken, and throws BitsnapApiError", async () => {
  setCheckoutHost("https://checkout-test.example");
  try {
    // 1. No mutation + 401 retry with getAccessToken
    let attempts = 0;
    const refreshCalls = [];
    const rec = recorder(() => {
      attempts += 1;
      if (attempts === 1) {
        return json({ error: "invalid_token", error_description: "Token expired" }, { status: 401 });
      }
      return json({ url: "https://pay.example/session-1" });
    });

    const input = {
      items: [{ id: "prodv2_1", quantity: 1 }],
      getAccessToken: (ctx) => {
        refreshCalls.push(Boolean(ctx?.forceRefresh));
        return ctx?.forceRefresh ? "bsat_fresh" : "bsat_stale";
      },
      testMode: true,
    };

    const result = await withGlobalFetch(rec.fetch, () =>
      Bitsnap.createCheckout("proj_1", input),
    );
    assert.deepEqual(result, { status: "ok", redirectURL: "https://pay.example/session-1" });
    assert.equal(typeof input.getAccessToken, "function", "caller input must not be mutated");
    assert.equal(input.testMode, true, "caller input testMode must not be deleted");
    assert.deepEqual(refreshCalls, [false, true]);
    assert.equal(rec.calls.length, 2);
    assert.equal(rec.calls[0].url, "https://checkout-test.example/api/payment/link/auto/proj_1/test");
    assert.equal(rec.calls[0].headers.get("authorization"), "Bearer bsat_stale");
    assert.equal(rec.calls[1].headers.get("authorization"), "Bearer bsat_fresh");
    assert.equal("getAccessToken" in rec.calls[0].body, false);
    assert.equal("testMode" in rec.calls[0].body, false);

    // 2. Non-2xx response throws BitsnapApiError
    const errRec = recorder(() =>
      json(
        { error: "missing_scope", error_description: "Requires checkout:create" },
        { status: 403, headers: { "Content-Type": "application/json", "X-Request-ID": "req-co-1" } },
      ),
    );
    const accessInput = {
      items: [{ id: "prodv2_1", quantity: 1 }],
      accessToken: "bsat_ro",
    };
    await withGlobalFetch(errRec.fetch, async () => {
      await assert.rejects(
        () => Bitsnap.createCheckout("proj_1", accessInput),
        (error) => {
          assert.ok(error instanceof BitsnapApiError);
          assert.equal(error.status, 403);
          assert.equal(error.reason, "missing_scope");
          assert.equal(error.detail, "Requires checkout:create");
          assert.equal(error.requestId, "req-co-1");
          return true;
        },
      );
    });
    assert.equal(accessInput.accessToken, "bsat_ro", "accessToken must not be mutated");
    assert.equal(errRec.calls.length, 1);

    // 3. Rejects multiple auth fields
    await assert.rejects(
      () =>
        Bitsnap.createCheckout("proj_1", {
          items: [{ id: "prodv2_1", quantity: 1 }],
          apiKey: "bs_test_1",
          accessToken: "bsat_1",
        }),
      /at most one/,
    );

    // 4. Fails closed on invalid getAccessToken and whitespace-only/empty apiKey or accessToken
    let unexpectedFetch = false;
    await withGlobalFetch(
      async () => {
        unexpectedFetch = true;
        return json({ url: "https://pay.example/should-not-happen" });
      },
      async () => {
        await assert.rejects(
          () =>
            Bitsnap.createCheckout("proj_1", {
              items: [{ id: "prodv2_1", quantity: 1 }],
              getAccessToken: "not-a-function",
            }),
          /getAccessToken must be a function/,
        );
        await assert.rejects(
          () =>
            Bitsnap.createCheckout("proj_1", {
              items: [{ id: "prodv2_1", quantity: 1 }],
              getAccessToken: null,
            }),
          /getAccessToken must be a function/,
        );
        await assert.rejects(
          () =>
            Bitsnap.createCheckout("proj_1", {
              items: [{ id: "prodv2_1", quantity: 1 }],
              accessToken: "",
            }),
          /accessToken must be a non-empty string/,
        );
        await assert.rejects(
          () =>
            Bitsnap.createCheckout("proj_1", {
              items: [{ id: "prodv2_1", quantity: 1 }],
              accessToken: "   \t ",
            }),
          /accessToken must be a non-empty string/,
        );
        await assert.rejects(
          () =>
            Bitsnap.createCheckout("proj_1", {
              items: [{ id: "prodv2_1", quantity: 1 }],
              apiKey: "",
            }),
          /apiKey must be a non-empty string/,
        );
        await assert.rejects(
          () =>
            Bitsnap.createCheckout("proj_1", {
              items: [{ id: "prodv2_1", quantity: 1 }],
              apiKey: "   ",
            }),
          /apiKey must be a non-empty string/,
        );
      },
    );
    assert.equal(unexpectedFetch, false, "invalid auth must fail closed before calling fetch");

    // 5. Trims leading/trailing whitespace on valid accessToken / apiKey and allows unauthenticated calls
    const trimRec = recorder(() => json({ url: "https://pay.example/trimmed" }));
    await withGlobalFetch(trimRec.fetch, async () => {
      await Bitsnap.createCheckout("proj_1", {
        items: [{ id: "prodv2_1", quantity: 1 }],
        accessToken: "  bsat_trimmed  ",
      });
      await Bitsnap.createCheckout("proj_1", {
        items: [{ id: "prodv2_1", quantity: 1 }],
        apiKey: "  bs_test_trimmed  ",
      });
      await Bitsnap.createCheckout("proj_1", {
        items: [{ id: "prodv2_1", quantity: 1 }],
      });
    });
    assert.equal(trimRec.calls[0].headers.get("authorization"), "Bearer bsat_trimmed");
    assert.equal(trimRec.calls[1].headers.get("authorization"), "Bearer bs_test_trimmed");
    assert.equal(trimRec.calls[2].headers.get("authorization"), null);
  } finally {
    setCheckoutHost("https://bitsnap.pl");
  }
});
