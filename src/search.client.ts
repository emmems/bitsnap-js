import { clientHeaders, withClientParam } from "./client.header";
import { BitsnapApiError } from "./errors";
import {
  type SearchKind as ShopSearchKind,
  type SearchSort as ShopSearchSort,
  type ShopSearchResponse,
  ShopSearchResponseSchema,
} from "./search.models";

export { BitsnapApiError };
export type {
  AnswerCard,
  SearchKind as ShopSearchKind,
  SearchPageKind as ShopSearchPageKind,
  SearchSort as ShopSearchSort,
  ShopSearchCategory,
  ShopSearchOwnResult,
  ShopSearchPage,
  ShopSearchPrice,
  ShopSearchProduct,
  ShopSearchResponse,
} from "./search.models";

const DEFAULT_HOST = "https://bitsnap.pl";
const DEFAULT_TIMEOUT_MS = 10_000;
/** The longest delay `setTimeout` can hold; a longer one, or Infinity, would fire at once. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
/** The longest `q` the click endpoint takes. */
const MAX_CLICK_QUERY_LENGTH = 500;

/** What to search for. The server uses its default for a parameter you leave out. */
export type ShopSearchQuery = {
  /** What the buyer typed. The server trims it and reads the first 100 characters. */
  q: string;
  /** Language of the texts: `pl-PL` (default), `en` or `en-US`. */
  locale?: string;
  /** Only results of these kinds (default all). Does not touch the answer cards. */
  kinds?: ShopSearchKind | (string & {}) | readonly (ShopSearchKind | (string & {}))[];
  /** `false` leaves the answer cards out. Default `true`. */
  answerCards?: boolean;
  /** Category slugs, at most 10: only products in at least one of them, without answer cards. */
  category?: string | readonly string[];
  /** Default `relevance`. */
  sort?: ShopSearchSort;
  /** Only products a buyer can buy now. Default `false`. */
  inStockOnly?: boolean;
  /** Results on a page, all kinds together, 1-48 (default 10). */
  limit?: number;
  /** Results to skip, at most 10000 (default 0). Raise it by `limit` for the next page. */
  offset?: number;
};

/** A result the buyer opened. */
export type ShopSearchClick = {
  /** The query of the search. */
  q: string;
  /**
   * Place of the result in its own list (`products`, `categories` or `pages`) of
   * the answer; the first one is 0.
   */
  position: number;
  /** The `kind` of the result. */
  resultKind: ShopSearchKind | (string & {});
};

export type SearchShopParams = ShopSearchQuery & {
  /** The public project ID. */
  projectId: string;
};
export type TrackSearchClickParams = ShopSearchClick & {
  /** The public project ID. */
  projectId: string;
};

export type ShopSearchRequestOptions = {
  /**
   * Default `https://bitsnap.pl`. A page on a Bitsnap host (`<name>.bitsnap.site`
   * or a domain connected to Bitsnap) passes `""` to call its own host, except a
   * website uploaded as a ZIP: it serves no API and keeps the default.
   */
  host?: string;
  /** Replace `fetch` (tests, proxies). */
  fetch?: typeof fetch;
  /** Give up after this many ms, reading the answer included. Default 10000. */
  timeoutMs?: number;
  /** Abort it when the buyer types on. */
  signal?: AbortSignal;
};

export type ShopSearchClientOptions = Omit<ShopSearchRequestOptions, "signal"> & {
  /** The public project ID. */
  projectId: string;
};

export type ShopSearchClient = ReturnType<typeof createShopSearchClient>;

/**
 * Runs `work` until it ends, `ms` pass or `signal` aborts, whichever is first.
 * It rejects by itself as well as aborting `work`, so a replaced `fetch` that
 * ignores its signal cannot hang the caller.
 */
function withDeadline<T>(
  ms: number,
  signal: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const controller = new AbortController();
    const stop = (reason: unknown) => {
      cleanUp();
      reject(reason);
      controller.abort(reason);
    };
    const onAbort = () =>
      stop(signal?.reason ?? new DOMException("Bitsnap request aborted", "AbortError"));
    const timer = setTimeout(
      () => stop(new DOMException(`Bitsnap request timed out after ${ms} ms`, "TimeoutError")),
      Math.min(ms, MAX_TIMEOUT_MS),
    );
    const cleanUp = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });
    work(controller.signal).then(
      (value) => {
        cleanUp();
        resolve(value);
      },
      (error) => {
        cleanUp();
        reject(error);
      },
    );
  });
}

/** Sends one request and returns the parsed body (raw text when it is not JSON). */
async function send(
  projectId: string,
  pathAndQuery: string,
  init: RequestInit,
  options: ShopSearchRequestOptions,
): Promise<unknown> {
  if (typeof projectId !== "string" || projectId === "") {
    throw new Error("Bitsnap search: projectId is required.");
  }
  const host = (options.host ?? DEFAULT_HOST).replace(/\/+$/, "");
  const url = `${host}/api/integrations/${encodeURIComponent(projectId)}/public-commerce/${pathAndQuery}`;
  // A plain variable: called as `options.fetch(…)`, a browser's fetch throws "Illegal invocation".
  const doFetch = options.fetch ?? globalThis.fetch;

  return withDeadline(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, options.signal, async (signal) => {
    const response = await doFetch(url, { ...init, credentials: "omit", signal });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {}
    if (!response.ok) {
      throw BitsnapApiError.fromResponse(
        response.status,
        body,
        response.headers.get("x-request-id") ?? undefined,
        { get: (name) => response.headers.get(name) ?? (name === "retry-after" ? bodyRetryAfter(body) : null) },
      );
    }
    return body;
  });
}

/** A page on another origin cannot read `Retry-After`; the maintenance answer repeats it in the body. */
function bodyRetryAfter(body: unknown): string | null {
  const seconds = (body as { retryAfter?: unknown } | null)?.retryAfter;
  return seconds == null ? null : String(seconds);
}

/**
 * Searches a shop: products, categories, pages and short answers about its
 * rules. No API key. Call it from the buyer's browser, because the limits count
 * per IP address.
 *
 * Rejects with
 * - `BitsnapApiError` on a non-2xx answer: decide by `status` (404 search is off,
 *   429 too many requests, 503 shop on hold or maintenance), see also `retryAfter`;
 * - the reason of `signal` (an `AbortError` by default) when you abort it;
 * - a `DOMException` named `TimeoutError` after `timeoutMs`;
 * - an `Error` when the answer is not a search answer, e.g. an HTML page.
 */
export async function searchShop(
  params: SearchShopParams,
  options: ShopSearchRequestOptions = {},
): Promise<ShopSearchResponse> {
  const query = new URLSearchParams();
  const set = (name: string, value: string | number | undefined) => {
    if (value != null) query.set(name, String(value));
  };
  const setList = (name: string, value: string | readonly string[] | undefined) =>
    set(name, (typeof value === "string" ? value : value?.join(",")) || undefined);
  const setFlag = (name: string, value: boolean | undefined) =>
    set(name, value == null ? undefined : value ? "1" : "0");
  set("q", params.q);
  set("locale", params.locale);
  setList("kinds", params.kinds);
  setFlag("answerCards", params.answerCards);
  setList("category", params.category);
  set("sort", params.sort);
  setFlag("inStockOnly", params.inStockOnly);
  set("limit", params.limit);
  set("offset", params.offset);

  const body = await send(params.projectId, withClientParam(`search?${query}`), {}, options);
  const parsed = ShopSearchResponseSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `Bitsnap search: the server did not send a search answer (${issue?.path.join(".") || "body"}: ${issue?.message}). Check \`host\`.`,
    );
  }
  return parsed.data;
}

/**
 * Counts a click on a result, so the seller sees which searches lead somewhere.
 * Call it when the buyer opens the result and do not wait for it: the request
 * outlives the page. It never throws or rejects. Not for answer cards.
 */
export async function trackSearchClick(
  params: TrackSearchClickParams,
  options: ShopSearchRequestOptions = {},
): Promise<void> {
  try {
    const q = params.q.trim().slice(0, MAX_CLICK_QUERY_LENGTH);
    if (q === "") return;
    await send(
      params.projectId,
      "search-click",
      {
        method: "POST",
        headers: { ...clientHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ q, position: params.position, result_kind: params.resultKind }),
        keepalive: true,
      },
      options,
    );
  } catch {
    // A click that was not counted must not disturb the page the buyer opens.
  }
}

/** `searchShop` and `trackSearchClick` bound to one project. */
export function createShopSearchClient(options: ShopSearchClientOptions) {
  const { projectId, ...shared } = options;
  return {
    /** See `searchShop`. */
    search: (query: ShopSearchQuery, opts?: { signal?: AbortSignal }) =>
      searchShop({ ...query, projectId }, { ...shared, signal: opts?.signal }),
    /** See `trackSearchClick`: never throws or rejects. */
    trackClick: (click: ShopSearchClick, opts?: { signal?: AbortSignal }) =>
      trackSearchClick({ ...click, projectId }, { ...shared, signal: opts?.signal }),
  };
}

/**
 * The absolute address of a result or answer card link: `resolveSearchUrl(item.url, answer.baseUrl)`.
 * `null` stays `null` (show the result without a link), and so does a malformed URL.
 * Only `http:` and `https:` links are returned, because the value goes into an `href`, where `javascript:` would run.
 */
export function resolveSearchUrl(
  url: string | null | undefined,
  baseUrl: string,
): string | null {
  if (!url) return null;
  try {
    const { href, protocol } = new URL(url, baseUrl);
    return protocol === "https:" || protocol === "http:" ? href : null;
  } catch {
    return null;
  }
}
