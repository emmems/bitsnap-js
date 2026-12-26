# Integrate bitsnap-js

`bitsnap-js` is the server SDK for public products, checkout links, notifications
and HMAC-SHA512 webhook verification, and a client for Bitsnap's public API
(`createBitsnapClient`). Use Node.js, including Next.js Node routes
or Astro with a Node adapter. Keep this package out of client components/islands,
with one exception: `bitsnap-js/search` is made for the browser.

## Install and configure

```sh
npm install bitsnap-js bitsnap-react
```

Use these application env names (the SDK does not load them):

- `BITSNAP_PROJECT_ID`: public project ID, not a numeric database ID.
- `BITSNAP_CLIENT_ID` & `BITSNAP_CLIENT_SECRET`: OAuth 2.1 M2M app credentials
  (recommended for server integrations; short-lived `bsat_…` access tokens,
  automatic refresh, zero-downtime secret rotation). Create in Settings → Developer.
- `BITSNAP_API_KEY`: static project API key (quick start / legacy) for
  authenticated operations, server test checkout and MCP. Use a test key
  (`bs_test_…`) while building, a live key (`bs_live_…`) only in production.
  No `NEXT_PUBLIC_` or `PUBLIC_` prefix.
- `BITSNAP_WEBHOOK_SECRET`: separate secret from the webhook configuration.

Store secrets in ignored `.env.local` (Next.js), `.env` (Astro), or deployment
server variables. Never put them in props, browser requests, HTML or agent chat.
Public product reads and normal checkout need no credentials.

## Fetch public products on the server

```ts
import { BitsnapBackend } from "bitsnap-js/backend";
import { BitsnapModels } from "bitsnap-js/models";

const projectID = process.env.BITSNAP_PROJECT_ID;
if (!projectID) throw new Error("Missing BITSNAP_PROJECT_ID");
const result = BitsnapModels.ProductsResultResultSchema.parse(
    await BitsnapBackend.getProducts(projectID, 20, 0),
  );
if (!result.data.success) throw new Error("Could not load products");
const products = result.data.result;
```

The schema parse works around broad response types in current declarations.
Use this in a Next.js server component or Astro frontmatter (`import.meta.env`
for Astro). `getProducts` accepts optional `{ category?, categoryGroups?, locale?, sort?, search?, includeDrafts? }`
as its fifth argument (`categoryGroups` filters AND across groups, OR within each group);
`getCategories(projectID, { locale?, group? })` returns `{ items }` of visible storefront
categories (each with `imageUrl`, server-sanitised `descriptionHtml`, `group` and typed `metadata`), and `getProduct(projectID, id)` returns its product at `result?.data.result`.
`getProducts` items may carry `badges` (`{ key, label, tone, kind }[]`, unknown strings possible) and `compareAtPrice`; draw a `sale` badge only next to the 30-day lowest price (`compareAtPrice`), never alone (Omnibus). `getProduct` has neither. Only `getProducts` sets them (not with `includeDrafts`, which uses the API v1 path); `compareAtPrice` pairs with `price`, and `sale` is dropped when the card and details prices differ.

## Search the shop from the browser

```ts
import { createShopSearchClient } from "bitsnap-js/search";

const shopSearch = createShopSearchClient({ projectId }); // the public project ID, no API key
const { products } = await shopSearch.search({ q, kinds: "product", limit: 8 }, { signal });
void shopSearch.trackClick({ q, position, resultKind: product.kind }); // when the buyer opens a result
```

- Call it from the buyer's browser, never from a server: limits count per IP address.
- The shop's domain must be set in Settings → Branding ("Website address"), or CORS blocks
  the answer. `localhost` is allowed. A page on a Bitsnap host passes `host: ""`, except a
  website uploaded as a ZIP. With a CSP, add `https://bitsnap.pl` to `connect-src`.
- Wait about 200 ms after the last key, abort the older request, send nothing for an empty box.
- Link to your own product page with `product.slug`, or use
  `resolveSearchUrl(item.url, answer.baseUrl)` (`null`: show no link).
- `price: null` means show no price, never 0; with `quoteOnly` show "Wyceń" (priced on request).
  Amounts are in minor units.
- `position` is the index in the result's own list, from 0. `trackClick` never rejects.
- Failures throw `BitsnapApiError`; branch on `e.status`: 404 search is off (hide the box),
  429 wait a few seconds, 503 shop on hold or maintenance, other 5xx try again later.

## Show the shop's reviews

`BitsnapBackend.getShopTestimonials(projectID, { limit?, offset?, rating? }, requestInit?)`
(whole shop) and `getProductTestimonials(projectID, productID, options?, requestInit?)`
return `{ testimonials, totalCount, summary }` without an API key. When `isAnonymous`,
show a localized "Anonymous" label, never look for a name. Pass the page to
bitsnap-react `<ShopTestimonials initialData={…} />` for SSR.

`BitsnapBackend.getGoogleReviews(projectID, { limit? }, requestInit?)` returns the shop's
Google reviews (`limit` 1-50, else `RangeError`) or `null`: render nothing on `null`.
Show them in their own block, never merged with the shop's reviews or averages, with
"Opinie z Google" attribution and a link to `mapsUri`; no filtering, no schema.org;
anonymous reviews have no name or photo (show "Anonymous").

## Call the public API (products, orders, checkout, test payments)

```ts
import { createBitsnapClient } from "bitsnap-js/client";

// Recommended: OAuth 2.1 M2M (short-lived tokens, automatic refresh, single-flight cache)
const bitsnap = createBitsnapClient({
  oauth: {
    clientId: process.env.BITSNAP_CLIENT_ID!,
    clientSecret: process.env.BITSNAP_CLIENT_SECRET!,
  },
});

// Alternative: static API key (`bs_test_…` / `bs_live_…`), `accessToken`, or `getAccessToken`
// const bitsnap = createBitsnapClient({ apiKey: process.env.BITSNAP_API_KEY! });

const { url, orderId } = await bitsnap.checkout.createCheckoutLink({
  items: [{ productId: "prodv2_…", quantity: 1 }],
  successUrl: "http://localhost:3000/thanks", // https, or http://localhost in test mode
});
// Test mode only: pay the test order without a card. Its webhooks fire.
await bitsnap.checkout.settleTestPayment({ orderId, outcome: "TEST_PAYMENT_OUTCOME_PAID" });
```

- Auth options (mutually exclusive): `{ oauth }` (recommended M2M `client_credentials`),
  `{ apiKey }`, `{ accessToken }`, or `{ getAccessToken }`. Reusable OAuth 2.1 M2M & PKCE
  helpers (`createClientCredentialsProvider`, `generatePkce`, `buildAuthorizeUrl`,
  `exchangeCode`, `refreshToken`, `revokeToken`) live in `bitsnap-js/oauth` (100% Web Crypto,
  no `node:*` imports).
- `oauth` and `getAccessToken` automatically retry once on HTTP `401` with
  `forceRefresh: true`, reusing the exact same `Idempotency-Key` on writes.
- Use `await bitsnap.resolveEnvironment()` to get `"test" | "live"` (cached; uses
  `bitsnap_environment` from `/oauth/token` with zero extra RTT when available, else
  `bitsnap.environment` or `account.get()`).
- Services: `account.get`, `products.{list,get,create,update}`,
  `categories.{list,create,update,delete,setProductCategories,listGroups,createGroup,updateGroup,deleteGroup,listTranslations,upsertTranslation,deleteTranslation}` (`products:read`/`products:write`),
  `orders.{list,get}`,
  `coupons.*`, `webhooks.{list,create,delete}`, `checkout.{createCheckoutLink,settleTestPayment}`,
  `stats.getSalesSummary`, `paymentLinks.{create,get,list,archive,send}` (quick
  payment links, live mode only; scopes `payment_links:read`/`payment_links:write`),
  `chat.*` (paid chat inbox, channels, moderation; scopes `chat:read`/`chat:write`).
  Call `account.get()` first: it shows the environment (`ENVIRONMENT_TEST`/`LIVE`),
  scopes and `canWrite`.
- Money is an integer in minor units with a currency: `{ amount: 4900, currency: "PLN" }`.
- Writes send an `Idempotency-Key` (random UUID). Pass `{ idempotencyKey }` as the
  last argument and reuse it on a retry; a retry then cannot create a second order.
- Failures throw `BitsnapApiError`; branch on `e.reason` (`writes_disabled`,
  `missing_scope`, `test_mode_only`, `revision_conflict`, `product_not_purchasable`, …),
  not on the message. Quote `e.requestId` when asking for help.
- Writes need the credential's write switch (Settings → Developer). `settleTestPayment`
  works only in test mode. Server only: the API refuses browser origins, and
  `clientSecret` throws in browser runtimes.
- `chat.createBuyerToken({ email, ttlSeconds? })` is server-only (live credential with
  `chat:write`): return only the token to the browser widget (`ChatThread` /
  `Channel` of bitsnap-react). Chat errors: `e.reason` (`chat_pack_empty`,
  `chat_blocked`, `chat_cooldown` with `e.retryAfter`, `chat_moderation` with `e.rule`).
- `chat.deleteChannel` is permanent (members, invites and all messages go; no undo):
  never call it without the user asking for that channel by name.
- `BitsnapBackend.setAuth(...)` configures OAuth M2M, `accessToken`, `getAccessToken`,
  or `apiKey` (cached client + token cache shared with `sendNotification`,
  `getProducts(..., { includeDrafts: true })`, and `createProduct`/`updateProduct`/`getManagedProduct`).
  `BitsnapBackend.setApiKey(apiKey)` delegates to `setAuth({ apiKey })`.

## CLI

`npx bitsnap …` is the same API from a terminal (`--json` on every command, no
prompts): `bitsnap login --key bs_test_…`, `bitsnap whoami --json`,
`bitsnap products create`, `bitsnap checkout create`, `bitsnap payments settle <orderId>`,
`bitsnap webhooks listen --forward http://localhost:3000/api/webhooks`,
`bitsnap webhooks trigger`. `webhooks listen` forwards signed test events to your
local webhook route; set the secret it prints as `BITSNAP_WEBHOOK_SECRET`.
Full reference: the CLI's AGENTS.md (`npx bitsnap --help --json`).

## Verify the raw webhook before processing

```ts
import { handleWebhook } from "bitsnap-js";

export async function POST(request: Request) {
  const secret = process.env.BITSNAP_WEBHOOK_SECRET;
  if (!secret) return new Response("Not configured", { status: 500 });
  const rawBody = await request.text();
  try {
    const result = await handleWebhook(
      rawBody, request.url, Object.fromEntries(request.headers), secret,
    );
    if (result.isErr) return new Response("Invalid signature", { status: 401 });
    // Validate result.projectId and environment. Persist/deduplicate eventData.id.
    // Add durable event processing before acknowledging production events.
    return new Response("OK");
  } catch {
    return new Response("Invalid payload", { status: 400 });
  }
}
```

Use `app/api/bitsnap/webhook/route.ts` with `runtime = "nodejs"` in Next.js.
Astro needs an `APIRoute` at `src/pages/api/bitsnap/webhook.ts`,
`export const prerender = false`, and an adapter. Check `output` and Node support.

## Avoid these mistakes

- Do not use `result.products`; the list is `result.data.result`.
- Use `Bitsnap.createCheckout(projectID, request)` from `bitsnap-js`. There is no
  standalone `createCheckout` export. Pass `accessToken` / `getAccessToken` / `apiKey`
  and `testMode: true` only on the server; non-2xx responses throw `BitsnapApiError`
  (with 1-time 401 retry for `getAccessToken`). For server-created links to existing
  products prefer `checkout.createCheckoutLink`.
- Do not call `request.json()` before verifying. Pass the raw text and full URL.
  The signature is in `X-Content-Signature` or the `sig` query parameter.
- Parsed webhook enums are numeric: test environment `1`, payment success `2`.
  Do not compare `result.eventData.event` to a string.
  An enum value newer than your SDK version (a new gateway or event) decodes
  as `0` and unknown fields are dropped; update `bitsnap-js` to read them.
- Do not fulfil orders from the success redirect. Verify the webhook and reject
  wrong projects. Separate test orders from production fulfilment.
- `BitsnapBackend.setAuth` / `BitsnapBackend.setApiKey` configure backend API calls
  and notifications, not `Bitsnap.createCheckout` or HMAC webhook verification.

## Verify

1. Use a test OAuth M2M app or test key (`bs_test_…`), create a checkout link and
   settle the test order (`checkout.settleTestPayment`, or `npx bitsnap payments settle <orderId>`).
   Old `api_…` keys are live keys; create a test OAuth app or key in Settings → Developer.
2. Confirm a Test webhook arrives and its signature verifies (locally:
   `npx bitsnap webhooks listen --forward http://localhost:3000/api/…`). Confirm tampering
   fails. Deduplicate verified events before deployment.
3. Build the site and grep the actual secrets in the built client bundle and
   source maps. Set nonempty secret env vars privately; never print them.

```sh
grep -rFq -- "$BITSNAP_CLIENT_SECRET" .next/static
grep -rFq -- "$BITSNAP_API_KEY" .next/static
grep -rFq -- "$BITSNAP_WEBHOOK_SECRET" .next/static
# Astro with Node: use dist/client/_astro instead of .next/static.
```

Exit 0 means a leak, 1 means no match, 2 means a search error. Check your adapter's
actual client output path. Fix leaks and rotate exposed keys before deploying.

## Full recipes

- [Next.js](https://docs.bitsnap.pl/en/guides/nextjs/)
- [Astro](https://docs.bitsnap.pl/en/guides/astro/)
- [SDK reference](https://docs.bitsnap.pl/en/reference/example/)
- [MCP](https://docs.bitsnap.pl/en/guides/mcp/)
- [bitsnap-integrate skill](https://docs.bitsnap.pl/skills/bitsnap-integrate/SKILL.md)
