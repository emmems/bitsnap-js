import { clientHeaders } from "./client.header";
import { BitsnapApiError } from "./errors";
import {
  createClientCredentialsProvider,
  type OAuthClientCredentialsConfig,
  type OAuthEnvironment,
  type OAuthTokenContext,
  type TokenProvider,
} from "./oauth";
import type * as T from "./public-v1/types";

export type * from "./public-v1/types";
export type {
  OAuthClientAuthMethod,
  OAuthClientCredentialsConfig,
  OAuthEnvironment,
  OAuthTokenContext,
  OAuthTokenMetadata,
  OAuthTokenProvider,
  TokenProvider,
} from "./oauth";

const DEFAULT_HOST = "https://bitsnap.pl";
const DEFAULT_TIMEOUT_MS = 30_000;

export type GetAccessTokenFn = (
  ctx?: OAuthTokenContext,
) => string | Promise<string>;

export type BitsnapAuthConfig =
  | {
      /**
       * A project API key: `bs_test_…` (test mode, no real money) or `bs_live_…`.
       * Server-side only; the API refuses browser origins.
       */
      apiKey: string;
      accessToken?: never;
      getAccessToken?: never;
      oauth?: never;
    }
  | {
      apiKey?: never;
      /** Static or externally managed OAuth 2.1 access token (`bsat_…`). */
      accessToken: string;
      getAccessToken?: never;
      oauth?: never;
    }
  | {
      apiKey?: never;
      accessToken?: never;
      /** Dynamic Bearer token provider; called with `{ forceRefresh: true }` on HTTP 401. */
      getAccessToken: GetAccessTokenFn;
      oauth?: never;
    }
  | {
      apiKey?: never;
      accessToken?: never;
      getAccessToken?: never;
      /** OAuth 2.1 M2M `client_credentials` configuration (recommended for servers). */
      oauth: OAuthClientCredentialsConfig;
    };

export type BitsnapClientCommonOptions = {
  /** Default `https://bitsnap.pl`. */
  host?: string;
  /** Replace `fetch` (tests, proxies, custom agents). */
  fetch?: typeof fetch;
  /** Abort a request after this many ms. Default 30000. */
  timeoutMs?: number;
  /** Extra headers sent with every request (they cannot replace Authorization). */
  headers?: Record<string, string>;
  /**
   * Optional explicit environment hint (`"test"` or `"live"`), useful when
   * authenticating with a raw `accessToken` or custom `getAccessToken`.
   */
  environment?: OAuthEnvironment;
};

export type BitsnapClientOptions = BitsnapAuthConfig & BitsnapClientCommonOptions;

export type RequestOptions = {
  /**
   * Writes send an `Idempotency-Key`. Default: a random UUID per call. Pass
   * your own, and reuse it on a retry of the same request, to make the retry
   * safe: the API returns the first result instead of creating a second order.
   */
  idempotencyKey?: string;
  signal?: AbortSignal;
  /** Extra headers sent with this call only (cannot replace Authorization). */
  headers?: Record<string, string>;
};

export type BitsnapClient = ReturnType<typeof createBitsnapClient>;

/** "test" for `bs_test_…`, "live" for `bs_live_…` and legacy `api_…` keys, else undefined. */
function uuid(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof c?.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** An AbortSignal that fires when `ms` pass or `signal` aborts, whichever is first. */
function deadline(ms: number, signal?: AbortSignal): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`Bitsnap request timed out after ${ms} ms`)),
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
    return Promise.reject(signal.reason ?? new Error("Bitsnap request aborted"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("Bitsnap request aborted"));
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

function keyEnvironment(apiKey: string): OAuthEnvironment | undefined {
  if (apiKey.startsWith("bs_test_")) return "test";
  if (apiKey.startsWith("bs_live_") || apiKey.startsWith("api_")) return "live";
  return undefined;
}

function stripAuthorizationHeader(
  headers?: Record<string, string>,
): Record<string, string> {
  if (!headers) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === "authorization") continue;
    out[key] = value;
  }
  return out;
}

type ResolvedAuth = {
  resolveToken: (ctx?: OAuthTokenContext) => string | Promise<string>;
  canRefresh: boolean;
  oauthProvider?: TokenProvider;
  syncEnvironment?: OAuthEnvironment;
};

function resolveClientAuth(
  options: BitsnapClientOptions,
  host: string,
  timeoutMs: number,
): ResolvedAuth {
  if (options == null || typeof options !== "object") {
    throw new Error("createBitsnapClient: apiKey is required (bs_test_… or bs_live_…).");
  }

  const raw = options as Record<string, unknown>;
  const hasApiKey = raw.apiKey !== undefined;
  const hasAccessToken = raw.accessToken !== undefined;
  const hasGetAccessToken = raw.getAccessToken !== undefined;
  const hasOAuth = raw.oauth !== undefined;
  const authCount =
    (hasApiKey ? 1 : 0) +
    (hasAccessToken ? 1 : 0) +
    (hasGetAccessToken ? 1 : 0) +
    (hasOAuth ? 1 : 0);

  if (authCount > 1) {
    throw new Error(
      "createBitsnapClient: specify only one authentication method (apiKey, accessToken, getAccessToken, or oauth).",
    );
  }

  if (authCount === 0) {
    throw new Error(
      "createBitsnapClient: apiKey is required (or provide oauth, accessToken, or getAccessToken).",
    );
  }

  const explicitEnv = options.environment;
  if (explicitEnv !== undefined && explicitEnv !== "test" && explicitEnv !== "live") {
    throw new Error('createBitsnapClient: environment must be "test" or "live".');
  }

  if (hasApiKey) {
    const apiKey = raw.apiKey;
    if (typeof apiKey !== "string" || apiKey.trim() === "") {
      throw new Error("createBitsnapClient: apiKey is required (bs_test_… or bs_live_…).");
    }
    return {
      resolveToken: () => apiKey,
      canRefresh: false,
      syncEnvironment: explicitEnv ?? keyEnvironment(apiKey),
    };
  }

  if (hasAccessToken) {
    const accessToken = raw.accessToken;
    if (typeof accessToken !== "string" || accessToken.trim() === "") {
      throw new Error("createBitsnapClient: accessToken must be a non-empty string.");
    }
    return {
      resolveToken: () => accessToken,
      canRefresh: false,
      syncEnvironment: explicitEnv,
    };
  }

  if (hasGetAccessToken) {
    const getAccessToken = raw.getAccessToken;
    if (typeof getAccessToken !== "function") {
      throw new Error("createBitsnapClient: getAccessToken must be a function.");
    }
    const fn = getAccessToken as GetAccessTokenFn;
    return {
      resolveToken: (ctx) => fn(ctx),
      canRefresh: true,
      syncEnvironment: explicitEnv,
    };
  }

  const oauthConfig = raw.oauth as OAuthClientCredentialsConfig | null;
  if (oauthConfig == null || typeof oauthConfig !== "object") {
    throw new Error("createBitsnapClient: oauth configuration must be an object.");
  }
  const oauthProvider = createClientCredentialsProvider({
    ...oauthConfig,
    host: oauthConfig.host ?? host,
    fetch: oauthConfig.fetch ?? options.fetch,
    timeoutMs: oauthConfig.timeoutMs ?? timeoutMs,
  });
  return {
    resolveToken: (ctx) => oauthProvider.getToken(ctx),
    canRefresh: true,
    oauthProvider,
    syncEnvironment: explicitEnv,
  };
}

/**
 * Client of the Bitsnap public merchant API (`/api/v1`): plain `fetch` with
 * Connect JSON, no other dependencies. Use it on the server only.
 *
 * ```ts
 * // Recommended: OAuth 2.1 M2M (client_credentials)
 * const bitsnap = createBitsnapClient({
 *   oauth: {
 *     clientId: process.env.BITSNAP_CLIENT_ID!,
 *     clientSecret: process.env.BITSNAP_CLIENT_SECRET!,
 *   },
 * });
 *
 * // Or project API key:
 * // const bitsnap = createBitsnapClient({ apiKey: process.env.BITSNAP_API_KEY! });
 *
 * const { products } = await bitsnap.products.list({ limit: 10 });
 * const { url, orderId } = await bitsnap.checkout.createCheckoutLink({
 *   items: [{ productId: products[0].id }],
 *   successUrl: "http://localhost:3000/thanks",
 * });
 * await bitsnap.checkout.settleTestPayment({ orderId, outcome: "TEST_PAYMENT_OUTCOME_PAID" }); // test mode only
 * ```
 *
 * Failures throw `BitsnapApiError` (`status`, `code`, `reason`, `requestId`).
 */
export function createBitsnapClient(options: BitsnapClientOptions) {
  const host = (options?.host ?? DEFAULT_HOST).replace(/\/+$/, "");
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const auth = resolveClientAuth(options, host, timeoutMs);
  const defaultExtraHeaders = stripAuthorizationHeader(options.headers);

  let cachedEnvironment: OAuthEnvironment | undefined;
  let inflightEnvironment: Promise<OAuthEnvironment> | undefined;

  async function call<Res>(
    service: string,
    method: string,
    body: unknown,
    write: boolean,
    opts: RequestOptions | undefined,
  ): Promise<Res> {
    const idempotencyKey = write ? (opts?.idempotencyKey ?? uuid()) : undefined;
    const perCallExtraHeaders = stripAuthorizationHeader(opts?.headers);
    const serializedBody = JSON.stringify(body ?? {});

    for (let attempt = 0; ; attempt++) {
      if (opts?.signal?.aborted) {
        throw opts.signal.reason ?? new Error("Bitsnap request aborted");
      }
      const tokenMaybe = auth.resolveToken({
        forceRefresh: attempt > 0,
        signal: opts?.signal,
      });
      const token =
        typeof tokenMaybe === "string" ? tokenMaybe : await tokenMaybe;
      if (opts?.signal?.aborted) {
        throw opts.signal.reason ?? new Error("Bitsnap request aborted");
      }
      if (typeof token !== "string" || token.trim() === "") {
        throw new Error("createBitsnapClient: token provider returned an empty access token.");
      }

      const headers: Record<string, string> = {
        ...clientHeaders,
        ...defaultExtraHeaders,
        ...perCallExtraHeaders,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      };
      if (idempotencyKey !== undefined) {
        headers["Idempotency-Key"] = idempotencyKey;
      }

      const limit = deadline(timeoutMs, opts?.signal);
      let response: Response;
      let text: string;
      try {
        response = await (options.fetch ?? globalThis.fetch)(
          `${host}/api/v1/bitsnap.v1.${service}/${method}`,
          {
            method: "POST",
            headers,
            body: serializedBody,
            signal: limit.signal,
          },
        );
        if (response.status === 401 && auth.canRefresh && attempt === 0) {
          await response.body?.cancel().catch(() => {});
          continue;
        }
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
      return parsed as Res;
    }
  }

  async function resolveEnvironment(opts?: RequestOptions): Promise<OAuthEnvironment> {
    if (opts?.signal?.aborted) {
      throw opts.signal.reason ?? new Error("Bitsnap request aborted");
    }
    if (cachedEnvironment !== undefined) return cachedEnvironment;
    if (auth.syncEnvironment !== undefined) {
      cachedEnvironment = auth.syncEnvironment;
      return cachedEnvironment;
    }
    const existingMetaEnv = auth.oauthProvider?.getMetadata()?.environment;
    if (existingMetaEnv !== undefined) {
      cachedEnvironment = existingMetaEnv;
      return cachedEnvironment;
    }
    if (!inflightEnvironment) {
      const sharedOpts: RequestOptions | undefined =
        opts?.headers !== undefined ? { headers: opts.headers } : undefined;
      const pending = (async (): Promise<OAuthEnvironment> => {
        if (auth.oauthProvider) {
          await auth.oauthProvider.getToken();
          const fetchedEnv = auth.oauthProvider.getMetadata()?.environment;
          if (fetchedEnv !== undefined) {
            cachedEnvironment = fetchedEnv;
            return fetchedEnv;
          }
        }
        const account = await call<T.GetAccountResponse>(
          "AccountService",
          "GetAccount",
          undefined,
          false,
          sharedOpts,
        );
        if (account.environment === "ENVIRONMENT_TEST") {
          cachedEnvironment = "test";
          return "test";
        }
        if (account.environment === "ENVIRONMENT_LIVE") {
          cachedEnvironment = "live";
          return "live";
        }
        throw new Error(
          `createBitsnapClient.resolveEnvironment: unexpected environment "${String(account.environment)}".`,
        );
      })();
      inflightEnvironment = pending;
      pending.then(
        () => {
          if (inflightEnvironment === pending) inflightEnvironment = undefined;
        },
        () => {
          if (inflightEnvironment === pending) inflightEnvironment = undefined;
        },
      );
    }
    return raceWithSignal(inflightEnvironment, opts?.signal);
  }

  const read =
    <Req, Res>(service: string, method: string) =>
    (request?: Req, opts?: RequestOptions) =>
      call<Res>(service, method, request, false, opts);
  const write =
    <Req, Res>(service: string, method: string) =>
    (request: Req, opts?: RequestOptions) =>
      call<Res>(service, method, request, true, opts);

  return {
    /** "test" or "live", read from the key prefix or explicit options.environment; undefined for opaque tokens. */
    environment: auth.syncEnvironment,
    /**
     * Resolves and caches the credential's environment (`"test"` or `"live"`).
     * Uses cached `bitsnap_environment` from M2M `/oauth/token` or `client.environment`
     * with zero extra RTT when available, otherwise falls back to `account.get()`.
     */
    resolveEnvironment,
    host,

    account: {
      /** The project, environment and scopes of the key. Needs no scope. */
      get: read<undefined, T.GetAccountResponse>("AccountService", "GetAccount"),
    },

    products: {
      /** Products of the project, newest first (or by `sort`). Scope `products:read`. */
      list: read<T.ListProductsRequest, T.ListProductsResponse>("ProductsService", "ListProducts"),
      get: (id: string, opts?: RequestOptions) =>
        call<T.GetProductResponse>("ProductsService", "GetProduct", { id }, false, opts),
      /** Scope `products:write` and the key's write switch. Idempotent with `Idempotency-Key`. */
      create: write<T.CreateProductRequest, T.CreateProductResponse>("ProductsService", "CreateProduct"),
      update: write<T.UpdateProductRequest, T.UpdateProductResponse>("ProductsService", "UpdateProduct"),
    },

    /**
     * Product categories and product-to-category assignments. Reads need
     * `products:read`; writes need `products:write` and the key's write switch.
     * Shared by test and live mode, like products.
     */
    categories: {
      /**
       * Active categories of the project, ordered by `position` ascending, each
       * with `imageUrl` and `descriptionHtml` (`""` or absent when unset). Scope `products:read`.
       */
      list: read<T.ListCategoriesRequest, T.ListCategoriesResponse>(
        "CategoriesService",
        "ListCategories",
      ),
      /**
       * Creates a category at the end of the project's list. Scope `products:write`.
       * Honours `Idempotency-Key`. `imageUrl` (https) and `descriptionHtml` (sanitised
       * by the server) are optional: undefined or `""` means none. Bad values throw
       * `BitsnapApiError` with `reason: "invalid_request"` and `metadata.field` set to `"image_url"` or
       * `"description_html"`.
       */
      create: write<T.CreateCategoryRequest, T.CreateCategoryResponse>(
        "CategoriesService",
        "CreateCategory",
      ),
      /**
       * Changes fields of a category; omitted fields stay as they are. Slug stays
       * stable. For `imageUrl` and `descriptionHtml`: undefined keeps the current
       * value, `""` clears it.
       */
      update: write<T.UpdateCategoryRequest, T.UpdateCategoryResponse>(
        "CategoriesService",
        "UpdateCategory",
      ),
      /** Soft-deletes a category and unlinks its products (products are never deleted). */
      delete: write<T.DeleteCategoryRequest, T.DeleteCategoryResponse>(
        "CategoriesService",
        "DeleteCategory",
      ),
      /** Replaces the full set of categories assigned to one product (at most 20). */
      setProductCategories: write<
        T.SetProductCategoriesRequest,
        T.SetProductCategoriesResponse
      >("CategoriesService", "SetProductCategories"),
      /** Lists optional category groups of the project. Scope `products:read`. */
      listGroups: read<
        T.ListCategoryGroupsRequest,
        T.ListCategoryGroupsResponse
      >("CategoriesService", "ListCategoryGroups"),
      /** Creates an optional category group. Scope `products:write`. Honours `Idempotency-Key`. */
      createGroup: write<
        T.CreateCategoryGroupRequest,
        T.CreateCategoryGroupResponse
      >("CategoriesService", "CreateCategoryGroup"),
      /** Updates an existing category group. Scope `products:write`. Honours `Idempotency-Key`. */
      updateGroup: write<
        T.UpdateCategoryGroupRequest,
        T.UpdateCategoryGroupResponse
      >("CategoriesService", "UpdateCategoryGroup"),
      /** Soft-deletes a category group and ungroups its categories. Scope `products:write`. */
      deleteGroup: write<
        T.DeleteCategoryGroupRequest,
        T.DeleteCategoryGroupResponse
      >("CategoriesService", "DeleteCategoryGroup"),
      /** Lists localized overrides of a category. Scope `products:read`. */
      listTranslations: read<
        T.ListCategoryTranslationsRequest,
        T.ListCategoryTranslationsResponse
      >("CategoriesService", "ListCategoryTranslations"),
      /** Creates or updates a localized override of a category. Scope `products:write`. */
      upsertTranslation: write<
        T.UpsertCategoryTranslationRequest,
        T.UpsertCategoryTranslationResponse
      >("CategoriesService", "UpsertCategoryTranslation"),
      /** Deletes a localized override of a category. Scope `products:write`. */
      deleteTranslation: write<
        T.DeleteCategoryTranslationRequest,
        T.DeleteCategoryTranslationResponse
      >("CategoriesService", "DeleteCategoryTranslation"),
    },

    orders: {
      list: read<T.ListOrdersRequest, T.ListOrdersResponse>("OrdersService", "ListOrders"),
      get: (id: string, opts?: RequestOptions) =>
        call<T.GetOrderResponse>("OrdersService", "GetOrder", { id }, false, opts),
    },

    coupons: {
      list: read<undefined, T.ListCouponsResponse>("CouponsService", "ListCoupons"),
      create: write<T.CreateCouponRequest, T.CreateCouponResponse>("CouponsService", "CreateCoupon"),
      update: write<T.UpdateCouponRequest, T.UpdateCouponResponse>("CouponsService", "UpdateCoupon"),
      delete: write<T.DeleteCouponRequest, T.DeleteCouponResponse>("CouponsService", "DeleteCoupon"),
      createCode: write<T.CreateCouponCodeRequest, T.CreateCouponCodeResponse>("CouponsService", "CreateCouponCode"),
      updateCode: write<T.UpdateCouponCodeRequest, T.UpdateCouponCodeResponse>("CouponsService", "UpdateCouponCode"),
      deleteCode: write<T.DeleteCouponCodeRequest, T.DeleteCouponCodeResponse>("CouponsService", "DeleteCouponCode"),
    },

    webhooks: {
      list: read<undefined, T.ListWebhooksResponse>("WebhooksService", "ListWebhooks"),
      /** The response carries the `signingSecret` once; store it as BITSNAP_WEBHOOK_SECRET. */
      create: write<T.CreateWebhookRequest, T.CreateWebhookResponse>("WebhooksService", "CreateWebhook"),
      delete: write<T.DeleteWebhookRequest, T.DeleteWebhookResponse>("WebhooksService", "DeleteWebhook"),
    },

    checkout: {
      /**
       * Creates an order for existing products and returns the URL the buyer
       * pays at. A test key creates a test-mode order that moves no money.
       * Scope `checkout:create`.
       */
      createCheckoutLink: write<T.CreateCheckoutLinkRequest, T.CreateCheckoutLinkResponse>(
        "CheckoutService",
        "CreateCheckoutLink",
      ),
      /**
       * Settles a test-mode order as paid or failed, as if the buyer's payment
       * came through; its webhooks and emails fire. Test keys only: a live key
       * fails with reason `test_mode_only`.
       */
      settleTestPayment: write<T.SettleTestPaymentRequest, T.SettleTestPaymentResponse>(
        "CheckoutService",
        "SettleTestPayment",
      ),
    },

    /**
     * The creator side of the paid chat: inbox, replies, channels, blocks,
     * reports and settings. Reads need the `chat:read` scope, writes
     * `chat:write` and the key's write switch. Plan Klasyczny or
     * Profesjonalny; otherwise every call fails with reason
     * `chat_plan_required`, and while the chat is off for the platform with
     * `method_not_found`.
     *
     * Chat errors carry a `reason` (`chat_pack_empty`, `chat_blocked`,
     * `chat_cooldown`, …); `chat_moderation` sets `e.rule` and `chat_cooldown`
     * sets `e.retryAfter` (seconds).
     */
    chat: {
      /**
       * SERVER ONLY. Mints a short-lived buyer token for the embedded chat
       * (`ChatThread` / `Channel` of bitsnap-react) on your own site. Call it
       * from your server for a signed-in customer and pass only the returned
       * `token` to the browser; this call needs your secret API key, which must
       * never reach the browser. Needs `chat:write` and a live key
       * (`bs_live_…`, else `live_mode_only`). The customer must hold a chat
       * pack or community membership (else `chat_no_entitlement`). The token
       * cannot be revoked before `expiresAt`.
       */
      createBuyerToken: write<T.CreateBuyerTokenRequest, T.CreateBuyerTokenResponse>(
        "ChatService",
        "CreateBuyerToken",
      ),

      /** The inbox: private pack threads and channels (all of them; the API has no paging). */
      listThreads: read<undefined, T.ListChatThreadsResponse>("ChatService", "ListThreads"),
      /** A page of messages of a thread, newest first; pass the oldest id you have as `before`. */
      listMessages: read<T.ListChatMessagesRequest, T.ListChatMessagesResponse>(
        "ChatService",
        "ListMessages",
      ),
      /**
       * Answers in a thread (text only). The message is queued
       * (`status: "pending"`). On a pack thread it spends one reply; on an
       * empty pack the call fails with `chat_pack_empty` and nothing is sent.
       * The server does not retry: pass the same `clientId` when you retry a
       * failed call so the message is queued once.
       */
      replyToThread: write<T.ReplyToChatThreadRequest, T.ReplyToChatThreadResponse>(
        "ChatService",
        "ReplyToThread",
      ),

      listChannels: read<undefined, T.ListChatChannelsResponse>("ChatService", "ListChannels"),
      /** One channel per Community product, else `chat_channel_exists`. */
      createChannel: write<T.CreateChatChannelRequest, T.CreateChatChannelResponse>(
        "ChatService",
        "CreateChannel",
      ),
      /** Only the fields you send change. */
      updateChannel: write<T.UpdateChatChannelRequest, T.UpdateChatChannelResponse>(
        "ChatService",
        "UpdateChannel",
      ),
      removeFromChannel: write<T.RemoveFromChatChannelRequest, T.RemoveFromChatChannelResponse>(
        "ChatService",
        "RemoveFromChannel",
      ),
      /** Creator only. Includes people who left or were removed (`revokedAt` set). */
      listChannelMembers: read<T.ListChatChannelMembersRequest, T.ListChatChannelMembersResponse>(
        "ChatService",
        "ListChannelMembers",
      ),
      /**
       * PERMANENT. Deletes the channel with its members, invites, thread and
       * every message; the history cannot be restored. Creator only. A second
       * call fails with `chat_not_found`.
       */
      deleteChannel: write<T.DeleteChatChannelRequest, T.DeleteChatChannelResponse>(
        "ChatService",
        "DeleteChannel",
      ),

      getSettings: read<undefined, T.GetChatSettingsResponse>("ChatService", "GetSettings"),
      /** Only the fields you send change. */
      updateSettings: write<T.UpdateChatSettingsRequest, T.UpdateChatSettingsResponse>(
        "ChatService",
        "UpdateSettings",
      ),

      listBlocks: read<undefined, T.ListChatBlocksResponse>("ChatService", "ListBlocks"),
      /** Blocks a person from posting anywhere in the project. Idempotent. */
      putBlock: write<T.PutChatBlockRequest, T.PutChatBlockResponse>("ChatService", "PutBlock"),
      deleteBlock: write<T.DeleteChatBlockRequest, T.DeleteChatBlockResponse>(
        "ChatService",
        "DeleteBlock",
      ),

      listReports: read<T.ListChatReportsRequest, T.ListChatReportsResponse>(
        "ChatService",
        "ListReports",
      ),
      updateReport: write<T.UpdateChatReportRequest, T.UpdateChatReportResponse>(
        "ChatService",
        "UpdateReport",
      ),
    },

    /**
     * Quick payment links: a link you create from a name and a gross price,
     * without a product. The buyer opens `paymentLink.url` and pays through the
     * shop's normal gateways; the sale is an ordinary order. Reads need the
     * `payment_links:read` scope, writes `payment_links:write` plus the key's
     * write switch (both scopes are opt-in). Live keys only: a test key fails
     * with reason `live_mode_only`.
     *
     * Errors carry a `reason`: `invalid_request` (`e.metadata.field` names the
     * field, for example `price.currency`), `payment_link_not_found`,
     * `payment_link_archived`, `payment_link_paid`, `rate_limited`
     * (`e.retryAfter` seconds) and `checkout_unavailable` when the shop has no
     * payment gateway.
     */
    paymentLinks: {
      /** Creates a link. Single-use and normal checkout unless you say otherwise. Idempotent with `Idempotency-Key`. */
      create: write<T.CreatePaymentLinkRequest, T.CreatePaymentLinkResponse>(
        "PaymentLinkService",
        "CreatePaymentLink",
      ),
      /** One link, by its id. Scope `payment_links:read`. */
      get: (id: string, opts?: RequestOptions) =>
        call<T.GetPaymentLinkResponse>("PaymentLinkService", "GetPaymentLink", { id }, false, opts),
      /** Links, newest first. Active and paid ones unless `statuses` says otherwise. */
      list: read<T.ListPaymentLinksRequest, T.ListPaymentLinksResponse>(
        "PaymentLinkService",
        "ListPaymentLinks",
      ),
      /** Closes a link; checkout refuses it from then on. Archiving twice is fine. */
      archive: (id: string, opts?: RequestOptions) =>
        call<T.ArchivePaymentLinkResponse>("PaymentLinkService", "ArchivePaymentLink", { id }, true, opts),
      /**
       * E-mails the link to a buyer from the shop. Limited to 20 e-mails per
       * link per hour (`rate_limited`); archived and paid links are refused
       * (`payment_link_archived`, `payment_link_paid`). It spends the key's
       * daily write budget like any write.
       */
      send: write<T.SendPaymentLinkRequest, T.SendPaymentLinkResponse>(
        "PaymentLinkService",
        "SendPaymentLink",
      ),
    },

    stats: {
      getSalesSummary: read<T.GetSalesSummaryRequest, T.GetSalesSummaryResponse>(
        "StatsService",
        "GetSalesSummary",
      ),
    },

    /**
     * Loyalty programme: points branding, VIP clubs (groups), point ledger,
     * customer balance/clubs and manual point adjustments. Reads need
     * `loyalty:read` (`customers:pii` for customer emails), writes need
     * `loyalty:write` and the key's write switch.
     */
    loyalty: {
      /** Programme settings and branding (name, short label, icon type & value, rates). */
      getProgram: read<undefined, T.GetLoyaltyProgramResponse>("LoyaltyService", "GetProgram"),
      /** Lists VIP clubs (groups) with their name, description, icon, badge tone and perks. */
      listClubs: read<T.ListLoyaltyClubsRequest, T.ListLoyaltyClubsResponse>(
        "LoyaltyService",
        "ListClubs",
      ),
      /** Lists loyalty point ledger transactions, newest first. */
      listPointTransactions: read<
        T.ListLoyaltyPointTransactionsRequest,
        T.ListLoyaltyPointTransactionsResponse
      >("LoyaltyService", "ListPointTransactions"),
      /** One customer's current points balance and active VIP clubs (with names and icons). */
      getCustomer: (email: string, opts?: RequestOptions) =>
        call<T.GetCustomerLoyaltyResponse>(
          "LoyaltyService",
          "GetCustomerLoyalty",
          { email },
          false,
          opts,
        ),
      /**
       * Adds (positive `points`) or deducts (negative `points`) loyalty points for
       * a customer by email. Honours `Idempotency-Key`.
       */
      adjustPoints: write<T.AdjustLoyaltyPointsRequest, T.AdjustLoyaltyPointsResponse>(
        "LoyaltyService",
        "AdjustPoints",
      ),
    },
  };
}
