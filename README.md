# Bitsnap JS Backend Library

## Instructions for coding agents

Read [AGENTS.md](./AGENTS.md) first. Follow the
[Next.js](https://docs.bitsnap.pl/en/guides/nextjs/) or
[Astro](https://docs.bitsnap.pl/en/guides/astro/) recipe. Keep API keys and webhook
secrets on the server. The project ID is public.

The library is designed to provide backend methods for integrating Bitsnap e-commerce functionality into JavaScript/TypeScript backend applications, with focus on:

- Payment processing
- Product management
- Webhook support
- Notification handling

It uses modern libraries like:

- Zod for schema validation
- Protocol Buffers for data serialization
- Connect RPC for API communication

## Capabilities

### Public API client & OAuth 2.1:

- `createBitsnapClient`: products, categories, orders, coupons, webhooks, checkout links, test payments, stats
- OAuth 2.1 M2M (`client_credentials`) with proactive token refresh, single-flight locking, and automatic 401 retry preserving `Idempotency-Key`
- `bitsnap-js/oauth`: Web Crypto OAuth 2.1 M2M provider and PKCE helpers (`generatePkce`, `buildAuthorizeUrl`, `exchangeCode`, `refreshToken`, `revokeToken`), zero `node:*` imports
- Test credentials (`bs_test_…` or test M2M apps) and the test gateway: settle test orders with `settleTestPayment`
- `Idempotency-Key` on every write, typed `BitsnapApiError`
- `chat`: the creator side of the paid chat (inbox, replies, channels, moderation) and buyer tokens for the embedded widget

### Product Management:

- Fetches product details from Bitsnap
- Retrieves product lists with pagination, category filtering, sorting and search
- Lists storefront-visible product categories (`BitsnapBackend.getCategories`)
- Reads published reviews of the whole shop or of one product (`BitsnapBackend.getShopTestimonials`, `getProductTestimonials`)
- Reads the shop's Google Business Profile reviews (`BitsnapBackend.getGoogleReviews`)
- Searches a shop from the buyer's browser (`bitsnap-js/search`)
- Handles product variants
- Supports product availability notifications

### Payment Processing:

- Creates checkout/payment links
- Supports test and production modes
- Handles payment redirects

### Webhook Handling:

- Validates webhook signatures
- Processes webhook events
- Supports HMAC SHA-512 signature verification

### Notifications:

- Sends push, email, and SMS notifications
- Notifies users about product availability
- Configurable notification options

## Installation

```bash
npm install bitsnap-js
# or
pnpm add bitsnap-js
# or
yarn add bitsnap-js
```

## Public API client (`createBitsnapClient`)

`createBitsnapClient` talks to Bitsnap's public merchant API (`/api/v1`): products,
orders, coupons, webhook endpoints, checkout links, test payments, sales stats.
It is plain `fetch` with JSON, has no extra dependencies, and works only on the
server (the API refuses browser origins; a secret in a browser is a leaked secret).

```ts
import { createBitsnapClient } from "bitsnap-js/client";

// Recommended: OAuth 2.1 M2M (client_credentials)
const bitsnap = createBitsnapClient({
  oauth: {
    clientId: process.env.BITSNAP_CLIENT_ID!,
    clientSecret: process.env.BITSNAP_CLIENT_SECRET!,
    // optional: scopes: ["products:read", "orders:read"],
  },
});

const env = await bitsnap.resolveEnvironment(); // "test" | "live" (cached; zero extra RTT for M2M)
const { projectName, environment, canWrite } = await bitsnap.account.get();
const { products, nextCursor } = await bitsnap.products.list({ limit: 20 });

const { product } = await bitsnap.products.create({
  name: "Ebook",
  price: { amount: 4900, currency: "PLN" }, // minor units: 49.00 PLN
  status: "PRODUCT_STATUS_PUBLISHED",
});

const { url, orderId } = await bitsnap.checkout.createCheckoutLink({
  items: [{ productId: product.id, quantity: 1 }],
  successUrl: "http://localhost:3000/thanks",
});
```

### Authentication options (`createBitsnapClient`)

Pass **exactly one** authentication option (mutually exclusive):

- `oauth`: OAuth 2.1 M2M `client_credentials` (**recommended for servers**). Fetches short-lived `bsat_…` tokens, caches them in memory with a single-flight lock, refreshes proactively (`refreshLeewaySec`, default `60`s), and automatically retries once on HTTP `401` (preserving the exact `Idempotency-Key` on writes). Throws immediately if used in a browser runtime.
- `getAccessToken`: `(ctx?: { forceRefresh?: boolean; signal?: AbortSignal }) => string | Promise<string>` — dynamic Bearer token provider (e.g. a shared `createClientCredentialsProvider` or user OAuth token store). Retries once on HTTP `401` with `{ forceRefresh: true }` and preserves `Idempotency-Key`.
- `accessToken`: static or externally managed `bsat_…` token.
- `apiKey`: project API key (`bs_test_…` / `bs_live_…`) for quick start or legacy integrations.

Common options: `host` (default `https://bitsnap.pl`), `fetch`, `timeoutMs` (default `30000`), `headers` (cannot override `Authorization`), `environment` (`"test" | "live"` hint). Each method call also accepts `{ idempotencyKey?, signal?, headers? }` as its last argument.

### Environment detection (`environment` & `resolveEnvironment()`)

- `bitsnap.environment` is synchronous (`"test" | "live" | undefined`), derived from the `apiKey` prefix or explicit `options.environment` (`undefined` for opaque tokens unless `options.environment` is set).
- `await bitsnap.resolveEnvironment()` returns `"test" | "live"` and caches the result per client instance. For M2M `{ oauth }` clients it uses `bitsnap_environment` returned by `/oauth/token` with zero extra RTT; otherwise it falls back to `bitsnap.environment` or `bitsnap.account.get()`.

### OAuth 2.1 helpers (`bitsnap-js/oauth`)

`bitsnap-js/oauth` uses 100% Web Crypto (`globalThis.crypto.subtle` & `getRandomValues`) with zero `node:*` imports, so it works on Node 20+, Bun, Deno, and Edge runtimes.

```ts
import {
  createClientCredentialsProvider,
  generatePkce,
  buildAuthorizeUrl,
  exchangeCode,
  refreshToken,
  revokeToken,
} from "bitsnap-js/oauth";

// Reusable M2M token provider (server-only)
const provider = createClientCredentialsProvider({
  clientId: process.env.BITSNAP_CLIENT_ID!,
  clientSecret: process.env.BITSNAP_CLIENT_SECRET!,
  scopes: ["products:read", "orders:read"],
  authMethod: "client_secret_basic", // or "client_secret_post"
  refreshLeewaySec: 60,
});

const token = await provider.getToken();
const meta = provider.getMetadata(); // { expiresAtMs, scope, environment, projectId }
provider.clearCache();

// OAuth 2.1 Authorization Code + PKCE (S256)
const { codeVerifier, codeChallenge } = await generatePkce();
const authorizeUrl = buildAuthorizeUrl({
  clientId: "your-client-id",
  redirectUri: "https://app.example.com/oauth/callback",
  codeChallenge,
  state: "random-csrf-state",
  scope: ["products:read", "offline_access"],
});

const tokens = await exchangeCode({
  code: "authorization-code",
  clientId: "your-client-id",
  redirectUri: "https://app.example.com/oauth/callback",
  codeVerifier,
});

const renewed = await refreshToken({
  refreshToken: tokens.refreshToken!,
  clientId: "your-client-id",
});

await revokeToken({
  token: renewed.accessToken,
  tokenTypeHint: "access_token",
  clientId: "your-client-id",
});
```

### Test keys and the test gateway

API keys are created in **Settings → Developer**. A **test key** (`bs_test_…`)
creates **test-mode** orders that move no money, so you can build and test a whole
purchase flow; a **live key** (`bs_live_…`) creates real ones. `client.environment`
says which one a key is (`"test"` / `"live"`).

With a test key you do not need a card: create a checkout link, then settle the
order as if the buyer paid. The order's webhooks and emails fire like a real payment.

```ts
await bitsnap.checkout.settleTestPayment({
  orderId,
  outcome: "TEST_PAYMENT_OUTCOME_PAID", // or "TEST_PAYMENT_OUTCOME_FAILED"
});
```

`settleTestPayment` is refused for live keys (reason `test_mode_only`) and for
orders that are not waiting for a payment (`order_not_settleable`).

### Methods

| Service | Methods |
| --- | --- |
| `account` | `get()` |
| `products` | `list(req)` (supports `category`, `sort`, `search`, `includeDrafts`), `get(id)`, `create(req)`, `update(req)` |
| `categories` | `list(req?)`, `create(req)`, `update(req)`, `delete({ id })`, `setProductCategories(req)` |
| `orders` | `list(req)`, `get(id)` |
| `coupons` | `list()`, `create`, `update`, `delete`, `createCode`, `updateCode`, `deleteCode` |
| `webhooks` | `list()`, `create(req)` (returns `signingSecret` once), `delete({ id })` |
| `checkout` | `createCheckoutLink(req)`, `settleTestPayment(req)` |
| `paymentLinks` | `create(req)`, `get(id)`, `list(req?)`, `archive(id)`, `send(req)` (see [Payment links](#payment-links)) |
| `stats` | `getSalesSummary(req)` |
| `chat` | `createBuyerToken`, `listThreads`, `listMessages`, `replyToThread`, `listChannels`, `createChannel`, `updateChannel`, `removeFromChannel`, `listChannelMembers`, `deleteChannel`, `getSettings`, `updateSettings`, `listBlocks`, `putBlock`, `deleteBlock`, `listReports`, `updateReport` (see [Chat](#chat)) |

Every method returns the API's response message (`{ products, nextCursor }`,
`{ product }`, …) with lowerCamelCase fields, enum names such as
`ORDER_STATUS_PAID` and RFC 3339 timestamps; all types are exported
(`import type { Product } from "bitsnap-js/client"`). Lists use cursors: pass
the `nextCursor` of a page to get the next one (`""` means the last page). Each
call also takes `{ idempotencyKey?, signal? }` as its last argument.

Options of `createBitsnapClient`: one of `oauth`, `getAccessToken`, `accessToken`, or `apiKey` (mutually exclusive), plus optional `host` (default `https://bitsnap.pl`), `fetch`, `timeoutMs` (default 30000), `headers`, `environment`.

### Idempotency-Key

Every write (create/update/delete, `createCheckoutLink`, `settleTestPayment`)
sends an `Idempotency-Key` header: a random UUID per call, or the one you pass.
A retry with the same key and the same body returns the first answer instead of
creating a second product or order; the same key with a different body fails with
reason `idempotency_key_reused`. To make a retry safe, derive the key from your own
operation id and reuse it:

```ts
await bitsnap.checkout.createCheckoutLink(request, { idempotencyKey: `cart-${cartId}` });
```

### Errors

Every failed call throws `BitsnapApiError`:

| Field | Meaning |
| --- | --- |
| `status` | HTTP status |
| `code` | The reason in upper case (`MISSING_SCOPE`, `REVISION_CONFLICT`, …), as in 1.x |
| `connectCode` | Connect code (`permission_denied`, `not_found`, `aborted`, …) |
| `reason` | Stable machine-readable reason: `missing_scope`, `writes_disabled`, `test_mode_only`, `revision_conflict`, `product_not_found`, `rate_limited`, … Branch on this |
| `metadata` | Extra facts, e.g. `{ scope: "products:write" }` |
| `requestId` | `X-Request-ID`; quote it when you report a problem |
| `rule` | Chat: the channel rule behind `chat_moderation` (`banned_word`, `link`, `media`), from `metadata.rule` |
| `retryAfter` | Seconds to wait (`Retry-After` header or `metadata.retry_after`); set on `chat_cooldown` |
| `detail` / `body` | The server's message / the parsed response |

```ts
import { BitsnapApiError } from "bitsnap-js/errors";

try {
  await bitsnap.products.update({ id, revision: 3, name: "New" });
} catch (e) {
  if (e instanceof BitsnapApiError && e.reason === "revision_conflict") {
    // read the product again and retry
  }
}
```

Network failures and timeouts throw the underlying `fetch` error.

### Categories & sorting

`bitsnap.categories` manages product categories and product-to-category
assignments (reads need `products:read`, writes need `products:write` plus the
key's write switch; shared across test and live mode, like products).

```ts
const { categories } = await bitsnap.categories.list({ visibleOnly: true });

const { category } = await bitsnap.categories.create({
  name: "Ebooks",
  description: "Digital books",
  defaultSort: "bestselling",
});

await bitsnap.categories.setProductCategories({
  productId: "prodv2_…",
  categoryIds: [category.id], // replaces assignments (max 20)
});

const { products, nextCursor } = await bitsnap.products.list({
  category: "ebooks", // slug, cat_… id, or comma-separated list (max 10)
  sort: "price_asc", // manual | newest | updated | name_asc | name_desc | price_asc | price_desc | bestselling
  limit: 20,
});
```

#### Category images and rich-text descriptions (1.11.0)

A category can have a picture (`imageUrl`, an absolute `https:` URL) and a
rich-text description (`descriptionHtml`). `categories.create` and
`categories.update` accept both; on `update`, `undefined` keeps the current
value and `""` clears it. If you send `descriptionHtml` without `description`,
the server derives the plain-text `description` from it, unless the current
`description` was written by hand: on `update` that one is kept. A bad value throws
`BitsnapApiError` with `reason: "invalid_request"` and `e.metadata.field` set to
`"image_url"` or `"description_html"`.

```ts
await bitsnap.categories.update({
  id: "cat_…",
  imageUrl: "https://cdn.example.com/ebooks.png",
  descriptionHtml: "<p>All our <strong>ebooks</strong>.</p>",
});

await bitsnap.categories.update({ id: "cat_…", imageUrl: "" }); // clears the picture
```

Render them from the public storefront list (`getCategories` needs no API key
and returns `null` for an unset field, also when the server is older than this
feature):

```tsx
import { BitsnapBackend } from "bitsnap-js/backend";

const { items } = await BitsnapBackend.getCategories(projectID);

// c.imageUrl: string | null, c.descriptionHtml: string | null
const list = items.map((c) => (
  <section key={c.id}>
    {c.imageUrl && <img src={c.imageUrl} alt="" width={48} height={48} />}
    <h2>{c.name}</h2>
    {c.descriptionHtml && (
      <div dangerouslySetInnerHTML={{ __html: c.descriptionHtml }} />
    )}
  </section>
));
```

`descriptionHtml` is sanitised on the server. Only `p`, `br`, `h2`–`h4`,
`strong`/`b`, `em`/`i`, `u`, `s`, `ul`/`ol`/`li`, `blockquote` and links with an
`https` or `mailto` URL survive. You can render it as is, but nothing stops a
site from sanitising it again (for example with DOMPurify) as defence in depth.
The API v1 `categories.list` returns the same fields as `""` when unset.

### Product badges (1.12.0)

`BitsnapBackend.getProducts` items carry optional `badges`: labels the shop
computes for you (`sale`, `sold_out`, `coming_soon`, `last_pieces`, `new`),
ordered by priority and already capped by the server. Each badge is
`{ key, label, tone, kind }`; `label` is localised ("-25%", "Wyprzedane", …) and
`tone` is one of `neutral`, `info`, `new`, `sale`, `warning`.

- `badges` is `undefined` when the product has none, or when the server is older
  than this feature (same as `categories`). It is never an empty array.
- `key`, `tone` and `kind` are typed with the known values, but a newer server
  may send others: they parse and are passed through. Draw an unknown tone with
  neutral styling; do not throw on it.
- `badges` and `compareAtPrice` come from the public product list, so only
  `getProducts` sets them (not with `includeDrafts`, which uses the API v1
  path). `getProduct` does not.

```tsx
import { BitsnapBackend } from "bitsnap-js/backend";
import type { ResolvedBadge } from "bitsnap-js/backend";

const TONES = ["neutral", "info", "new", "sale", "warning"];
const toneOf = (badge: ResolvedBadge) =>
  TONES.includes(badge.tone) ? badge.tone : "neutral";

const { data } = await BitsnapBackend.getProducts(projectID, 20, 0);
const cards = data.result.map((product) => (
  <article key={product.id}>
    <h2>{product.name}</h2>
    <ul>
      {(product.badges ?? []).map((badge) => (
        <li key={badge.key} data-tone={toneOf(badge)}>
          {badge.label}
        </li>
      ))}
    </ul>
  </article>
));
```

#### The `sale` badge and the lowest price (Omnibus)

A `sale` badge shows a percentage (`-25%`, rounded down). That percentage is
measured from the lowest price of the 30 days before the discount, which is
`compareAtPrice` (minor units, like `price`; it pairs with the item's `price`).
The SDK sets `compareAtPrice` and keeps `sale` only when the list card and the
details show the same price; otherwise it leaves both out. A product missing from
the details is built from the card alone: it keeps `compareAtPrice` (the prices pair)
but never gets `sale`. An item with a `sale` badge always carries `compareAtPrice`.
`getProduct` never sets `badges` or `compareAtPrice`.

**Draw the `sale` badge only next to `compareAtPrice`, and show it with the
caption** "Lowest price in the 30 days before the discount" (PL: "Najniższa cena z
30 dni przed obniżką"). A discount percentage without it is misleading under
Omnibus (Directive 2019/2161, art. 6a). The SDK helps: it drops a `sale` badge
that has no `compareAtPrice`, and on an item that could not be matched to its
details (no `pricing`) it drops `sale` always.

```tsx
const price = (minor: number, currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).format(minor / 100);

const saleBadge = product.badges?.find((b) => b.key === "sale");
const priceBlock = (
  <p>
    {saleBadge && product.compareAtPrice != null ? (
      <>
        <span>{saleBadge.label}</span> <strong>{price(product.price, product.currency)}</strong>{" "}
        <s>{price(product.compareAtPrice, product.currency)}</s>
        <small>Lowest price in the 30 days before the discount</small>
      </>
    ) : (
      <strong>{price(product.price, product.currency)}</strong>
    )}
  </p>
);
```

`compareAtPrice` pairs with the item's `price` (the cheapest variant's price on
the card). `pricing.referencePrice` on the item belongs to the variant that
`pricing` describes, which can be a different one. For the card use
`compareAtPrice`.

### Payment links

`bitsnap.paymentLinks` creates a link from a name and a gross price, without a
product: hand `paymentLink.url` to the buyer (or e-mail it) and they pay
through the shop's normal gateways. The sale is an ordinary order. Reads need
the `payment_links:read` scope, writes `payment_links:write` plus the key's
write switch (both scopes are opt-in). A link takes real money, so a test key
fails with reason `live_mode_only`.

```ts
const bitsnap = createBitsnapClient({ apiKey: process.env.BITSNAP_API_KEY! });

// Single-use unless you ask for REUSABLE. Retries with the same key create one link.
const { paymentLink } = await bitsnap.paymentLinks.create(
  {
    name: "Konsultacja 60 min",
    price: { amount: 12300, currency: "PLN" }, // 123.00 zł gross
    // usage: "PAYMENT_LINK_USAGE_REUSABLE",
  },
  { idempotencyKey: `invoice-${invoiceId}` },
);
console.log(paymentLink.url); // https://<your shop>/l/<id>

// Quick mode: you fill in the buyer's data, the buyer only pays. It needs a
// key with the `customers:pii` scope as well, and the link is single-use.
await bitsnap.paymentLinks.create({
  name: "Faktura 2027/01/14",
  price: { amount: 49900, currency: "PLN" },
  usage: "PAYMENT_LINK_USAGE_SINGLE", // the default, and the only one QUICK takes
  checkoutMode: "PAYMENT_LINK_CHECKOUT_MODE_QUICK",
  prefill: { email: "anna@example.com", name: "Anna", lastName: "Nowak", nip: "5260250274" },
});

await bitsnap.paymentLinks.send({ id: paymentLink.id, email: "anna@example.com", note: "Dzięki za rozmowę!" });
const { paymentLinks, nextCursor } = await bitsnap.paymentLinks.list({ limit: 20 });
await bitsnap.paymentLinks.archive(paymentLink.id); // checkout refuses it from now on
```

`list` returns active and paid links; name `PAYMENT_LINK_STATUS_ARCHIVED` in
`statuses` for archived ones. `prefill` of a quick link is personal data: a
quick link or a `prefill` is accepted only from a key that also has
`customers:pii` (`missing_scope` without it), and it is returned only to such a
key (`hasPrefill` is always there). A `prefill` without
`PAYMENT_LINK_CHECKOUT_MODE_QUICK` is `invalid_request` (field `prefill`), and
`PAYMENT_LINK_USAGE_REUSABLE` with QUICK is `invalid_request` (field `usage`). `send` e-mails from the shop, at most 20 times per link per hour
(`rate_limited`, with `e.retryAfter`) and spends the key's daily write budget;
archived and paid links fail with `payment_link_archived` / `payment_link_paid`.
`invalid_request` names the wrong field in `e.metadata.field` (for example
`price.currency` when the shop's gateways do not take that currency).

### Chat

`bitsnap.chat` is the creator side of the paid chat: answer buyers in the inbox,
manage channels of Community products, moderate and let a buyer into an embedded
chat on your own site. Reads need the `chat:read` scope, writes `chat:write`
plus the key's write switch (both scopes are opt-in). The chat is part of the
Klasyczny and Profesjonalny plans; on Podstawowy every call fails with
`chat_plan_required`.

```ts
import { createBitsnapClient } from "bitsnap-js/client";

const bitsnap = createBitsnapClient({ apiKey: process.env.BITSNAP_API_KEY! });

// 1. Mint a buyer token for a signed-in customer (SERVER ONLY, see below).
const { token, expiresAt } = await bitsnap.chat.createBuyerToken({
  email: "anna@example.com",
  ttlSeconds: 900, // 60-3600, default 900
});
// Hand only `token` to the browser widget (`ChatThread` / `Channel` of bitsnap-react).

// 2. Read the inbox and a thread.
const { threads } = await bitsnap.chat.listThreads();
const thread = threads.find((t) => t.kind === "pack" && !t.composerLocked);
const { messages, hasMore } = await bitsnap.chat.listMessages({ threadId: thread.id, limit: 20 });

// 3. Reply (text only). On a pack thread this spends one reply.
const { message, repliesLeft } = await bitsnap.chat.replyToThread({
  threadId: thread.id,
  body: "Thanks! Here is the answer...",
  clientId: crypto.randomUUID(), // reuse it when you retry a failed call
});
```

**`createBuyerToken` is server-only.** It needs your secret API key (a live
key, `bs_live_…`, with `chat:write`), which must never reach the browser; the
API refuses browser origins. Call it from your own backend route for the
customer who is signed in to your site, and return only the token. The customer
must hold a chat pack or a community membership of the project
(`chat_no_entitlement` otherwise). The token is bound to the project and the
e-mail, lives `ttlSeconds` and cannot be revoked before `expiresAt`.

`replyToThread` is queued: the returned message has `status: "pending"`. The
server does not retry it; if the call failed, send it again with the same
`clientId` so the message is queued once.

Channels and moderation:

```ts
const { channel } = await bitsnap.chat.createChannel({
  name: "VIP",
  productId: "prodv2_…", // a Community product; one channel per product
  whoCanPost: "members",
  bannedWords: ["spam"],
  blockLinks: true,
  cooldownSeconds: 30,
});
// Only the fields you send change. { words: [] } clears the banned words.
await bitsnap.chat.updateChannel({ channelId: channel.id, bannedWords: { words: [] } });
await bitsnap.chat.removeFromChannel({ channelId: channel.id, email: "troll@example.com" });

// Who is in the channel (creator only). People who left or were removed are
// listed too, with `revokedAt` set.
const { members } = await bitsnap.chat.listChannelMembers({ channelId: channel.id });
const active = members.filter((m) => !m.revokedAt);

// PERMANENT: deletes the channel with its members, invites and every message.
// The history cannot be restored. A second call fails with `chat_not_found`.
await bitsnap.chat.deleteChannel({ channelId: channel.id });

await bitsnap.chat.putBlock({ email: "troll@example.com" }); // cannot post anywhere in the project
const { reports } = await bitsnap.chat.listReports({ status: "open" });
await bitsnap.chat.updateReport({ reportId: reports[0].id, status: "resolved" });
await bitsnap.chat.updateSettings({ awayEnabled: true, awayNotice: "Back on Monday" });
```

Chat errors are `BitsnapApiError`s with a stable `reason`:

| `reason` | Connect code | Meaning |
| --- | --- | --- |
| `chat_pack_empty` | `failed_precondition` | The pack has no replies left; nothing was sent |
| `chat_blocked` | `permission_denied` | The person is blocked in the chat |
| `chat_denied` | `permission_denied` | Not a member, muted, or not the creator |
| `chat_plan_required` | `permission_denied` | The plan has no chat (Podstawowy) |
| `live_mode_only` | `permission_denied` | `createBuyerToken` needs a live key |
| `chat_not_found` | `not_found` | No such thread, channel, message or report |
| `chat_no_entitlement` | `not_found` | The customer holds no pack or membership |
| `chat_channel_exists` | `already_exists` | The product already has a channel |
| `chat_moderation` | `invalid_argument` | A channel rule refused the post; `e.rule` is `banned_word`, `link` or `media` |
| `chat_cooldown` | `resource_exhausted` | Posted too soon; wait `e.retryAfter` seconds |
| `chat_unavailable` | `unavailable` | The chat service is down; nothing changed, retry shortly |
| `chat_token_not_configured` | `unavailable` | The platform cannot sign buyer tokens yet |
| `method_not_found` | `unimplemented` | The chat is not switched on for the platform |

```ts
try {
  await bitsnap.chat.replyToThread({ threadId, body });
} catch (e) {
  if (e instanceof BitsnapApiError) {
    if (e.reason === "chat_pack_empty") { /* the buyer has to buy another pack */ }
    if (e.reason === "chat_cooldown") await sleep((e.retryAfter ?? 1) * 1000);
  }
}
```

## Shop search in the browser (`bitsnap-js/search`)

`bitsnap-js/search` gives a shop with its own front end a search box: products,
categories, pages and short answers about the shop's rules (returns, delivery,
terms, contact). It needs no API key and is the entry of this package made for
the browser.

- **Call it from the buyer's browser, not from your server.** The limits count per
  IP address, so a server would put all its buyers into the limit of one visitor.
- **Set your shop's domain in Settings → Branding ("Website address").** The browser
  gives the answer only to a page on that domain (CORS). `localhost` works without it.
- **With a Content Security Policy**, add `https://bitsnap.pl` to `connect-src`, or the search fails with
  a `TypeError`. Without `'unsafe-eval'` in `script-src` the browser reports one blocked `eval`: zod checks
  whether it may use it. The search works without it, so do not add it.

```ts
import {
  BitsnapApiError,
  createShopSearchClient,
  type ShopSearchProduct,
} from "bitsnap-js/search";

const shopSearch = createShopSearchClient({ projectId: "YOUR_PROJECT_ID" });
const input = document.querySelector<HTMLInputElement>("#search")!;
const results = document.querySelector<HTMLElement>("#results")!;

let timer: ReturnType<typeof setTimeout> | undefined;
let request: AbortController | undefined;

input.addEventListener("input", () => {
  clearTimeout(timer);
  request?.abort(); // drop the answer to the older text
  const q = input.value.trim();
  if (q === "") results.replaceChildren(); // send nothing for an empty box
  else timer = setTimeout(() => runSearch(q), 200);
});

async function runSearch(q: string) {
  request = new AbortController();
  const { signal } = request;
  try {
    const { products } = await shopSearch.search(
      { q, kinds: "product", answerCards: false, limit: 8 },
      { signal },
    );
    results.replaceChildren(
      ...products.map((product, position) => {
        const link = document.createElement("a");
        link.href = `/sklep/product/${product.slug}`; // your own product page
        link.textContent = `${product.title} ${priceLabel(product)}`;
        link.addEventListener("click", () => {
          void shopSearch.trackClick({ q, position, resultKind: product.kind });
        });
        return link;
      }),
    );
  } catch (error) {
    if (signal.aborted) return; // the buyer typed on
    if (error instanceof BitsnapApiError && error.status === 404) input.hidden = true;
    else results.textContent = "Search does not work right now. Try again in a moment.";
  }
}

function priceLabel({ price, quoteOnly }: ShopSearchProduct): string {
  // No price: priced on request, or it could not be read just now. Never show 0.
  if (!price) return quoteOnly ? "Wyceń" : "";
  const amount = new Intl.NumberFormat("pl-PL", {
    style: "currency",
    currency: price.currency,
  }).format(price.amountMinor / 100);
  return price.from ? `od ${amount}` : amount;
}
```

`searchShop({ projectId, q, … }, options?)` and `trackSearchClick({ projectId, … }, options?)`
do the same without a client.

**Parameters** of a search: `q`, `locale`, `kinds`, `answerCards`, `category`, `sort`
(`relevance`, `bestselling`, `price_asc`, `price_desc`), `inStockOnly`, `limit` (1-48, default 10)
and `offset`. `kinds` and `category` take one value or an array. There is a next page while
`offset + limit < totalCount`.

**Options**: `host`, `fetch`, `timeoutMs` (default 10000), and `signal` per call. A page on a Bitsnap
host (`<name>.bitsnap.site` or a domain connected to Bitsnap) passes `host: ""` to call its own host.
The exception is a website uploaded as a ZIP: it serves no API, so it keeps the default host.

**Answer**: `products`, `categories`, `pages`, `answerCards`, `totalCount`, `relaxedQuery` (not every
word had to match: say "similar results") and `baseUrl`.

- `price: null` means: show no price. With `quoteOnly: true` the product is priced on request; with
  `quoteOnly: false` the price could not be read just now, so let the product page tell it. A product
  can have both `quoteOnly: true` and a `price`.
- `price.compareAtMinor` is the lowest price of the 30 days before the promotion (Omnibus).
- To link to the shop's pages on Bitsnap, use `resolveSearchUrl(item.url, answer.baseUrl)`. It returns
  an absolute `http(s)` address, or `null`: show the result without a link then. It works for the links
  in answer cards too. `imageUrl` is already absolute.
- New page kinds and answer cards may appear. A page of an unknown `kind` is kept: show it as a plain
  page. An answer card this version does not know is left out.

**Clicks**: `trackClick` tells the seller which searches lead somewhere. `position` is the place of the
result in its own list, from 0. The call never throws or rejects, and the request outlives the page, so
do not wait for it. Do not send clicks on answer cards.

**Errors**: a non-2xx answer rejects with `BitsnapApiError`. Decide by `status`:

| `status` | Meaning | What to do |
| --- | --- | --- |
| 400 | A wrong parameter; `reason` names it (`invalid_kinds`, `invalid_sort`, …) | Fix the call |
| 404 | Search is not switched on, or there is no such shop | Hide the search box |
| 429 | Too many requests | Wait a few seconds (`retryAfter` when the browser can read it) |
| 503 | The shop is on hold (`reason: "shop_paused"`) or Bitsnap is under maintenance (`retryAfter`) | Try again later |
| other 5xx | A failure on our side, maybe with no JSON | Try again later |

An aborted search rejects with the reason of your signal (an `AbortError`), a timeout with a
`DOMException` named `TimeoutError`, a network or CORS failure with the `TypeError` of `fetch`.

## Command line (`bitsnap` CLI)

The same API from a terminal, built for AI coding agents (`--json` on every
command, no prompts, exit codes `0` ok / `1` error / `2` auth / `3` network):

```sh
npx bitsnap login --key bs_test_…
npx bitsnap products create --name Ebook --price 4900 --status published
npx bitsnap checkout create --product prodv2_… --success-url http://localhost:3000/thanks
npx bitsnap payments settle <orderId>                      # test keys only
npx bitsnap webhooks listen --forward http://localhost:3000/api/webhooks
```

`webhooks listen` streams test-mode webhook events and `POST`s each one to your
local route with the real signature (`X-Content-Signature` and `?sig=`), so
`handleWebhook` verifies it unchanged; set the printed secret as
`BITSNAP_WEBHOOK_SECRET`. See the CLI's README (`npm view bitsnap readme`) for all
commands.

## Backend Methods

### Configuration

#### `BitsnapBackend.setCustomHost(host: string)`

Sets a custom host URL for API requests.

```typescript
import { BitsnapBackend } from "bitsnap-js/backend";

await BitsnapBackend.setCustomHost("https://your-custom-host.com");
```

#### `BitsnapBackend.getHost()`

Gets the current host URL.

```typescript
import { BitsnapBackend } from "bitsnap-js/backend";

const host = BitsnapBackend.getHost();
console.log(host); // "https://bitsnap.pl" (default)
```

#### `BitsnapBackend.setAuth(auth: BitsnapAuthConfig)`

Configures authentication for backend API requests (managed products, `getProducts(..., { includeDrafts: true })`, and `sendNotification`). Accepts `{ oauth }`, `{ getAccessToken }`, `{ accessToken }`, or `{ apiKey }`. The internal API client and OAuth token cache are reused across calls and automatically invalidated on `setAuth`, `setApiKey`, or `setCustomHost`.

```typescript
import { BitsnapBackend } from "bitsnap-js/backend";

await BitsnapBackend.setAuth({
  oauth: {
    clientId: process.env.BITSNAP_CLIENT_ID!,
    clientSecret: process.env.BITSNAP_CLIENT_SECRET!,
  },
});
```

#### `BitsnapBackend.setApiKey(apiKey: string)`

Convenience wrapper delegating to `BitsnapBackend.setAuth({ apiKey })`.

```typescript
import { BitsnapBackend } from "bitsnap-js/backend";

await BitsnapBackend.setApiKey("your-api-key");
```

### Product Methods

Product and variant responses can include `pricing`. Prices are integer minor
units (for example, `1234` means PLN 12.34). `regularPrice` is the undiscounted
amount, `effectivePrice` is the amount currently charged, and
`referencePrice.amount` is the observed 30-day reference amount when history is
available. Percentage discounts use basis points: `1000` means 10%. The
`priceVersion` is an opaque string for identifying the resolved quote; clients
should send it back during checkout when supported, while the server remains
authoritative.

```ts
import { BitsnapModels } from "bitsnap-js/models";

const pricing: BitsnapModels.ProductPricing | undefined = product.pricing;
```

#### `BitsnapBackend.getProduct(projectID: string, id: string, requestInit?: RequestInit)`

Fetches a single product by ID.

```typescript
import { BitsnapBackend } from "bitsnap-js/backend";

const product = await BitsnapBackend.getProduct(
  "your-project-id",
  "product-id"
);

if (product) {
  console.log("Product:", product);
}
```

#### `BitsnapBackend.getProducts(projectID: string, limit: number, offset: number, requestInit?: RequestInit, opts?: GetProductsOptions)`

Fetches a list of products with pagination. By default only **published**
products come back, read from the public storefront endpoints (no API key).
To receive the project's drafts as well, pass `includeDrafts: true` **and**
configure the project API key with `BitsnapBackend.setApiKey(...)` first: that
path uses the public API (`/api/v1`, `products.list`) and the call throws before
fetching when the key is missing. Each item exposes `isPublished` so drafts can
be told apart from published products, and optional `categories` (`{ id, slug, name }[]`)
when the product belongs to categories, and optional `badges` and `compareAtPrice`
(see [Product badges](#product-badges-1120)).

Optional `opts` fields:
- `category?: string | readonly string[]` — filter by a category slug (or `cat_…` id
  when `includeDrafts: true`), or up to 10 categories (OR semantics).
- `sort?: ProductSortKey` — one of `"manual"`, `"newest"`, `"updated"`,
  `"name_asc"`, `"name_desc"`, `"price_asc"`, `"price_desc"`, `"bestselling"`.
  When omitted, uses the category or shop default (or `id DESC` with `includeDrafts`).
- `search?: string` — case-insensitive product name search.
- `includeDrafts?: boolean` — include draft and unpublished products via `/api/v1` (requires API key).
- `groupVariants?: boolean` — no effect (the public list has one row per product); kept for compatibility.

Notes: with `includeDrafts` the API pages by cursor, so `offset` is served by reading
pages from the start, items carry the fields the API returns (no `description`,
`pricing` or `metadata`), and `data.totalCount` is exact only on the last page;
while more pages exist it is `offset + limit + 1`, i.e. a lower bound.

```typescript
import { BitsnapBackend } from "bitsnap-js/backend";

const result = await BitsnapBackend.getProducts(
  "your-project-id",
  10, // limit
  0, // offset
  undefined, // requestInit (optional)
  { category: ["ebooks", "courses"], sort: "bestselling" } // options (optional)
);

console.log("Products:", result.data.result);
console.log("Total count:", result.data.totalCount);
```

```typescript
// Drafts need the project API key as well as the option.
await BitsnapBackend.setApiKey(process.env.BITSNAP_API_KEY!);

const withDrafts = await BitsnapBackend.getProducts(
  "your-project-id",
  10,
  0,
  undefined,
  { includeDrafts: true, category: "ebooks", sort: "price_asc" }
);

for (const product of withDrafts.data.result) {
  console.log(product.name, product.isPublished, product.categories);
}
```

#### `BitsnapBackend.getCategories(projectID: string, requestInit?: RequestInit)`

Fetches the storefront-visible categories of a project ordered by position (no API key).
Returns `{ items: PublicCategory[] }` where each category has
`{ id, slug, name, description, imageUrl, descriptionHtml, defaultSort, productCount }`
(`imageUrl` and `descriptionHtml` are `string | null`; `descriptionHtml` is
sanitised on the server, see "Category images and rich-text descriptions").

```typescript
import { BitsnapBackend } from "bitsnap-js/backend";

const { items: categories } = await BitsnapBackend.getCategories("your-project-id");
for (const category of categories) {
  console.log(category.slug, category.name, category.productCount, category.defaultSort);
}
```

#### `BitsnapBackend.getShopTestimonials(projectID, options?, requestInit?)` (1.15.0)

```ts
getShopTestimonials(
  projectID: string,
  options?: { rating?: number; limit?: number; offset?: number },
  requestInit?: RequestInit,
): Promise<BitsnapBackend.TestimonialsPage>

getProductTestimonials(
  projectID: string,
  productID: string,
  options?: { rating?: number; limit?: number; offset?: number },
  requestInit?: RequestInit,
): Promise<BitsnapBackend.TestimonialsPage>
```

Published reviews, newest first, from the public storefront endpoint (no API key).
`getShopTestimonials` returns the reviews of the whole shop (useful when every item is
one of a kind); `getProductTestimonials` only one product's (parent, variant, bare or
`prodv2_` IDs all match). `limit` is 1-100 (default 20); `rating` keeps only reviews
with that star rating, while `summary` always covers every rating.

```ts
type TestimonialsPage = {
  testimonials: {
    id: string;
    customerName: string;      // "Anonim" when isAnonymous: never the real name
    isAnonymous: boolean;
    photoUrl?: string;         // legacy author photo (never for anonymous reviews)
    images: string[];          // the buyer's photos
    rating: number;            // 1-5 (0 on legacy unrated reviews)
    message: string;
    createdAt: string;         // ISO 8601
    verifiedPurchase: boolean;
    reviewedProducts: { productId: string; productName: string; productImageUrl?: string }[];
    reply?: { message: string; authorName: string; createdAt: string; updatedAt?: string };
  }[];
  totalCount: number;          // reviews matching the filter, for pagination
  summary: { count: number; averageRating?: number; countsByRating: { rating: number; count: number }[] };
};
```

```ts
import { BitsnapBackend } from "bitsnap-js/backend";

// Next.js server component: cache for 5 minutes.
const page = await BitsnapBackend.getShopTestimonials(
  process.env.BITSNAP_PROJECT_ID!,
  { limit: 6 },
  { next: { revalidate: 300 } } as RequestInit,
);
// Pass `page` to bitsnap-react's <ShopTestimonials initialData={page} /> for SSR without a flash.
```

A non-2xx answer throws `BitsnapApiError` (400 bad input, 429 rate limited).

#### `BitsnapBackend.getGoogleReviews(projectID, options?, requestInit?)` (1.17.0)

```ts
getGoogleReviews(
  projectID: string,
  options?: { limit?: number },
  requestInit?: RequestInit,
): Promise<BitsnapBackend.GoogleReviews | null>
```

The shop's Google Business Profile reviews, newest first, from the public endpoint
(no API key). `limit` is an integer 1-50 (server default 10); anything else throws a
`RangeError` before a request is made. There is no rating filter and no sorting: Google
policy forbids manipulating reviews. Resolves to `null` when there is nothing to show
(feature off, shop not connected, display switched off, no sync yet, copy older than
30 days). A non-2xx answer throws `BitsnapApiError` (400 bad input, 429 rate limited,
500 server error); a body that does not match the expected shape throws a `ZodError`.
`mapsUri` and `authorPhotoUrl` that are not `https:` URLs become `null`. Dates are ISO
8601 strings, as for testimonials.

Caching: data kept on a server-rendered or static page must be revalidated (for example
every 300 s, at most daily). Otherwise reviews stay visible after the seller switches the
display off or disconnects Google, and a copy must never outlive the 30-day limit. The
heading or attribution you render must keep the word "Google".

Browser use: a browser call needs the site's origin to be one of the project's CORS hosts,
see "Embedding on your own site (CORS)" in the bitsnap-react README. Server-side calls
(`getGoogleReviews`) are not affected.

```ts
type GoogleReviews = {
  locationTitle: string;
  mapsUri: string | null;          // https only
  averageRating: number | null;
  totalReviewCount: number | null;
  fetchedAt: string;               // ISO 8601
  reviews: {
    reviewID: string;
    authorName: string;            // "" when anonymous
    authorPhotoUrl: string | null; // https only
    isAnonymous: boolean;
    starRating: number;            // 1-5
    comment: string;               // may be "" (rating only)
    createTime: string;            // ISO 8601
    updateTime: string;            // ISO 8601
    reply: { comment: string; updateTime: string } | null;
  }[];
};
```

```ts
import { BitsnapBackend } from "bitsnap-js/backend";

const google = await BitsnapBackend.getGoogleReviews(
  process.env.BITSNAP_PROJECT_ID!,
  { limit: 6 },
  { next: { revalidate: 300 } } as RequestInit,
);
if (google) {
  // render the block described below
}
```

Display rules (Google Business Profile policy):

- Show them in a separate block, never mixed with Bitsnap's own reviews and never merged
  into one average.
- Show visible Google attribution ("Opinie z Google" / "Google reviews") and, when
  `mapsUri` is present, a link ("Zobacz w Google" / "View on Google") that opens in a new
  tab with `rel="noopener noreferrer"`.
- Do not imitate Google's UI; text attribution is enough (do not use Google's logo unless
  you follow Google's brand rules).
- Add no schema.org / JSON-LD / `AggregateRating` markup for these reviews.
- Show every review you receive: no filtering by rating, no reordering.
- Author photos: `referrerPolicy="no-referrer"` and `loading="lazy"`. For an anonymous
  review show no name and no photo, only a localized "Anonim" / "Anonymous".
- Give the root element the class `ph-no-capture` so review text and names stay out of
  PostHog autocapture.
- Render nothing when the result is `null` or the fetch fails.

### Notification Methods

#### Managing products (server-side)

Create, update and read products, variants and stock with an API key. The key
needs the **write** switch enabled in the dashboard (grants `products:write`;
`getManagedProduct` also works with `products:read`). Never use it in the browser.

```typescript
import { BitsnapBackend } from "bitsnap-js/backend";
import { BitsnapApiError } from "bitsnap-js/errors";

await BitsnapBackend.setApiKey(process.env.BITSNAP_API_KEY!);

const { id } = await BitsnapBackend.createProduct("project-id", {
  name: "T-shirt",
  priceAmount: 4900, // integer minor units (49.00)
  priceCurrency: "PLN",
  availableQuantity: 100,
});

await BitsnapBackend.setStock("project-id", id, 80);
await BitsnapBackend.setStock("project-id", id, 10, { variantID: "variant-id" });
await BitsnapBackend.upsertVariant("project-id", id, { name: "L", priceAmount: 4900 });
await BitsnapBackend.deleteVariant("project-id", id, "variant-id");

try {
  await BitsnapBackend.updateProduct("project-id", id, { revision: 3, name: "New" });
} catch (e) {
  if (e instanceof BitsnapApiError && e.reason === "revision_conflict") {
    // getManagedProduct again and retry
  }
}
```

- `availableQuantity` is the total stock cap (sold and reserved units count against it), not a delta.
- `variants` in `updateProduct` replaces the whole list; omitted variants are deleted.
- These functions call the public API (see `createBitsnapClient`), which needs a
  `bs_test_…` / `bs_live_…` key; the key identifies the project, so the `projectID`
  argument is not sent. Writes carry an `Idempotency-Key`.
- Errors throw `BitsnapApiError` with `status`, `reason` (`missing_scope`, `product_not_found`,
  `revision_conflict`, …), `code` (the reason in upper case, as in 1.x), `connectCode`
  (`permission_denied`, …), `requestId` and `body`. Prefer `reason` in new code.

#### `BitsnapBackend.sendNotification(request: NotificationRequest, requestInit?: RequestInit)`

Sends a notification (push, email, or SMS). Requires API key to be set.

```typescript
import { BitsnapBackend, type NotificationRequest } from "bitsnap-js/backend";

// Set API key first
await BitsnapBackend.setApiKey("your-api-key");

const notification: NotificationRequest = {
  to: ["user@example.com"],
  title: "Order Confirmed",
  body: "Your order has been confirmed",
  type: "email", // or "push", "sms", or ["email", "push"]
  emailOptions: {
    subject: "Order Confirmation",
    htmlText: "<h1>Your order is confirmed!</h1>",
  },
  advanced: {
    showInDashboard: true,
  },
};

const result = await BitsnapBackend.sendNotification(notification);
console.log(result); // "success" or "failure"
```

#### `BitsnapBackend.notifyProductAvailability(request, opts?)`

Notifies a user when a product becomes available.

```typescript
import { BitsnapBackend } from "bitsnap-js/backend";

const result = await BitsnapBackend.notifyProductAvailability({
  projectId: "your-project-id",
  productId: "product-id",
  email: "user@example.com",
});

if (result.status === "success") {
  console.log("Notification sent successfully");
} else {
  console.error("Failed to notify:", result.message);
}
```

### Checkout Methods

#### `Bitsnap.createCheckout(projectID: string, request: CreateCheckoutRequest)`

Creates a checkout/payment link. Accepts `accessToken` or `getAccessToken` alongside `apiKey` (without mutating the input object). Non-2xx responses throw `BitsnapApiError`; when `getAccessToken` is provided, HTTP `401` is retried once with `{ forceRefresh: true }`.

```typescript
import { Bitsnap, type LinkRequest } from "bitsnap-js";

const request: LinkRequest = {
  items: [
    {
      id: "product-id",
      quantity: 1,
    },
  ],
  details: {
    email: "customer@example.com",
    name: "John Doe",
    address: {
      name: "John Doe",
      line1: "123 Street",
      city: "City",
      country: "US",
    },
  },
  askForAddress: true,
  askForPhone: true,
  redirect: {
    successURL: "/success",
    cancelURL: "/cancel",
  },
};

const result = await Bitsnap.createCheckout("your-project-id", {
  ...request,
  getAccessToken: provider.getAccessToken, // or accessToken / apiKey
  testMode: true, // optional, defaults to false
});

if (result.status === "ok") {
  // Redirect user to payment page
  return { redirectURL: result.redirectURL };
}
```

### Webhook Handling

#### `handleWebhook(payload: string, url: string, headers: Record<string, string | undefined>, secret: string)`

Handles a webhook request by validating the signature and parsing the payload.

```typescript
import { handleWebhook } from "bitsnap-js";

async function processWebhook(req: Request) {
  const payload = await req.text();
  const url = req.url;
  const headers = Object.fromEntries(req.headers);
  const webhookSecret = "your-webhook-secret";

  const result = await handleWebhook(payload, url, headers, webhookSecret);

  if (result.isErr) {
    console.error("Webhook error:", result.error);
    return new Response("Invalid signature", { status: 401 });
  }

  // Process the webhook event
  const { projectId, environment, eventData } = result;

  switch (eventData?.event) {
    case "TRANSACTION_SUCCESS":
      // Handle successful transaction
      break;
    case "TRANSACTION_FAILURE":
      // Handle failed transaction
      break;
    // Handle other events...
  }

  return new Response("OK", { status: 200 });
}
```

#### `handleWebhookSignature(payload: string, signature: string, secret: string)`

Validates a webhook signature directly (useful when you already have the signature extracted).

```typescript
import { handleWebhookSignature } from "bitsnap-js";

const result = await handleWebhookSignature(
  payload,
  signature,
  "your-webhook-secret"
);

if (result.isErr) {
  console.error("Invalid signature");
} else {
  // Process webhook data
  console.log("Webhook data:", result);
}
```

## Types

### `LinkRequest`

The request type for creating checkout links.

```typescript
import type { LinkRequest } from "bitsnap-js";

const request: LinkRequest = {
  items: [{ id: "product-id", quantity: 1 }],
  askForAddress: true,
  askForPhone: true,
  details: {
    email: "customer@example.com",
  },
};
```

### `NotificationRequest`

The request type for sending notifications.

```typescript
import type { NotificationRequest } from "bitsnap-js/backend";

const notification: NotificationRequest = {
  to: ["user@example.com"],
  title: "Notification Title",
  body: "Notification body",
  type: "email",
};
```

## Complete Example

```typescript
import {
  BitsnapBackend,
  createCheckout,
  handleWebhook,
  type LinkRequest,
  type NotificationRequest,
} from "bitsnap-js";
import type { NotificationRequest as BackendNotificationRequest } from "bitsnap-js/backend";

// Configure backend
await BitsnapBackend.setCustomHost("https://bitsnap.pl");
await BitsnapBackend.setApiKey("your-api-key");

// Get products
const products = await BitsnapBackend.getProducts("project-id", 10, 0);
console.log("Products:", products.products);

// Get single product
const product = await BitsnapBackend.getProduct("project-id", "product-id");
console.log("Product:", product);

// Create checkout link
const checkoutRequest: LinkRequest = {
  items: [{ id: "product-id", quantity: 1 }],
  askForAddress: true,
  details: {
    email: "customer@example.com",
  },
};

const checkoutResult = await createCheckout({
  ...checkoutRequest,
  apiKey: "your-api-key",
  testMode: true,
});

if (checkoutResult.status === "ok") {
  console.log("Checkout URL:", checkoutResult.redirectURL);
}

// Send notification
const notification: BackendNotificationRequest = {
  to: ["user@example.com"],
  title: "Order Confirmed",
  type: "email",
  emailOptions: {
    subject: "Order Confirmation",
  },
};

await BitsnapBackend.sendNotification(notification);

// Handle webhook
async function webhookHandler(req: Request) {
  const payload = await req.text();
  const result = await handleWebhook(
    payload,
    req.url,
    Object.fromEntries(req.headers),
    "webhook-secret"
  );

  if (!result.isErr) {
    // Process webhook event
    console.log("Event:", result.eventData?.event);
  }
}
```
