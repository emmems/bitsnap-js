// Types of the Bitsnap public merchant API (`/api/v1`, proto package bitsnap.v1).
//
// Wire format is Connect JSON: lowerCamelCase field names, enums as their
// names, timestamps as RFC 3339 strings. Money is an integer in the minor unit
// of its currency (4900 PLN = 49.00 zł). Responses always spell out empty
// lists and zero values; `optional` proto fields are absent when unset.
//
// These types are written by hand so request fields can be optional where the
// API has a default and response fields are required where the API always
// sends them. `types.check.ts` compiles them against the types generated from
// the protos (src/gen/proto/bitsnap/v1), so a proto change that these types
// miss fails the build.

export type Environment =
  | "ENVIRONMENT_UNSPECIFIED"
  | "ENVIRONMENT_TEST"
  | "ENVIRONMENT_LIVE";

export type Money = { amount: number; currency: string };

// ---- account ---------------------------------------------------------------

export type CredentialType =
  | "CREDENTIAL_TYPE_UNSPECIFIED"
  | "CREDENTIAL_TYPE_API_KEY"
  | "CREDENTIAL_TYPE_OAUTH";

export type GetAccountResponse = {
  projectId: string;
  projectName: string;
  environment: Environment;
  credentialType: CredentialType;
  scopes: string[];
  canWrite: boolean;
};

// ---- products --------------------------------------------------------------

export type ProductStatus =
  | "PRODUCT_STATUS_UNSPECIFIED"
  | "PRODUCT_STATUS_DRAFT"
  | "PRODUCT_STATUS_UNPUBLISHED"
  | "PRODUCT_STATUS_PUBLISHED";

export type Variant = {
  id: string;
  name: string;
  price?: Money;
  availableQuantity?: number;
};

export type Product = {
  id: string;
  name: string;
  /** Optional plain-text description of the product shown to buyers. Absent when unset. */
  description?: string;
  status: ProductStatus;
  price?: Money;
  availableQuantity?: number;
  images: string[];
  variants: Variant[];
  /** Version of the product; send it back in `updateProduct` to detect concurrent edits. */
  revision: number;
  createdAt?: string;
  updatedAt?: string;
  /** Categories the product belongs to, ordered by category position. Absent on older servers. */
  categories?: CategoryRef[];
  /** Whether this is a physical product that requires shipping. Absent on older servers. */
  isDeliverable?: boolean;
};

export type ListProductsRequest = {
  search?: string;
  /** 1 to 100; default 50. */
  limit?: number;
  cursor?: string;
  /** False (default): only PUBLISHED products. */
  includeDrafts?: boolean;
  /**
   * Filter by category slug or id (`cat_…`), or a comma-separated list of up to
   * 10 slugs/ids (OR semantics). Empty returns all products.
   */
  category?: string;
  /**
   * Sort order. When omitted, keeps the legacy `id DESC` order and `p:<id>`
   * cursors.
   */
  sort?: ProductSortKey;
};
export type ListProductsResponse = { products: Product[]; nextCursor: string };

export type GetProductResponse = { product: Product };

export type VariantInput = {
  /** Id of an existing variant to change; omit to create a new one. */
  id?: string;
  name: string;
  /** `currency` may be empty: the product's currency is used. */
  price: { amount: number; currency?: string };
  availableQuantity?: number;
};

export type CreateProductRequest = {
  name: string;
  /** Optional plain-text description of the product shown to buyers. */
  description?: string;
  price: Money;
  /** Default: draft. */
  status?: ProductStatus;
  availableQuantity?: number;
  images?: string[];
  variants?: VariantInput[];
  /** Whether this is a physical product that requires shipping. Defaults to false. */
  isDeliverable?: boolean;
};
export type CreateProductResponse = { product: Product };

export type UpdateProductRequest = {
  id: string;
  /** The revision you last read; a mismatch fails with reason `revision_conflict`. */
  revision?: number;
  name?: string;
  /** New description. Leave unset to keep; pass an empty string to clear. */
  description?: string;
  price?: Money;
  status?: ProductStatus;
  availableQuantity?: number;
  /** Replaces all images when not empty. */
  images?: string[];
  /** Replaces all variants when not empty; unlisted variants are removed. */
  variants?: VariantInput[];
  /** Whether this is a physical product that requires shipping. Omit to keep. */
  isDeliverable?: boolean;
};
export type UpdateProductResponse = { product: Product };

// ---- categories ------------------------------------------------------------

/** Allowlisted product sort keys shared across storefront, public REST and API v1. */
export type ProductSortKey =
  | "manual"
  | "newest"
  | "updated"
  | "name_asc"
  | "name_desc"
  | "price_asc"
  | "price_desc"
  | "bestselling";

/** A lightweight reference to a category group. */
export type CategoryGroupRef = {
  /** Opaque group id (`catgrp_…`). */
  id: string;
  /** URL slug of the group. */
  slug: string;
  /** Display name of the group. */
  name: string;
};

export type CategoryMetadataLink = {
  platform: string;
  url: string;
};

export type CategoryMetadataField = {
  key: string;
  label?: string;
  /** One of `"text"`, `"textarea"`, `"url"`, `"email"`, `"image"`, `"links"`. */
  type: "text" | "textarea" | "url" | "email" | "image" | "links" | (string & {});
  value?: string;
  links?: CategoryMetadataLink[];
};

export type CategoryGroupFieldTemplate = {
  key: string;
  label?: string;
  type: "text" | "textarea" | "url" | "email" | "image" | "links" | (string & {});
};

export type CategoryGroup = {
  id: string;
  name: string;
  slug: string;
  position: number;
  visibleOnStorefront: boolean;
  metadataSchema?: CategoryGroupFieldTemplate[];
  localizedNames?: Record<string, string>;
  categoryCount: number;
  createdAt?: string;
  updatedAt?: string;
};

export type CategoryTranslation = {
  categoryId: string;
  locale: string;
  name: string;
  description: string;
  descriptionHtml: string;
  metadataOverrides?: Record<string, string>;
  createdAt?: string;
  updatedAt?: string;
};

/** A lightweight reference to a category attached to a product. */
export type CategoryRef = {
  /** Opaque category id (`cat_…`). */
  id: string;
  /** URL slug of the category, unique among active categories of the project. */
  slug: string;
  /** Display name of the category. */
  name: string;
  /** Optional group this category belongs to. */
  group?: CategoryGroupRef;
};

/** A product category of the project. */
export type Category = {
  /** Opaque category id (`cat_…`). */
  id: string;
  /** Display name (1 to 100 characters). */
  name: string;
  /** URL slug, generated from the name and stable across renames. */
  slug: string;
  /** Optional description (up to 1000 characters). Empty string when unset. */
  description: string;
  /** Picture of the category: an absolute `https:` URL. Empty string (or absent on older servers) when unset. */
  imageUrl?: string;
  /**
   * Rich-text description as HTML, sanitised on the server. Empty string (or
   * absent on older servers) when unset. `description` stays the plain-text summary.
   */
  descriptionHtml?: string;
  /** Optional group id (`catgrp_…`). Empty string when ungrouped. */
  groupId?: string;
  /** Optional typed custom metadata fields. */
  metadata?: CategoryMetadataField[];
  /** Zero-based display order of the category in the storefront and dashboard. */
  position: number;
  /** Whether the category is shown on the public storefront. */
  visibleOnStorefront: boolean;
  /** Default product sort key for this category. */
  defaultSort: ProductSortKey | (string & {});
  /** Number of active (non-deleted, non-archived) products currently in this category. */
  productCount: number;
  /** RFC 3339. */
  createdAt?: string;
  /** RFC 3339. */
  updatedAt?: string;
};

export type ListCategoriesRequest = {
  /** When true, return only categories visible on the storefront. */
  visibleOnly?: boolean;
  /** Optional filter by group id (`catgrp_…`). Empty string returns ungrouped only. */
  groupId?: string;
};
export type ListCategoriesResponse = { categories: Category[] };

export type CreateCategoryRequest = {
  /** Display name (1 to 100 characters). */
  name: string;
  /** Optional description (up to 1000 characters). */
  description?: string;
  /** Whether the category is shown on the storefront. Defaults to true. */
  visibleOnStorefront?: boolean;
  /** Default storefront sort key. Defaults to `"newest"`. */
  defaultSort?: ProductSortKey;
  /**
   * Picture of the category: an absolute `https:` URL (up to 2048 characters, no
   * credentials or spaces). Undefined or `""` means no image. An invalid URL fails
   * with `BitsnapApiError` (`reason: "invalid_request"`, `metadata.field: "image_url"`).
   */
  imageUrl?: string;
  /**
   * Rich-text description as HTML; the server sanitises it (up to 20000
   * characters afterwards). Undefined or `""` means none. When sent without
   * `description`, the server derives the plain description from it. Invalid input
   * fails with `reason: "invalid_request"`, `metadata.field: "description_html"`.
   */
  descriptionHtml?: string;
  /** Optional group id (`catgrp_…`). */
  groupId?: string;
  /** Optional typed custom metadata fields. */
  metadata?: CategoryMetadataField[];
};
export type CreateCategoryResponse = { category: Category };

export type UpdateCategoryRequest = {
  /** Id of the category (`cat_…`). */
  id: string;
  /** New display name (1 to 100 characters). Omit to keep. */
  name?: string;
  /** New description (up to 1000 characters; empty string clears it). Omit to keep. */
  description?: string;
  /** Whether the category is shown on the storefront. Omit to keep. */
  visibleOnStorefront?: boolean;
  /** New default storefront sort key. Omit to keep. */
  defaultSort?: ProductSortKey;
  /**
   * New picture URL (absolute `https:`). Undefined keeps the current image, `""`
   * clears it. An invalid URL fails with `reason: "invalid_request"`, `metadata.field: "image_url"`.
   */
  imageUrl?: string;
  /**
   * New rich-text description as HTML (sanitised by the server). Undefined keeps
   * the current one, `""` clears it. When sent without `description`, the server
   * derives the plain description from it, unless the current description was
   * written by hand (then it is kept). Invalid input fails with
   * `reason: "invalid_request"`, `metadata.field: "description_html"`.
   */
  descriptionHtml?: string;
  /** Optional group id (`catgrp_…`); empty string ungroups. Omit to keep. */
  groupId?: string;
  /** When true, replaces `metadata` with the provided `metadata` list. */
  updateMetadata?: boolean;
  metadata?: CategoryMetadataField[];
};
export type UpdateCategoryResponse = { category: Category };

export type DeleteCategoryRequest = { id: string };
export type DeleteCategoryResponse = Record<string, never>;

export type SetProductCategoriesRequest = {
  /** Id of the product (`prodv2_…`). Payment link products are refused. */
  productId: string;
  /** Complete list of category ids (`cat_…`) the product should belong to (at most 20). */
  categoryIds: string[];
};
export type SetProductCategoriesResponse = { categories: CategoryRef[] };

export type ListCategoryGroupsRequest = { visibleOnly?: boolean };
export type ListCategoryGroupsResponse = { groups: CategoryGroup[] };

export type CreateCategoryGroupRequest = {
  name: string;
  visibleOnStorefront?: boolean;
  metadataSchema?: CategoryGroupFieldTemplate[];
  localizedNames?: Record<string, string>;
};
export type CreateCategoryGroupResponse = { group: CategoryGroup };

export type UpdateCategoryGroupRequest = {
  id: string;
  name?: string;
  visibleOnStorefront?: boolean;
  updateMetadataSchema?: boolean;
  metadataSchema?: CategoryGroupFieldTemplate[];
  updateLocalizedNames?: boolean;
  localizedNames?: Record<string, string>;
};
export type UpdateCategoryGroupResponse = { group: CategoryGroup };

export type DeleteCategoryGroupRequest = { id: string };
export type DeleteCategoryGroupResponse = Record<string, never>;

export type ListCategoryTranslationsRequest = { categoryId: string };
export type ListCategoryTranslationsResponse = { translations: CategoryTranslation[] };

export type UpsertCategoryTranslationRequest = {
  categoryId: string;
  locale: string;
  name?: string;
  description?: string;
  descriptionHtml?: string;
  metadataOverrides?: Record<string, string>;
};
export type UpsertCategoryTranslationResponse = { translation: CategoryTranslation };

export type DeleteCategoryTranslationRequest = {
  categoryId: string;
  locale: string;
};
export type DeleteCategoryTranslationResponse = Record<string, never>;

// ---- orders ----------------------------------------------------------------

export type OrderStatus =
  | "ORDER_STATUS_UNSPECIFIED"
  | "ORDER_STATUS_CREATED"
  | "ORDER_STATUS_PAID"
  | "ORDER_STATUS_UNPAID"
  | "ORDER_STATUS_CANCELED"
  | "ORDER_STATUS_SENT"
  | "ORDER_STATUS_COMPLETED"
  | "ORDER_STATUS_ISSUE"
  | "ORDER_STATUS_RETURNED"
  | "ORDER_STATUS_IN_PROGRESS";

export type Customer = { email: string; name: string; phone: string };

export type OrderItem = {
  productId: string;
  name: string;
  quantity: number;
  unitPrice?: Money;
};

export type Order = {
  id: string;
  status: OrderStatus;
  environment: Environment;
  createdAt?: string;
  customer?: Customer;
  items: OrderItem[];
  total?: Money;
  paymentGateway: string;
  couponCode: string;
  deliveryPrice?: Money;
};

export type ListOrdersRequest = {
  limit?: number;
  cursor?: string;
  /** RFC 3339. */
  createdFrom?: string;
  createdTo?: string;
  statuses?: OrderStatus[];
  productIds?: string[];
  /** Searching customer data needs the `customers:pii` scope. */
  search?: string;
};
export type ListOrdersResponse = {
  orders: Order[];
  nextCursor: string;
  totalCount: number;
};

export type GetOrderResponse = { order: Order };

// ---- coupons ---------------------------------------------------------------

export type Discount = { percentOff: number } | { amountOff: Money };

export type CouponCode = {
  id: string;
  code: string;
  maxRedemptions?: number;
  minimumOrderAmount?: number;
  expiresAt?: string;
  createdAt?: string;
};

export type Coupon = {
  id: string;
  name: string;
  discount?: { percentOff?: number; amountOff?: Money };
  includesDelivery: boolean;
  productIds: string[];
  expiresAt?: string;
  createdAt?: string;
  codes: CouponCode[];
};

export type ListCouponsResponse = { coupons: Coupon[] };

export type CreateCouponRequest = {
  name: string;
  discount: Discount;
  includesDelivery?: boolean;
  productIds?: string[];
  expiresAt?: string;
};
export type CreateCouponResponse = { id: string };

export type UpdateCouponRequest = CreateCouponRequest & { id: string };
export type UpdateCouponResponse = { id: string };

export type DeleteCouponRequest = { id: string };
export type DeleteCouponResponse = Record<string, never>;

export type CreateCouponCodeRequest = {
  couponId: string;
  code: string;
  maxRedemptions?: number;
  minimumOrderAmount?: number;
  expiresAt?: string;
};
export type CreateCouponCodeResponse = { id: string };

export type UpdateCouponCodeRequest = {
  id: string;
  code: string;
  maxRedemptions?: number;
  minimumOrderAmount?: number;
  expiresAt?: string;
};
export type UpdateCouponCodeResponse = { id: string };

export type DeleteCouponCodeRequest = { id: string };
export type DeleteCouponCodeResponse = Record<string, never>;

// ---- webhooks --------------------------------------------------------------

export type Webhook = {
  id: string;
  name: string;
  url: string;
  /** Event types, e.g. `TRANSACTION_SUCCESS`; `ALL` means every event. */
  events: string[];
  environment: Environment;
};

export type ListWebhooksResponse = { webhooks: Webhook[] };

export type CreateWebhookRequest = {
  name?: string;
  /** A public https URL. */
  url: string;
  /** Empty or `["ALL"]`: every event. */
  events?: string[];
};
export type CreateWebhookResponse = { webhook: Webhook; signingSecret: string };

export type DeleteWebhookRequest = { id: string };
export type DeleteWebhookResponse = Record<string, never>;

// ---- checkout --------------------------------------------------------------

export type CheckoutItem = {
  /** Id of a product, or of one of its variants. */
  productId: string;
  /** Default 1. */
  quantity?: number;
};

export type CreateCheckoutLinkRequest = {
  items: CheckoutItem[];
  customerEmail?: string;
  /** Absolute https URL (a test key may use http://localhost). */
  successUrl?: string;
  cancelUrl?: string;
  /** Your own reference, stored with the order (max 200 characters). */
  clientReferenceId?: string;
};
export type CreateCheckoutLinkResponse = {
  url: string;
  /** Empty when the gateway creates the order only after payment. */
  orderId: string;
  environment: Environment;
};

export type TestPaymentOutcome =
  | "TEST_PAYMENT_OUTCOME_UNSPECIFIED"
  | "TEST_PAYMENT_OUTCOME_PAID"
  | "TEST_PAYMENT_OUTCOME_FAILED";

export type SettleTestPaymentRequest = {
  orderId: string;
  outcome: Exclude<TestPaymentOutcome, "TEST_PAYMENT_OUTCOME_UNSPECIFIED">;
};
export type SettleTestPaymentResponse = {
  orderId: string;
  outcome: TestPaymentOutcome;
};

// ---- stats -----------------------------------------------------------------

export type GetSalesSummaryRequest = {
  /** RFC 3339. Default: 30 days before `to`. */
  from?: string;
  /** RFC 3339. Default: now. */
  to?: string;
  productIds?: string[];
};

export type DailySales = { date: string; units: number; revenue: Money[] };

export type GetSalesSummaryResponse = {
  from?: string;
  to?: string;
  orders: number;
  unitsSold: number;
  revenue: Money[];
  daily: DailySales[];
};

// ---- chat ------------------------------------------------------------------
//
// The creator side of the paid chat (`bitsnap.v1.ChatService`). Reads need the
// `chat:read` scope, writes `chat:write` plus the key's write switch.
// Timestamps are RFC 3339 strings; fields that are unset are empty strings or
// absent (`lastMessage`, `expiresAt`, `resolvedAt`).

export type ChatWhoCanPost = "creator" | "members";
export type ChatNotifyDefault = "off" | "email" | "push";
export type ChatReportStatus = "open" | "resolved";
export type ChatReportReason = "spam" | "abuse" | "illegal" | "other";

export type CreateBuyerTokenRequest = {
  /** The customer's e-mail address (matched case-insensitively). */
  email: string;
  /** Lifetime of the token, 60 to 3600 seconds. Default 900. */
  ttlSeconds?: number;
};
export type CreateBuyerTokenResponse = {
  /** `bcht_…`. Hand it to the chat widget in the browser; treat it like a password. */
  token: string;
  /** RFC 3339. */
  expiresAt: string;
};

export type ChatChannel = {
  id: string;
  name: string;
  topic: string;
  welcome: string;
  whoCanPost: ChatWhoCanPost | (string & {});
  /** The Community product the channel is bound to; empty for a free channel. */
  productId: string;
  memberCount: number;
  createdAt?: string;
  bannedWords: string[];
  blockLinks: boolean;
  blockMedia: boolean;
  cooldownSeconds: number;
};

export type ListChatChannelsResponse = { channels: ChatChannel[] };

export type CreateChatChannelRequest = {
  name: string;
  topic?: string;
  welcome?: string;
  /** Default `creator`. */
  whoCanPost?: ChatWhoCanPost;
  /** A Community product to bind (`prodv2_…`); one channel per product. */
  productId?: string;
  bannedWords?: string[];
  blockLinks?: boolean;
  blockMedia?: boolean;
  cooldownSeconds?: number;
};
export type CreateChatChannelResponse = { channel: ChatChannel };

export type UpdateChatChannelRequest = {
  channelId: string;
  name?: string;
  topic?: string;
  welcome?: string;
  whoCanPost?: ChatWhoCanPost;
  /** A product id to bind, `""` to unbind. */
  productId?: string;
  /** `{ words: [] }` clears the list; omit the field to leave it as it is. */
  bannedWords?: { words: string[] };
  blockLinks?: boolean;
  blockMedia?: boolean;
  cooldownSeconds?: number;
};
export type UpdateChatChannelResponse = { channel: ChatChannel };

export type RemoveFromChatChannelRequest = { channelId: string; email: string };
export type RemoveFromChatChannelResponse = Record<string, never>;

export type ChatChannelRole = "creator" | "member" | "muted";

/** A person in a channel. */
export type ChatChannelMember = {
  email: string;
  role: ChatChannelRole | (string & {});
  /** RFC 3339. */
  joinedAt?: string;
  /** RFC 3339. Set when the person was removed or left; absent while they are in. */
  revokedAt?: string;
};

export type ListChatChannelMembersRequest = { channelId: string };
export type ListChatChannelMembersResponse = { members: ChatChannelMember[] };

export type DeleteChatChannelRequest = { channelId: string };
export type DeleteChatChannelResponse = Record<string, never>;

export type ChatSettings = {
  awayNotice: string;
  awayEnabled: boolean;
  notifyDefault: ChatNotifyDefault | (string & {});
};
export type GetChatSettingsResponse = { settings: ChatSettings };
export type UpdateChatSettingsRequest = {
  awayNotice?: string;
  awayEnabled?: boolean;
  notifyDefault?: ChatNotifyDefault;
};
export type UpdateChatSettingsResponse = { settings: ChatSettings };

export type ChatBlock = { email: string; createdAt?: string };
export type ListChatBlocksResponse = { blocks: ChatBlock[] };
export type PutChatBlockRequest = { email: string };
export type PutChatBlockResponse = { block: ChatBlock };
export type DeleteChatBlockRequest = { email: string };
export type DeleteChatBlockResponse = Record<string, never>;

export type ChatReport = {
  id: string;
  threadId: string;
  /** The reported message; empty when the report names none. */
  messageId: string;
  reporterEmail: string;
  reason: ChatReportReason | (string & {});
  note: string;
  status: ChatReportStatus | (string & {});
  createdAt?: string;
  resolvedAt?: string;
};
export type ListChatReportsRequest = {
  /** Empty or omitted lists both. */
  status?: ChatReportStatus;
  /** 1 to 100; default 50. */
  limit?: number;
};
export type ListChatReportsResponse = { reports: ChatReport[] };
export type UpdateChatReportRequest = { reportId: string; status: ChatReportStatus };
export type UpdateChatReportResponse = { report: ChatReport };

export type ChatPack = {
  orderId: string;
  productId: string;
  replies: number;
  used: number;
  left: number;
  /** Absent when the pack never expires. */
  expiresAt?: string;
  expired: boolean;
};

export type ChatMessage = {
  id: string;
  threadId: string;
  authorEmail: string;
  /** Empty for a deleted message. */
  body: string;
  attachmentKey: string;
  /** `image` or `video`; empty when there is no attachment. */
  attachmentKind: string;
  createdAt?: string;
  pinned: boolean;
  deleted: boolean;
  /** A note the service wrote itself (the away note). */
  system: boolean;
  /** `pending` while the message is queued. */
  status: string;
};

export type ChatThread = {
  id: string;
  /** `pack` (private thread with a buyer) or `channel`. */
  kind: "pack" | "channel" | (string & {});
  channelId: string;
  title: string;
  lastMessage?: ChatMessage;
  unread: number;
  repliesTotal: number;
  repliesUsed: number;
  repliesLeft: number;
  expiresAt?: string;
  /** True when you cannot answer: no replies left on a pack. */
  composerLocked: boolean;
  productId: string;
  buyerEmail: string;
  /** Response time you promise, in hours; 0 = none. */
  responseHours: number;
  packs: ChatPack[];
};
export type ListChatThreadsResponse = { threads: ChatThread[] };

export type ListChatMessagesRequest = {
  threadId: string;
  /** Id of the oldest message you already have; returns older ones. */
  before?: string;
  /** 1 to 100; default 50. */
  limit?: number;
};
export type ListChatMessagesResponse = {
  /** Newest first. */
  messages: ChatMessage[];
  hasMore: boolean;
};

export type ReplyToChatThreadRequest = {
  threadId: string;
  /** Text only, up to 8000 characters. */
  body: string;
  /** A UUID you choose; a retry with the same id queues the message once. */
  clientId?: string;
};
export type ReplyToChatThreadResponse = {
  /** The accepted message, `status: "pending"`. */
  message: ChatMessage;
  /** Replies left in the pack (0 outside a pack thread). */
  repliesLeft: number;
  composerLocked: boolean;
};

// ---- payment links ---------------------------------------------------------

export type PaymentLinkUsage =
  | "PAYMENT_LINK_USAGE_UNSPECIFIED"
  | "PAYMENT_LINK_USAGE_SINGLE"
  | "PAYMENT_LINK_USAGE_REUSABLE";

export type PaymentLinkCheckoutMode =
  | "PAYMENT_LINK_CHECKOUT_MODE_UNSPECIFIED"
  | "PAYMENT_LINK_CHECKOUT_MODE_NORMAL"
  | "PAYMENT_LINK_CHECKOUT_MODE_QUICK";

export type PaymentLinkStatus =
  | "PAYMENT_LINK_STATUS_UNSPECIFIED"
  | "PAYMENT_LINK_STATUS_ACTIVE"
  | "PAYMENT_LINK_STATUS_PAID"
  | "PAYMENT_LINK_STATUS_ARCHIVED";

export type PaymentLinkAddress = {
  line1?: string;
  line2?: string;
  city?: string;
  zipCode?: string;
  /** ISO 3166-1 alpha-2 code, for example `PL`. */
  country?: string;
};

/**
 * The buyer's data of a quick link. Personal data: the API returns it only to
 * a key that also has the `customers:pii` scope.
 */
export type PaymentLinkPrefill = {
  name?: string;
  lastName?: string;
  /** Required for a quick link. */
  email?: string;
  phone?: string;
  company?: string;
  /** Polish tax id (NIP); validated. */
  nip?: string;
  address?: PaymentLinkAddress;
};

export type PaymentLink = {
  /** The short id of the link. */
  id: string;
  name: string;
  /** The gross price. */
  price: Money;
  /** VAT rate in percent included in the price. */
  vatRate: number;
  usage: PaymentLinkUsage;
  checkoutMode: PaymentLinkCheckoutMode;
  status: PaymentLinkStatus;
  /** The link to give the buyer (`<shop origin>/l/<id>`). */
  url: string;
  shortUrl: string;
  /** How many times the link was paid. */
  paidCount: number;
  /** Quick links only, and only for a key with `customers:pii`; see `hasPrefill`. */
  prefill?: PaymentLinkPrefill;
  hasPrefill: boolean;
  createdAt?: string;
  /** Absent unless the link is archived. */
  archivedAt?: string;
};

export type CreatePaymentLinkRequest = {
  /** Shown to the buyer. 1-120 characters. */
  name: string;
  /** Gross price. The currency must be one the shop's gateways accept (PLN; EUR/USD with a gateway that takes them). */
  price: Money;
  /** VAT rate in percent included in the price; omitted takes the shop's default. */
  vatRate?: number;
  /** Omitted means single-use. A quick link must be single-use: REUSABLE with QUICK is `invalid_request` (field `usage`). */
  usage?: PaymentLinkUsage;
  /** Omitted means normal. QUICK needs the `customers:pii` scope (`missing_scope` without it) and a single-use link. */
  checkoutMode?: PaymentLinkCheckoutMode;
  /**
   * Quick mode only; the e-mail is required. Needs the `customers:pii` scope
   * (`missing_scope` without it); a prefill on a link that is not quick is
   * `invalid_request` (field `prefill`).
   */
  prefill?: PaymentLinkPrefill;
};
export type CreatePaymentLinkResponse = { paymentLink: PaymentLink };

export type GetPaymentLinkRequest = { id: string };
export type GetPaymentLinkResponse = { paymentLink: PaymentLink };

export type ListPaymentLinksRequest = {
  /** Omitted lists active and paid links; name `PAYMENT_LINK_STATUS_ARCHIVED` for archived ones. */
  statuses?: PaymentLinkStatus[];
  /** 1 to 100; default 50. */
  limit?: number;
  /** The `nextCursor` of the previous page. */
  cursor?: string;
};
export type ListPaymentLinksResponse = {
  /** Newest first. */
  paymentLinks: PaymentLink[];
  /** Empty on the last page. */
  nextCursor: string;
};

export type ArchivePaymentLinkRequest = { id: string };
export type ArchivePaymentLinkResponse = { paymentLink: PaymentLink };

export type SendPaymentLinkRequest = {
  id: string;
  /** The buyer's e-mail address. */
  email: string;
  /** Shown in the e-mail; up to 500 characters. */
  note?: string;
};
export type SendPaymentLinkResponse = {
  /** When the e-mail was handed to the mail provider. */
  sentAt: string;
};

// ---- loyalty ---------------------------------------------------------------

export type LoyaltyProgram = {
  pointsEnabled: boolean;
  clubsEnabled: boolean;
  /** Display name of the points currency, e.g. "Punkty", "Gwiazdki". */
  pointsName: string;
  /** Short badge label, e.g. "pkt". */
  pointsShortLabel: string;
  /** Icon source: "lucide" (Lucide icon name) or "upload" (public image URL). */
  pointsIconType: string;
  /** Lucide icon name (e.g. "Coins", "Star") or public image URL when `pointsIconType === "upload"`. */
  pointsIconValue: string;
  currency: string;
  earnPointsPerCurrency: number;
  redeemPointsPerCurrency: number;
  minRedeemPoints: number;
  redeemStepPoints: number;
  /** Maximum share of cart payable with points, in basis points (5000 = 50%). */
  maxDiscountBps: number;
  minCashPayableMinor: number;
  roundingMode: string;
  pendingDays: number;
  expiryMonths?: number;
  allowNegativeBalance: boolean;
  allowStackingWithCoupons: boolean;
  termsUrl: string;
  updatedAt?: string;
};

export type LoyaltyClub = {
  id: string;
  name: string;
  slug: string;
  description: string;
  /** Icon source: "lucide" or "upload". */
  iconType: string;
  /** Lucide icon name or public image URL when `iconType === "upload"`. */
  iconValue: string;
  /** Badge colour tone: "info", "warning", "success", "danger", or "neutral". */
  badgeTone: string;
  /** Earn multiplier in basis points (10000 = 1.0x, 20000 = 2.0x). */
  pointsMultiplierBps: number;
  /** "none", "percent", or "fixed". */
  memberDiscountType: string;
  /** Basis points for "percent" (1000 = 10%), or minor units for "fixed". */
  memberDiscountValue: number;
  memberDiscountCurrency: string;
  archived: boolean;
  activeMembersCount: number;
  createdAt?: string;
  updatedAt?: string;
};

export type LoyaltyPointTransaction = {
  id: string;
  customerProfileId: string;
  /** Set when the credential has `customers:pii`. */
  customerEmail: string;
  /** Ledger entry type: "earn", "pos_earn", "redeem", "pos_redeem", "manual_adjust", etc. */
  type: string;
  /** "pending", "approved", or "void". */
  status: string;
  /** Signed point delta (positive = credit, negative = debit). */
  pointsDelta: number;
  pointsRemaining: number;
  orderId: string;
  note: string;
  availableAt?: string;
  expiresAt?: string;
  createdAt?: string;
};

export type LoyaltyPointsBalance = {
  availablePoints: number;
  pendingPoints: number;
  reservedPoints: number;
  expiringSoonPoints: number;
  nearestExpiresAt?: string;
};

export type GetLoyaltyProgramResponse = {
  program?: LoyaltyProgram;
};

export type ListLoyaltyClubsRequest = {
  includeArchived?: boolean;
};

export type ListLoyaltyClubsResponse = {
  clubs: LoyaltyClub[];
};

export type ListLoyaltyPointTransactionsRequest = {
  /** Optional customer email filter. Needs `customers:pii`. */
  email?: string;
  /** Optional entry type filter (e.g. "earn", "redeem", "manual_adjust"). */
  type?: string;
  /** 1 to 100; default 50. */
  limit?: number;
  cursor?: string;
};

export type ListLoyaltyPointTransactionsResponse = {
  transactions: LoyaltyPointTransaction[];
  nextCursor: string;
};

export type GetCustomerLoyaltyRequest = {
  email: string;
};

export type GetCustomerLoyaltyResponse = {
  customerProfileId: string;
  email: string;
  balance?: LoyaltyPointsBalance;
  activeClubs: LoyaltyClub[];
};

export type AdjustLoyaltyPointsRequest = {
  email: string;
  /** Signed non-zero amount: positive adds points, negative deducts points. */
  points: number;
  note?: string;
  /** Optional RFC 3339 expiry timestamp (only applies when adding points). */
  expiresAt?: string;
};

export type AdjustLoyaltyPointsResponse = {
  transaction?: LoyaltyPointTransaction;
  balance?: LoyaltyPointsBalance;
};
