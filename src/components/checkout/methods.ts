import { clientHeaders } from "../../client.header";
import { BitsnapApiError } from "../../errors";
import type { GetAccessTokenFn } from "../../client";
import { HOST } from "./constants";
import { buildURL } from "./helper.methods";
import { Err } from "./lib/err";
import { LinkRequest } from "./link.request.schema";

export type CreateCheckoutRequest = LinkRequest & {
  apiKey?: string;
  accessToken?: string;
  getAccessToken?: GetAccessTokenFn;
  testMode?: boolean;
};

export namespace Bitsnap {

  export async function createPaymentURL(projectID: string, request: LinkRequest) {

    request = injectReferenceToRequestIfNeeded(request);

    const result = await fetch(buildURL(projectID, "/buy"), {
      method: "POST",
      headers: {
        ...clientHeaders,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(request),
    });

    if (result.status != 200) {
      console.warn(
        "result",
        await result.text(),
        result.status,
        result.statusText,
      );
      return Err("internal-error", "internal");
    }

    const response: { url: string; sessionID: string } = await result.json();

    return {
      url: response.url,
    };
  }

  export async function createCheckout(
    projectID: string,
    request: CreateCheckoutRequest,
  ) {
    const { apiKey, accessToken, getAccessToken, testMode, ...body } = request;

    const hasApiKey = apiKey !== undefined;
    const hasAccessToken = accessToken !== undefined;
    const hasGetAccessToken = getAccessToken !== undefined;

    const authCount =
      (hasApiKey ? 1 : 0) +
      (hasAccessToken ? 1 : 0) +
      (hasGetAccessToken ? 1 : 0);
    if (authCount > 1) {
      throw new Error(
        "Bitsnap.createCheckout: specify at most one of apiKey, accessToken, or getAccessToken.",
      );
    }

    if (hasGetAccessToken && typeof getAccessToken !== "function") {
      throw new Error(
        "Bitsnap.createCheckout: getAccessToken must be a function.",
      );
    }

    let staticToken: string | undefined;
    if (hasAccessToken) {
      if (typeof accessToken !== "string" || accessToken.trim() === "") {
        throw new Error(
          "Bitsnap.createCheckout: accessToken must be a non-empty string.",
        );
      }
      staticToken = accessToken.trim();
    } else if (hasApiKey) {
      if (typeof apiKey !== "string" || apiKey.trim() === "") {
        throw new Error(
          "Bitsnap.createCheckout: apiKey must be a non-empty string.",
        );
      }
      staticToken = apiKey.trim();
    }

    const path = testMode
      ? `/api/payment/link/auto/${projectID}/test`
      : `/api/payment/link/auto/${projectID}`;

    const tokenProvider =
      typeof getAccessToken === "function" ? getAccessToken : undefined;
    const canRefresh = tokenProvider !== undefined;
    const serializedBody = JSON.stringify(body);

    for (let attempt = 0; ; attempt++) {
      let token: string | undefined;
      if (tokenProvider !== undefined) {
        token = await tokenProvider({ forceRefresh: attempt > 0 });
        if (typeof token !== "string" || token.trim() === "") {
          throw new Error("Bitsnap.createCheckout: getAccessToken returned an empty token.");
        }
        token = token.trim();
      } else {
        token = staticToken;
      }

      const headers: Record<string, string> = {
        ...clientHeaders,
        "Content-Type": "application/json",
        ...(token != null ? { Authorization: `Bearer ${token}` } : {}),
      };

      const response = await fetch(HOST + path, {
        method: "POST",
        headers,
        body: serializedBody,
      });

      if (response.status === 401 && canRefresh && attempt === 0) {
        await response.body?.cancel().catch(() => {});
        continue;
      }

      const text = await response.text();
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

      const payload = parsed as { url: string };
      return {
        status: "ok",
        redirectURL: payload.url,
      };
    }
  }

  export function getReferenceIfPossible(): string | undefined {
    if (typeof localStorage == "undefined") {
      return undefined;
    }
    const refLink = localStorage.getItem("bitsnap-ref");
    if (refLink == null) {
      return undefined;
    }
    return refLink;
  }

  export function injectReferenceToRequestIfNeeded(
    request: LinkRequest,
  ): LinkRequest {
    const ref = getReferenceIfPossible();
    if (ref == null) {
      return request;
    }

    if (request.metadata == null) {
      request.metadata = {};
    }
    request.metadata["ref"] = ref;
    return request;
  }
}
