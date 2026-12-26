import { create } from "@bufbuild/protobuf";
import zod from "zod";
import {
  NotifyUserAboutProductAvailabilityRequest,
  NotifyUserAboutProductAvailabilityRequestSchema,
} from "./gen/proto/public/v1/public_api_pb";
import {
  createBitsnapClient,
  type BitsnapAuthConfig,
  type BitsnapClient,
} from "./client";
import { clientHeaders } from "./client.header";
import { BitsnapApiError } from "./errors";
import {
  createClientCredentialsProvider,
  type OAuthTokenContext,
  type TokenProvider,
} from "./oauth";
import type * as ApiV1 from "./public-v1/types";
import { BitsnapModels } from "./models";
import { PublicApiClient } from "./public.api.backend";

let BACKEND_HOST = "https://bitsnap.pl";
let AUTH_CONFIG: BitsnapAuthConfig | undefined;
let CACHED_CLIENT: BitsnapClient | undefined;
let CACHED_OAUTH_PROVIDER: TokenProvider | undefined;

function invalidateAuthCache() {
  CACHED_CLIENT = undefined;
  CACHED_OAUTH_PROVIDER = undefined;
}

function validateBackendAuth(auth: BitsnapAuthConfig): TokenProvider | undefined {
  if (auth == null || typeof auth !== "object") {
    throw new Error(
      "BitsnapBackend.setAuth: apiKey is required (or provide oauth, accessToken, or getAccessToken).",
    );
  }

  const raw = auth as Record<string, unknown>;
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
      "BitsnapBackend.setAuth: specify only one authentication method (apiKey, accessToken, getAccessToken, or oauth).",
    );
  }

  if (authCount === 0) {
    throw new Error(
      "BitsnapBackend.setAuth: apiKey is required (or provide oauth, accessToken, or getAccessToken).",
    );
  }

  if (hasApiKey) {
    if (typeof raw.apiKey !== "string" || raw.apiKey.trim() === "") {
      throw new Error("BitsnapBackend.setAuth: apiKey must be a non-empty string.");
    }
    return undefined;
  }

  if (hasAccessToken) {
    if (typeof raw.accessToken !== "string" || raw.accessToken.trim() === "") {
      throw new Error("BitsnapBackend.setAuth: accessToken must be a non-empty string.");
    }
    return undefined;
  }

  if (hasGetAccessToken) {
    if (typeof raw.getAccessToken !== "function") {
      throw new Error("BitsnapBackend.setAuth: getAccessToken must be a function.");
    }
    return undefined;
  }

  const oauthConfig = raw.oauth as
    | (Parameters<typeof createClientCredentialsProvider>[0] | null)
    | undefined;
  if (oauthConfig == null || typeof oauthConfig !== "object") {
    throw new Error("BitsnapBackend.setAuth: oauth configuration must be an object.");
  }
  return createClientCredentialsProvider({
    ...oauthConfig,
    host: oauthConfig.host ?? BACKEND_HOST,
  });
}

export async function setCustomHost(host: string) {
  BACKEND_HOST = host;
  invalidateAuthCache();
}
export function getHost() {
  return BACKEND_HOST;
}
export async function setAuth(auth: BitsnapAuthConfig) {
  const oauthProvider = validateBackendAuth(auth);
  AUTH_CONFIG = auth;
  invalidateAuthCache();
  if (oauthProvider) {
    CACHED_OAUTH_PROVIDER = oauthProvider;
  }
}
export async function setApiKey(apiKey: string) {
  if (apiKey === "") {
    AUTH_CONFIG = undefined;
    invalidateAuthCache();
    return;
  }
  await setAuth({ apiKey });
}

/** Headers/signal of a caller's `requestInit`, for the API client. */
function requestInitHeaders(requestInit?: RequestInit): Record<string, string> {
  const headers: Record<string, string> = {};
  new Headers(requestInit?.headers).forEach((value, key) => {
    headers[key] = value;
  });
  return headers;
}

function stripAuthorizationHeader(
  headers: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === "authorization") continue;
    out[key] = value;
  }
  return out;
}

async function publicGet(
  path: string,
  requestInit?: RequestInit
): Promise<unknown> {
  const response = await fetch(BACKEND_HOST + path, {
    ...(requestInit ?? {}),
    method: "GET",
    headers: {
      ...requestInitHeaders(requestInit),
      ...clientHeaders,
      Accept: "application/json",
    },
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = text === "" ? undefined : JSON.parse(text);
  } catch {}
  if (!response.ok) {
    throw BitsnapApiError.fromResponse(
      response.status,
      parsed,
      response.headers.get("x-request-id") ?? undefined,
      response.headers
    );
  }
  return parsed;
}

const publicProductsSchema = zod.object({
  success: zod.boolean().optional(),
  message: zod.string().optional(),
  result: zod.array(BitsnapModels.ItemSchema),
});

const publicListSchema = zod.object({
  items: zod.array(
    zod.object({
      id: zod.string(),
      name: zod.string(),
      shortDescription: zod.string().nullable().optional(),
      image: zod.object({ url: zod.string() }).nullable().optional(),
      price: zod.number(),
      currency: zod.string(),
      cartItemId: zod.string().optional(),
      categories: zod.array(BitsnapModels.CategoryRefSchema).optional(),
      // A malformed value must not break the whole product list either.
      compareAtPrice: zod.number().nullable().optional().catch(undefined),
      // A malformed badge list must not break the whole product list.
      badges: zod.array(BitsnapModels.ResolvedBadgeSchema).optional().catch(undefined),
    })
  ),
  totalCount: zod.number(),
});

export type ProductSortKey = BitsnapModels.ProductSortKey;
export type CategoryRef = BitsnapModels.CategoryRef;
export type CategoryGroupRef = BitsnapModels.CategoryGroupRef;
export type CategoryMetadataEntry = BitsnapModels.CategoryMetadataEntry;
export type CategoryMetadataLink = BitsnapModels.CategoryMetadataLink;
export type CategoryMetadataFieldType = BitsnapModels.CategoryMetadataFieldType;
export type PublicCategory = BitsnapModels.PublicCategory;
export type PublicCategoryList = BitsnapModels.PublicCategoryList;
export type ResolvedBadge = BitsnapModels.ResolvedBadge;
export type BadgeKey = BitsnapModels.BadgeKey;
export type BadgeTone = BitsnapModels.BadgeTone;

export type GetCategoriesOptions = {
  /** Optional content locale (e.g. `"en"`, `"en-US"`, `"pl-PL"`). */
  locale?: string;
  /** Optional category group slug filter (or `"ungrouped"` for ungrouped categories). */
  group?: string;
};

type GetProductsOptionsShape = {
  /** No effect: the public list has one row per product. Kept for compatibility. */
  groupVariants?: boolean;
  includeDrafts?: boolean;
  /**
   * Filter by category slug (or `cat_…` id with `includeDrafts: true`),
   * or a list of up to 10 categories (OR semantics).
   */
  category?: string | readonly string[];
  /**
   * Filter by category groups (`{ [groupSlug]: slug | slugs[] }`):
   * OR within each group, AND across groups and `category`.
   */
  categoryGroups?: Readonly<Record<string, string | readonly string[]>>;
  /** Optional content locale (e.g. `"en"`, `"en-US"`, `"pl-PL"`). */
  locale?: string;
  /** Product sort order. Omitted uses the category or shop default. */
  sort?: ProductSortKey;
  /** Case-insensitive product name search. */
  search?: string;
};
export type GetProductsOptions = GetProductsOptionsShape;

type ProductListFilters = {
  category?: string;
  categoryGroups?: Record<string, string>;
  locale?: string;
  sort?: ProductSortKey;
  search?: string;
};

function normalizeCategoryOption(
  category: string | readonly string[] | undefined
): string | undefined {
  if (category == null) return undefined;
  if (typeof category === "string") {
    const trimmed = category.trim();
    return trimmed === "" ? undefined : trimmed;
  }
  const parts = category
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return parts.length > 0 ? parts.join(",") : undefined;
}

function normalizeCategoryGroupsOption(
  groups: Readonly<Record<string, string | readonly string[]>> | undefined
): Record<string, string> | undefined {
  if (groups == null) return undefined;
  const out: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(groups)) {
    const key = rawKey.trim();
    if (key === "") continue;
    const normalized = normalizeCategoryOption(rawVal);
    if (normalized !== undefined) {
      out[key] = normalized;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeProductListFilters(
  opts?: Pick<GetProductsOptions, "category" | "categoryGroups" | "locale" | "sort" | "search">
): ProductListFilters {
  const category = normalizeCategoryOption(opts?.category);
  const categoryGroups = normalizeCategoryGroupsOption(opts?.categoryGroups);
  const localeTrimmed = opts?.locale?.trim();
  const locale =
    localeTrimmed != null && localeTrimmed !== "" ? localeTrimmed : undefined;
  const sortTrimmed = opts?.sort?.trim();
  const sort =
    sortTrimmed != null && sortTrimmed !== ""
      ? (sortTrimmed as ProductSortKey)
      : undefined;
  const searchTrimmed = opts?.search?.trim();
  const search =
    searchTrimmed != null && searchTrimmed !== "" ? searchTrimmed : undefined;
  return {
    ...(category !== undefined ? { category } : {}),
    ...(categoryGroups !== undefined ? { categoryGroups } : {}),
    ...(locale !== undefined ? { locale } : {}),
    ...(sort !== undefined ? { sort } : {}),
    ...(search !== undefined ? { search } : {}),
  };
}

/** Public product details by id, as the storefront sees them (no API key). */
async function fetchPublicProducts(
  projectID: string,
  ids: string[],
  requestInit?: RequestInit,
  locale?: string
): Promise<BitsnapModels.Item[]> {
  const params = new URLSearchParams({ ids: ids.join(",") });
  if (locale != null && locale.trim() !== "") {
    params.set("locale", locale.trim());
  }
  const parsed = publicProductsSchema.parse(
    await publicGet(
      `/api/integrations/${encodeURIComponent(projectID)}/public-commerce/products?${params.toString()}`,
      requestInit
    )
  );
  return parsed.result;
}

export async function getProduct(
  projectID: string,
  id: string,
  requestInit?: RequestInit
) {
  try {
    const [product] = await fetchPublicProducts(projectID, [id], requestInit);
    if (product == null) {
      return {
        data: {
          success: false,
          message: "Product not found",
          result: undefined as BitsnapModels.Item | undefined,
        },
      };
    }
    return {
      data: {
        success: true,
        message: undefined as string | undefined,
        // Badges and compareAtPrice come only from the list card
        // (`getProducts`); a single product never carries them.
        result: withoutListFields(product) as BitsnapModels.Item | undefined,
      },
    };
  } catch (error) {
    console.error("Error fetching product:", error);
    throw error;
  }
}

function isCategoriesOptions(
  value: GetCategoriesOptions | RequestInit | undefined
): value is GetCategoriesOptions {
  if (value == null || typeof value !== "object") return false;
  return "locale" in value || "group" in value;
}

/**
 * Fetches storefront-visible categories of a project ordered by position
 * (public storefront endpoint, no API key required). Each category carries
 * `imageUrl` (https URL or `null`), `descriptionHtml` (server-sanitised HTML
 * or `null`), `group` (`CategoryGroupRef | null`) and `metadata` (`CategoryMetadataEntry[]`).
 *
 * Accepts optional `{ locale?, group? }` as the 2nd argument (with `requestInit`
 * as the 3rd), or `requestInit` directly as the 2nd argument for backwards compatibility.
 */
export async function getCategories(
  projectID: string,
  optionsOrRequestInit?: GetCategoriesOptions | RequestInit,
  requestInit?: RequestInit
): Promise<PublicCategoryList> {
  const opts = isCategoriesOptions(optionsOrRequestInit)
    ? optionsOrRequestInit
    : undefined;
  const init = isCategoriesOptions(optionsOrRequestInit)
    ? requestInit
    : optionsOrRequestInit;
  const params = new URLSearchParams();
  if (opts?.locale != null && opts.locale.trim() !== "") {
    params.set("locale", opts.locale.trim());
  }
  if (opts?.group != null && opts.group.trim() !== "") {
    params.set("group", opts.group.trim());
  }
  const query = params.toString();
  const path =
    `/api/integrations/${encodeURIComponent(projectID)}/public-commerce/categories` +
    (query ? `?${query}` : "");
  try {
    return BitsnapModels.PublicCategoryListSchema.parse(
      await publicGet(path, init)
    );
  } catch (error) {
    console.error("Error fetching categories:", error);
    throw error;
  }
}

type GetTestimonialsOptionsShape = {
  /** Only reviews with this star rating (1-5). The summary still covers all ratings. */
  rating?: number;
  /** Page size, 1-100 (default 20). */
  limit?: number;
  /** Reviews to skip (default 0). */
  offset?: number;
};

async function getTestimonialsPage(
  projectID: string,
  product: string | undefined,
  options: GetTestimonialsOptionsShape = {},
  requestInit?: RequestInit
): Promise<BitsnapModels.TestimonialsPage> {
  const params = new URLSearchParams();
  if (product != null) params.set("product", product);
  if (options.rating != null) params.set("rating", String(options.rating));
  if (options.limit != null) params.set("limit", String(Math.trunc(options.limit)));
  if (options.offset != null) params.set("offset", String(Math.trunc(options.offset)));
  const query = params.toString();
  const path =
    `/api/integrations/${encodeURIComponent(projectID)}/public-commerce/testimonials` +
    (query ? `?${query}` : "");
  return BitsnapModels.TestimonialsPageSchema.parse(await publicGet(path, requestInit));
}

/**
 * Published reviews of the whole shop (every product), newest first, with the
 * rating summary. Public endpoint: no API key. Pass Next.js caching through
 * `requestInit`, e.g. `{ next: { revalidate: 300 } }`. Throws `BitsnapApiError`
 * on a non-2xx answer (400 bad input, 429 rate limited).
 */
export async function getShopTestimonials(
  projectID: string,
  options?: GetTestimonialsOptionsShape,
  requestInit?: RequestInit
): Promise<BitsnapModels.TestimonialsPage> {
  return getTestimonialsPage(projectID, undefined, options, requestInit);
}

/**
 * Published reviews of one product (parent, variant, bare or `prodv2_` IDs all
 * match), with the same shape and rules as `getShopTestimonials`.
 */
export async function getProductTestimonials(
  projectID: string,
  productID: string,
  options?: GetTestimonialsOptionsShape,
  requestInit?: RequestInit
): Promise<BitsnapModels.TestimonialsPage> {
  return getTestimonialsPage(projectID, productID, options, requestInit);
}

type GetGoogleReviewsOptionsShape = {
  /** Reviews to return, an integer 1-50 (default 10 on the server). */
  limit?: number;
};

/**
 * The shop's Google Business Profile reviews, newest first, from the public
 * endpoint (no API key). Resolves to `null` when there is nothing to show
 * (feature off, not connected, display switched off, no sync yet, stale copy):
 * render nothing then. `limit` must be an integer 1-50, otherwise a
 * `RangeError` is thrown before any request. Pass Next.js caching through
 * `requestInit`. Throws `BitsnapApiError` on a non-2xx answer (400, 429).
 *
 * Google policy: show these in a separate block with Google attribution and a
 * link to `mapsUri`; never merge them with Bitsnap reviews or averages, never
 * filter or reorder them, and never emit schema.org markup for them.
 */
export async function getGoogleReviews(
  projectID: string,
  options: GetGoogleReviewsOptionsShape = {},
  requestInit?: RequestInit
): Promise<BitsnapModels.GoogleReviews | null> {
  const params = new URLSearchParams();
  if (options.limit != null) {
    if (
      !Number.isInteger(options.limit) ||
      options.limit < 1 ||
      options.limit > 50
    ) {
      throw new RangeError("limit must be an integer between 1 and 50");
    }
    params.set("limit", String(options.limit));
  }
  const query = params.toString();
  const path =
    `/api/integrations/${encodeURIComponent(projectID)}/public-commerce/google-reviews` +
    (query ? `?${query}` : "");
  return BitsnapModels.GoogleReviewsResponseSchema.parse(
    await publicGet(path, requestInit)
  ).googleReviews;
}

/** The storefront page size limit of `public-commerce/product-list`. */
const PUBLIC_LIST_PAGE_SIZE = 48;

/**
 * Badges for an `Item`: `undefined` when none are left. `sale` is kept only
 * when `pairsWithCompareAt`: the item carries a `compareAtPrice` that belongs
 * to the same `price` it shows (Omnibus: a discount percentage without the
 * 30-day lowest price of that same price is misleading).
 */
function cardBadges(
  badges: BitsnapModels.ResolvedBadge[] | undefined,
  pairsWithCompareAt: boolean
): BitsnapModels.ResolvedBadge[] | undefined {
  const kept = (badges ?? []).filter(
    (badge) => pairsWithCompareAt || badge.key !== "sale"
  );
  return kept.length > 0 ? kept : undefined;
}

/** An item of the details endpoint without the fields only the list card sets. */
function withoutListFields(item: BitsnapModels.Item): BitsnapModels.Item {
  const { badges: _badges, compareAtPrice: _compareAtPrice, ...rest } = item;
  return rest;
}

async function getPublicProducts(
  projectID: string,
  limit: number,
  offset: number,
  requestInit?: RequestInit,
  filters: ProductListFilters = {}
): Promise<BitsnapModels.Data> {
  const listed: zod.infer<typeof publicListSchema>["items"] = [];
  let totalCount = 0;
  let next = offset;
  while (listed.length < limit) {
    const params = new URLSearchParams({
      limit: String(Math.min(PUBLIC_LIST_PAGE_SIZE, limit - listed.length)),
      offset: String(next),
    });
    if (filters.category !== undefined) params.set("category", filters.category);
    if (filters.categoryGroups !== undefined) {
      for (const [groupSlug, slugs] of Object.entries(filters.categoryGroups)) {
        params.set(`group[${groupSlug}]`, slugs);
      }
    }
    if (filters.locale !== undefined) params.set("locale", filters.locale);
    if (filters.sort !== undefined) params.set("sort", filters.sort);
    if (filters.search !== undefined) params.set("search", filters.search);
    const page = publicListSchema.parse(
      await publicGet(
        `/api/integrations/${encodeURIComponent(projectID)}/public-commerce/product-list?` +
          params.toString(),
        requestInit
      )
    );
    totalCount = page.totalCount;
    listed.push(...page.items);
    next += page.items.length;
    if (page.items.length === 0 || next >= totalCount) break;
  }

  // The list is a slim card; the details (variants, pricing, description)
  // come from the products endpoint, the same data the old grid carried.
  const details: BitsnapModels.Item[] = [];
  for (let i = 0; i < listed.length; i += PUBLIC_LIST_PAGE_SIZE) {
    details.push(
      ...(await fetchPublicProducts(
        projectID,
        listed.slice(i, i + PUBLIC_LIST_PAGE_SIZE).map((p) => p.cartItemId ?? p.id),
        requestInit,
        filters.locale
      ))
    );
  }
  const result = listed.map((card): BitsnapModels.Item => {
    const match =
      details.find((d) => d.id === (card.cartItemId ?? card.id)) ??
      details.find((d) => d.id === card.id || d.id.startsWith(card.id + "_"));
    if (match) {
      // Badges and compareAtPrice exist only on the list card, so the card
      // is the source. The card's price is the cheapest variant's, while the
      // matched item keeps the price of its first variant: the pair
      // (price, compareAtPrice) is only valid when both prices agree.
      const { badges: _detailBadges, compareAtPrice: _detailCompareAt, ...matchRest } = match;
      // Values, not variants, are compared: another variant at the same price
      // and currency would get the cheapest variant's 30-day low, which is
      // still a correct reference for that price.
      const samePrice = match.price === card.price && match.currency === card.currency;
      const compareAtPrice = samePrice ? (card.compareAtPrice ?? undefined) : undefined;
      // A `sale` badge is only valid next to its reference price.
      const badges = cardBadges(card.badges, compareAtPrice !== undefined);
      return {
        ...matchRest,
        ...(match.categories == null && card.categories != null
          ? { categories: card.categories }
          : {}),
        ...(badges !== undefined ? { badges } : {}),
        ...(compareAtPrice !== undefined ? { compareAtPrice } : {}),
      };
    }
    // The fallback item is built from the card, so price and compareAtPrice
    // pair. It has no `pricing`, so it cannot show the 30-day reference price
    // itself and never carries `sale`.
    const compareAtPrice = card.compareAtPrice ?? undefined;
    const fallbackBadges = cardBadges(card.badges, false);
    return {
      id: card.id,
      name: card.name,
      description: card.shortDescription ?? null,
      price: card.price,
      currency: card.currency,
      image_url: card.image?.url ?? "",
      images: card.image ? [card.image.url] : [],
      isPublished: true,
      ...(card.categories != null ? { categories: card.categories } : {}),
      ...(fallbackBadges !== undefined ? { badges: fallbackBadges } : {}),
      ...(compareAtPrice !== undefined ? { compareAtPrice } : {}),
    };
  });
  return { success: true, result, totalCount };
}

/** Product of the API (API key) as the item shape the SDK has always returned. */
function itemFromApiProduct(product: ApiV1.Product): BitsnapModels.Item {
  const currency = product.price?.currency ?? "PLN";
  return {
    id: product.id,
    name: product.name,
    price: product.price?.amount ?? 0,
    currency,
    image_url: product.images[0] ?? "",
    images: product.images,
    isPublished: product.status === "PRODUCT_STATUS_PUBLISHED",
    availableQuantity: product.availableQuantity,
    variants: product.variants.map((variant) => ({
      id: variant.id,
      name: variant.name,
      price: variant.price?.amount ?? 0,
      currency: variant.price?.currency ?? currency,
      images: [],
      availableQuantity: variant.availableQuantity,
    })),
    ...(product.categories != null
      ? {
          categories: product.categories.map(({ id, slug, name, group }) => ({
            id,
            slug,
            name,
            ...(group != null ? { group } : {}),
          })),
        }
      : {}),
  };
}

async function getProductsWithDrafts(
  limit: number,
  offset: number,
  requestInit?: RequestInit,
  filters: ProductListFilters = {}
): Promise<BitsnapModels.Data> {
  const client = apiClient();
  const headers = requestInitHeaders(requestInit);
  const wanted = offset + limit;
  const products: ApiV1.Product[] = [];
  let cursor = "";
  do {
    const page = await client.products.list(
      {
        includeDrafts: true,
        limit: Math.min(100, wanted - products.length),
        ...(cursor === "" ? {} : { cursor }),
        ...(filters.category !== undefined ? { category: filters.category } : {}),
        ...(filters.sort !== undefined ? { sort: filters.sort } : {}),
        ...(filters.search !== undefined ? { search: filters.search } : {}),
      },
      { signal: requestInit?.signal ?? undefined, headers }
    );
    products.push(...page.products);
    cursor = page.nextCursor;
  } while (cursor !== "" && products.length < wanted);

  // The API pages by cursor and has no total: when more pages exist the count
  // is a lower bound that still says "there is a next page".
  const totalCount = cursor === "" ? products.length : wanted + 1;
  return {
    success: true,
    result: products.slice(offset, wanted).map(itemFromApiProduct),
    totalCount,
  };
}

export async function getProducts(
  projectID: string,
  limit: number,
  offset: number,
  requestInit?: RequestInit,
  opts?: GetProductsOptions
) {
  const includeDrafts = opts?.includeDrafts === true;
  const filters = normalizeProductListFilters(opts);

  if (includeDrafts && AUTH_CONFIG == null) {
    throw new Error(
      "getProducts with includeDrafts requires authentication: call " +
        'BitsnapBackend.setAuth(...) or BitsnapBackend.setApiKey("{{API_KEY}}") before using this option.'
    );
  }

  try {
    return {
      data: includeDrafts
        ? await getProductsWithDrafts(limit, offset, requestInit, filters)
        : await getPublicProducts(projectID, limit, offset, requestInit, filters),
    };
  } catch (error) {
    console.error("Error fetching products:", error);
    throw error;
  }
}

export async function sendNotification(
  request: NotificationRequest,
  requestInit?: RequestInit
) {
  const auth = requireAuth();
  const canRefresh = canRefreshAuth(auth);
  const extraHeaders = stripAuthorizationHeader(requestInitHeaders(requestInit));
  const serializedBody = JSON.stringify(request);

  try {
    for (let attempt = 0; ; attempt++) {
      const token = await resolveBearerToken(auth, {
        forceRefresh: attempt > 0,
        signal: requestInit?.signal ?? undefined,
      });

      const result = await fetch(BACKEND_HOST + "/api/notification/send", {
        ...(requestInit ?? {}),
        method: "POST",
        body: serializedBody,
        headers: {
          ...extraHeaders,
          ...clientHeaders,
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
        },
      });

      if (result.status === 401 && canRefresh && attempt === 0) {
        await result.body?.cancel().catch(() => {});
        continue;
      }

      if (result.status != 200) {
        console.warn(
          "error while sending notification",
          result.status,
          await result.text()
        );
        const response = "failure";
        return response;
      }
      const response = "success";
      return response;
    }
  } catch (error) {
    console.error("Error sending notification:", error);
    return "failure";
  }
}

export async function notifyProductAvailability(
  request: Pick<
    NotifyUserAboutProductAvailabilityRequest,
    "productId" | "email" | "projectId"
  >,
  opts?: {
    headers?: Headers;
    signal?: AbortSignal;
    timeoutMs?: number;
  }
): Promise<{
  status: "success" | "failure";
  message?: "failed-to-notify";
}> {
  const req = create(NotifyUserAboutProductAvailabilityRequestSchema, {
    productId: request.productId,
    email: request.email,
    projectId: request.projectId,
  });

  try {
    await PublicApiClient.get(BACKEND_HOST).notifyUserAboutProductAvailability(
      req,
      opts
    );
    const response = {
      status: "success" as const,
    };

    return response;
  } catch (e: any) {
    console.error("error while sending notification", e);
    return {
      status: "failure",
      message: "failed-to-notify",
    };
  }
}

// ---------------------------------------------------------------------------
// Managed products (API key, server-side only)
//
// - Prices are integers in minor units (1999 = 19.99 PLN).
// - `availableQuantity` is the TOTAL stock cap; units already sold or reserved
//   are counted against it (remaining = cap - sold - reserved). Send the total
//   you want to allow, not a delta.
// - A 409 (`reason === "revision_conflict"`) means the product changed since you
//   read it: re-fetch and retry.
// - The API key needs the write switch enabled in the dashboard (products:write).
// - These calls use the public API (`/api/v1`, see `createBitsnapClient`): the
//   key (`bs_test_…` / `bs_live_…`) identifies the project, so the `projectID`
//   argument is accepted for compatibility and not sent. Writes carry an
//   auto-generated Idempotency-Key.
// ---------------------------------------------------------------------------

const managedStatusSchema = zod.enum(["DRAFT", "UNPUBLISHED", "PUBLISHED"]);

const managedVariantSchema = zod.object({
  id: zod.string(),
  name: zod.string(),
  priceAmount: zod.number().nullable(),
  priceCurrency: zod.string().nullable(),
  availableQuantity: zod.number().nullable(),
});

const managedProductSchema = zod.object({
  id: zod.string(),
  name: zod.string(),
  description: zod.string().optional(),
  status: managedStatusSchema,
  priceAmount: zod.number().nullable(),
  priceCurrency: zod.string().nullable(),
  availableQuantity: zod.number().nullable(),
  images: zod.array(zod.string()),
  variants: zod.array(managedVariantSchema),
  isDeliverable: zod.boolean().optional(),
  revision: zod.number(),
});

const productWriteResultSchema = zod.object({
  id: zod.string(),
  revision: zod.number(),
});

export type ManagedProduct = zod.infer<typeof managedProductSchema>;
export type ManagedProductVariant = zod.infer<typeof managedVariantSchema>;
export type ProductWriteResult = zod.infer<typeof productWriteResultSchema>;
export type ManagedProductStatus = zod.infer<typeof managedStatusSchema>;

/** Variant input. With `id` it replaces that variant; without it a new one is created. */
type ProductVariantInputShape = {
  id?: string;
  name: string;
  priceAmount: number;
  priceCurrency?: string;
  availableQuantity?: number;
};

type CreateProductInputShape = {
  name: string;
  description?: string;
  priceAmount: number;
  priceCurrency: string;
  images?: string[];
  availableQuantity?: number;
  status?: ManagedProductStatus;
  variants?: ProductVariantInputShape[];
  isDeliverable?: boolean;
};

type UpdateProductInputShape = Partial<CreateProductInputShape> & {
  /** Optimistic concurrency token. Mismatch -> BitsnapApiError 409 REVISION_CONFLICT. */
  revision?: number;
};

type WriteOpts = { revision?: number; requestInit?: RequestInit };

function requireAuth(): BitsnapAuthConfig {
  if (AUTH_CONFIG == null) {
    throw new Error(
      'use BitsnapBackend.setAuth(...) or BitsnapBackend.setApiKey("{{API_KEY}}") to configure authentication before using this method.'
    );
  }
  return AUTH_CONFIG;
}

function getOAuthProvider(auth: BitsnapAuthConfig): TokenProvider | undefined {
  if (!("oauth" in auth) || auth.oauth == null) return undefined;
  if (!CACHED_OAUTH_PROVIDER) {
    CACHED_OAUTH_PROVIDER = createClientCredentialsProvider({
      ...auth.oauth,
      host: auth.oauth.host ?? BACKEND_HOST,
    });
  }
  return CACHED_OAUTH_PROVIDER;
}

function canRefreshAuth(auth: BitsnapAuthConfig): boolean {
  return (
    ("oauth" in auth && auth.oauth != null) ||
    ("getAccessToken" in auth && typeof auth.getAccessToken === "function")
  );
}

async function resolveBearerToken(
  auth: BitsnapAuthConfig,
  ctx?: OAuthTokenContext
): Promise<string> {
  if ("oauth" in auth && auth.oauth != null) {
    return getOAuthProvider(auth)!.getToken(ctx);
  }
  if ("getAccessToken" in auth && typeof auth.getAccessToken === "function") {
    const token = await auth.getAccessToken(ctx);
    if (typeof token !== "string" || token.trim() === "") {
      throw new Error("BitsnapBackend: getAccessToken returned an empty token.");
    }
    return token;
  }
  if ("accessToken" in auth && typeof auth.accessToken === "string") {
    if (auth.accessToken.trim() === "") {
      throw new Error("BitsnapBackend: accessToken must be a non-empty string.");
    }
    return auth.accessToken;
  }
  if ("apiKey" in auth && typeof auth.apiKey === "string") {
    if (auth.apiKey.trim() === "") {
      throw new Error(
        'use BitsnapBackend.setAuth(...) or BitsnapBackend.setApiKey("{{API_KEY}}") to configure authentication before using this method.'
      );
    }
    return auth.apiKey;
  }
  throw new Error(
    'use BitsnapBackend.setAuth(...) or BitsnapBackend.setApiKey("{{API_KEY}}") to configure authentication before using this method.'
  );
}

/** Cached public API client for the configured host and auth; pass per-call headers via RequestOptions. */
function apiClient(): BitsnapClient {
  const auth = requireAuth();
  if (!CACHED_CLIENT) {
    const oauthProvider = getOAuthProvider(auth);
    if (oauthProvider) {
      CACHED_CLIENT = createBitsnapClient({
        getAccessToken: oauthProvider.getAccessToken,
        host: BACKEND_HOST,
      });
    } else {
      CACHED_CLIENT = createBitsnapClient({
        ...auth,
        host: BACKEND_HOST,
      });
    }
  }
  return CACHED_CLIENT;
}

const statusToApi: Record<ManagedProductStatus, ApiV1.ProductStatus> = {
  DRAFT: "PRODUCT_STATUS_DRAFT",
  UNPUBLISHED: "PRODUCT_STATUS_UNPUBLISHED",
  PUBLISHED: "PRODUCT_STATUS_PUBLISHED",
};

function managedFromApi(product: ApiV1.Product): ManagedProduct {
  const status = product.status.replace("PRODUCT_STATUS_", "");
  return managedProductSchema.parse({
    id: product.id,
    name: product.name,
    ...(product.description != null ? { description: product.description } : {}),
    status: status === "UNSPECIFIED" ? "DRAFT" : status,
    priceAmount: product.price?.amount ?? null,
    priceCurrency: product.price?.currency ?? null,
    availableQuantity: product.availableQuantity ?? null,
    images: product.images,
    ...(product.isDeliverable != null ? { isDeliverable: product.isDeliverable } : {}),
    variants: product.variants.map((variant) => ({
      id: variant.id,
      name: variant.name,
      priceAmount: variant.price?.amount ?? null,
      priceCurrency: variant.price?.currency ?? null,
      availableQuantity: variant.availableQuantity ?? null,
    })),
    revision: product.revision,
  });
}

function variantToApi(variant: ProductVariantInputShape): ApiV1.VariantInput {
  return {
    ...(variant.id != null ? { id: variant.id } : {}),
    name: variant.name,
    price: {
      amount: variant.priceAmount,
      ...(variant.priceCurrency != null ? { currency: variant.priceCurrency } : {}),
    },
    ...(variant.availableQuantity != null
      ? { availableQuantity: variant.availableQuantity }
      : {}),
  };
}

function writeResult(product: ApiV1.Product): ProductWriteResult {
  return { id: product.id, revision: product.revision };
}

/** Fetches a product via the API-key endpoint, including its `revision`. Throws BitsnapApiError (404, reason product_not_found). */
export async function getManagedProduct(
  projectID: string,
  productID: string,
  requestInit?: RequestInit
): Promise<ManagedProduct> {
  void projectID;
  const { product } = await apiClient().products.get(productID, {
    signal: requestInit?.signal ?? undefined,
    headers: requestInitHeaders(requestInit),
  });
  return managedFromApi(product);
}

/** Creates a product (needs products:write). Prices in minor units; see notes above on availableQuantity. */
export async function createProduct(
  projectID: string,
  input: CreateProductInputShape,
  requestInit?: RequestInit
): Promise<ProductWriteResult> {
  void projectID;
  const { product } = await apiClient().products.create(
    {
      name: input.name,
      ...(input.description != null ? { description: input.description } : {}),
      price: { amount: input.priceAmount, currency: input.priceCurrency },
      ...(input.status != null ? { status: statusToApi[input.status] } : {}),
      ...(input.availableQuantity != null
        ? { availableQuantity: input.availableQuantity }
        : {}),
      ...(input.images != null ? { images: input.images } : {}),
      ...(input.variants != null
        ? { variants: input.variants.map(variantToApi) }
        : {}),
      ...(input.isDeliverable != null ? { isDeliverable: input.isDeliverable } : {}),
    },
    {
      signal: requestInit?.signal ?? undefined,
      headers: requestInitHeaders(requestInit),
    }
  );
  return writeResult(product);
}

/**
 * Patches a product; only provided fields change. `variants` REPLACES the whole
 * list (omitted variants are deleted; a matching `id` keeps its other fields).
 * On 409 (reason revision_conflict) re-fetch and retry.
 */
export async function updateProduct(
  projectID: string,
  productID: string,
  patch: UpdateProductInputShape,
  requestInit?: RequestInit
): Promise<ProductWriteResult> {
  const client = apiClient();
  const callOpts = {
    signal: requestInit?.signal ?? undefined,
    headers: requestInitHeaders(requestInit),
  };

  let price: ApiV1.Money | undefined;
  if (patch.priceAmount != null || patch.priceCurrency != null) {
    // The API sets amount and currency together; fill in the half not given.
    if (patch.priceAmount == null || patch.priceCurrency == null) {
      const current = (await client.products.get(productID, callOpts)).product;
      price = {
        amount: patch.priceAmount ?? current.price?.amount ?? 0,
        currency: patch.priceCurrency ?? current.price?.currency ?? "PLN",
      };
    } else {
      price = { amount: patch.priceAmount, currency: patch.priceCurrency };
    }
  }

  const { product } = await client.products.update(
    {
      id: productID,
      ...(patch.revision != null ? { revision: patch.revision } : {}),
      ...(patch.name != null ? { name: patch.name } : {}),
      ...(patch.description != null ? { description: patch.description } : {}),
      ...(price != null ? { price } : {}),
      ...(patch.status != null ? { status: statusToApi[patch.status] } : {}),
      ...(patch.availableQuantity != null
        ? { availableQuantity: patch.availableQuantity }
        : {}),
      ...(patch.images != null ? { images: patch.images } : {}),
      ...(patch.variants != null
        ? { variants: patch.variants.map(variantToApi) }
        : {}),
      ...(patch.isDeliverable != null ? { isDeliverable: patch.isDeliverable } : {}),
    },
    callOpts
  );
  void projectID;
  return writeResult(product);
}

function toVariantInput(v: ManagedProductVariant): ProductVariantInputShape {
  return {
    id: v.id,
    name: v.name,
    priceAmount: v.priceAmount ?? 0,
    ...(v.priceCurrency != null ? { priceCurrency: v.priceCurrency } : {}),
    ...(v.availableQuantity != null
      ? { availableQuantity: v.availableQuantity }
      : {}),
  };
}

async function patchVariants(
  projectID: string,
  productID: string,
  opts: WriteOpts | undefined,
  mutate: (variants: ProductVariantInputShape[]) => ProductVariantInputShape[]
) {
  const product = await getManagedProduct(projectID, productID, opts?.requestInit);
  return updateProduct(
    projectID,
    productID,
    {
      revision: opts?.revision ?? product.revision,
      variants: mutate(product.variants.map(toVariantInput)),
    },
    opts?.requestInit
  );
}

/** Replaces the variant with the same `id`, or appends it when `id` is absent/unknown. Reads then patches using the read revision (or opts.revision). */
export async function upsertVariant(
  projectID: string,
  productID: string,
  variant: ProductVariantInputShape,
  opts?: WriteOpts
): Promise<ProductWriteResult> {
  return patchVariants(projectID, productID, opts, (variants) => {
    const index =
      variant.id == null ? -1 : variants.findIndex((v) => v.id === variant.id);
    if (index === -1) return [...variants, variant];
    return variants.map((v, i) => (i === index ? variant : v));
  });
}

/** Removes a variant by id (read-modify-write with revision). */
export async function deleteVariant(
  projectID: string,
  productID: string,
  variantID: string,
  opts?: WriteOpts
): Promise<ProductWriteResult> {
  return patchVariants(projectID, productID, opts, (variants) =>
    variants.filter((v) => v.id !== variantID)
  );
}

/**
 * Sets the total stock cap (not a delta) for a product, or for one variant when
 * `opts.variantID` is given. Throws Error if the variant does not exist.
 */
export async function setStock(
  projectID: string,
  productID: string,
  availableQuantity: number,
  opts?: WriteOpts & { variantID?: string }
): Promise<ProductWriteResult> {
  const variantID = opts?.variantID;
  if (variantID == null) {
    return updateProduct(
      projectID,
      productID,
      { availableQuantity, revision: opts?.revision },
      opts?.requestInit
    );
  }
  return patchVariants(projectID, productID, opts, (variants) => {
    if (!variants.some((v) => v.id === variantID)) {
      throw new Error(`Variant ${variantID} not found on product ${productID}`);
    }
    return variants.map((v) =>
      v.id === variantID ? { ...v, availableQuantity } : v
    );
  });
}

const notificationTypes = zod.enum(["push", "email", "sms"]);

const notificationRequestSchema = zod.object({
  to: zod.array(zod.string()),
  title: zod.string(),
  body: zod.string().optional(),
  type: zod
    .union([notificationTypes, zod.array(notificationTypes)])
    .default("push"),
  emailOptions: zod
    .object({
      subject: zod.string().optional(),
      replyTo: zod.string().optional(),

      htmlText: zod.string().optional(),
    })
    .optional(),
  advanced: zod
    .object({
      /// This is a boolean flag that indicates whether the notification should be shown in the dashboard. DEFAULT: true.
      showInDashboard: zod.boolean().default(false),
    })
    .optional(),
});
export type NotificationRequest = zod.infer<typeof notificationRequestSchema>;

export const BitsnapBackend = {
  setCustomHost,
  getHost,
  setAuth,
  setApiKey,
  getProduct,
  getProducts,
  getCategories,
  getShopTestimonials,
  getProductTestimonials,
  getGoogleReviews,
  sendNotification,
  notifyProductAvailability,
  getManagedProduct,
  createProduct,
  updateProduct,
  upsertVariant,
  deleteVariant,
  setStock,
};

// Declared as `…Shape`: an alias with the name of its target is published as `type X = X`,
// because the bundler of the .d.ts files drops the qualifier.
export type {
  GetTestimonialsOptionsShape as GetTestimonialsOptions,
  GetGoogleReviewsOptionsShape as GetGoogleReviewsOptions,
  ProductVariantInputShape as ProductVariantInput,
  CreateProductInputShape as CreateProductInput,
  UpdateProductInputShape as UpdateProductInput,
};

export namespace BitsnapBackend {
  export type AuthConfig = BitsnapAuthConfig;
  export type GetProductsOptions = GetProductsOptionsShape;
  export type ProductSortKey = BitsnapModels.ProductSortKey;
  export type CategoryRef = BitsnapModels.CategoryRef;
  export type PublicCategory = BitsnapModels.PublicCategory;
  export type PublicCategoryList = BitsnapModels.PublicCategoryList;
  export type ResolvedBadge = BitsnapModels.ResolvedBadge;
  export type BadgeKey = BitsnapModels.BadgeKey;
  export type BadgeTone = BitsnapModels.BadgeTone;
  export type GetTestimonialsOptions = GetTestimonialsOptionsShape;
  export type Testimonial = BitsnapModels.Testimonial;
  export type TestimonialReply = BitsnapModels.TestimonialReply;
  export type ReviewedProduct = BitsnapModels.ReviewedProduct;
  export type TestimonialSummary = BitsnapModels.TestimonialSummary;
  export type TestimonialsPage = BitsnapModels.TestimonialsPage;
  export type GetGoogleReviewsOptions = GetGoogleReviewsOptionsShape;
  export type GoogleReviews = BitsnapModels.GoogleReviews;
  export type GoogleReview = BitsnapModels.GoogleReview;
  export type GoogleReviewReply = BitsnapModels.GoogleReviewReply;
  export type NotificationRequest = zod.infer<typeof notificationRequestSchema>;
  export type ManagedProduct = zod.infer<typeof managedProductSchema>;
  export type ManagedProductVariant = zod.infer<typeof managedVariantSchema>;
  export type ManagedProductStatus = zod.infer<typeof managedStatusSchema>;
  export type ProductVariantInput = ProductVariantInputShape;
  export type CreateProductInput = CreateProductInputShape;
  export type UpdateProductInput = UpdateProductInputShape;
  export type ProductWriteResult = zod.infer<typeof productWriteResultSchema>;
}

export { BitsnapApiError, createBitsnapClient };
export type { BitsnapAuthConfig };
