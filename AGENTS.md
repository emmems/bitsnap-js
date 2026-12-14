# Integrate bitsnap-js

`bitsnap-js` is the server SDK for public products, checkout links, notifications
and HMAC-SHA512 webhook verification, and a client for Bitsnap's public API
(`createBitsnapClient`). Use Node.js, including Next.js Node routes
or Astro with a Node adapter. Keep this package out of client components/islands.

## Install and configure

```sh
npm install bitsnap-js bitsnap-react
```

Use these application env names (the SDK does not load them):

- `BITSNAP_PROJECT_ID`: public project ID, not a numeric database ID.
- `BITSNAP_API_KEY`: secret project API key for authenticated operations, server
  test checkout and MCP. Use a test key (`bs_test_…`) while building, a live key
  (`bs_live_…`) only in production. No `NEXT_PUBLIC_` or `PUBLIC_` prefix.
- `BITSNAP_WEBHOOK_SECRET`: separate secret from the webhook configuration.

Store secrets in ignored `.env.local` (Next.js), `.env` (Astro), or deployment
server variables. Never put them in props, browser requests, HTML or agent chat.
Public product reads and normal checkout need no API key.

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

const bitsnap = createBitsnapClient({ apiKey: process.env.BITSNAP_API_KEY! });

const { url, orderId } = await bitsnap.checkout.createCheckoutLink({
  items: [{ productId: "prodv2_…", quantity: 1 }],
  successUrl: "http://localhost:3000/thanks", // https, or http://localhost with a test key
});
// Test key only: pay the test order without a card. Its webhooks fire.
await bitsnap.checkout.settleTestPayment({ orderId, outcome: "TEST_PAYMENT_OUTCOME_PAID" });
```

- Services: `account.get`, `products.{list,get,create,update}`,
  `categories.{list,create,update,delete,setProductCategories,listGroups,createGroup,updateGroup,deleteGroup,listTranslations,upsertTranslation,deleteTranslation}` (`products:read`/`products:write`),
  `orders.{list,get}`,
  `coupons.*`, `webhooks.{list,create,delete}`, `checkout.{createCheckoutLink,settleTestPayment}`,
  `stats.getSalesSummary`, `paymentLinks.{create,get,list,archive,send}` (quick
  payment links, live keys only; scopes `payment_links:read`/`payment_links:write`),
  `chat.*` (paid chat inbox, channels, moderation; scopes `chat:read`/`chat:write`).
  Call `account.get()` first: it shows the environment (`ENVIRONMENT_TEST`/`LIVE`),
  scopes and `canWrite`.
- Money is an integer in minor units with a currency: `{ amount: 4900, currency: "PLN" }`.
- Writes send an `Idempotency-Key` (random UUID). Pass `{ idempotencyKey }` as the
  last argument and reuse it on a retry; a retry then cannot create a second order.
- Failures throw `BitsnapApiError`; branch on `e.reason` (`writes_disabled`,
  `missing_scope`, `test_mode_only`, `revision_conflict`, `product_not_purchasable`, …),
  not on the message. Quote `e.requestId` when asking for help.
- Writes need the key's write switch (Settings → Developer). `settleTestPayment`
  works only with test keys. Server only: the API refuses browser origins.
- `chat.createBuyerToken({ email, ttlSeconds? })` is server-only (live key with
  `chat:write`): return only the token to the browser widget (`ChatThread` /
  `Channel` of bitsnap-react). Chat errors: `e.reason` (`chat_pack_empty`,
  `chat_blocked`, `chat_cooldown` with `e.retryAfter`, `chat_moderation` with `e.rule`).
- `chat.deleteChannel` is permanent (members, invites and all messages go; no undo):
  never call it without the user asking for that channel by name.
- `BitsnapBackend.createProduct/updateProduct/getManagedProduct/...` use this client.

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
  standalone `createCheckout` export. Pass `apiKey` and `testMode: true` only on
  the server. Check `redirectURL`; the SDK does not check HTTP status. For
  server-created links to existing products prefer `checkout.createCheckoutLink`.
- Do not call `request.json()` before verifying. Pass the raw text and full URL.
  The signature is in `X-Content-Signature` or the `sig` query parameter.
- Parsed webhook enums are numeric: test environment `1`, payment success `2`.
  Do not compare `result.eventData.event` to a string.
  An enum value newer than your SDK version (a new gateway or event) decodes
  as `0` and unknown fields are dropped; update `bitsnap-js` to read them.
- Do not fulfil orders from the success redirect. Verify the webhook and reject
  wrong projects. Separate test orders from production fulfilment.
- `BitsnapBackend.setApiKey` configures notifications, not checkout/HMAC.

## Verify

1. Use a test key (`bs_test_…`), create a checkout link and settle the test order
   (`checkout.settleTestPayment`, or `npx bitsnap payments settle <orderId>`).
   Old `api_…` keys are live keys; create a test key in Settings → Developer.
2. Confirm a Test webhook arrives and its signature verifies (locally:
   `npx bitsnap webhooks listen --forward http://localhost:3000/api/…`). Confirm tampering
   fails. Deduplicate verified events before deployment.
3. Build the site and grep the actual secrets in the built client bundle and
   source maps. Set nonempty secret env vars privately; never print them.

```sh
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
