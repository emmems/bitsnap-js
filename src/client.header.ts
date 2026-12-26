import type { Interceptor } from "@connectrpc/connect";

// Replaced by tsup `define` at build time (see tsup.config.ts).
declare const PACKAGE_VERSION: string | undefined;

export const CLIENT_HEADER_NAME = "X-Bitsnap-Client";

const version =
  typeof PACKAGE_VERSION === "string" ? PACKAGE_VERSION : "0.0.0-dev";

export const CLIENT_HEADER_VALUE = `bitsnap-js@${version}`;

/** Query parameter that carries the same value where a header would cost a CORS preflight. */
export const CLIENT_QUERY_PARAM = "bs_client";

/**
 * Spread into the `headers` of any fetch call to the bitsnap API, except a GET
 * from the browser: use `withClientParam` there.
 */
export const clientHeaders: Record<string, string> = {
  [CLIENT_HEADER_NAME]: CLIENT_HEADER_VALUE,
};

/**
 * Adds `bs_client=<package>@<version>` to a URL without a fragment. For GETs from
 * the browser: a custom header would make every new URL need its own CORS preflight.
 */
export function withClientParam(url: string): string {
  const separator = !url.includes("?") ? "?" : /[?&]$/.test(url) ? "" : "&";
  return `${url}${separator}${CLIENT_QUERY_PARAM}=${encodeURIComponent(CLIENT_HEADER_VALUE)}`;
}

/** Connect interceptor adding the client header to every RPC. */
export const clientHeaderInterceptor: Interceptor = (next) => (req) => {
  req.header.set(CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE);
  return next(req);
};
