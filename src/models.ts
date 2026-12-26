import * as z from "zod";
import * as search from "./search.models";

export namespace BitsnapModels {
  export const BaselinkerFieldsSchema = z.object({
    storageID: z.string().optional(),
  });
  export type BaselinkerFields = z.infer<typeof BaselinkerFieldsSchema>;

  export const MetadataSchema = z.record(z.string(), z.any());

  export const ProductPricingSchema = z.object({
    regularPrice: z.number(),
    effectivePrice: z.number(),
    currency: z.string(),
    discount: z.object({
      id: z.string(),
      type: z.enum(["FIXED", "PERCENTAGE"]),
      value: z.number(),
      status: z.enum(["ACTIVE", "SCHEDULED", "EXPIRED", "DISABLED"]),
      startsAt: z.number().optional(),
      endsAt: z.number().optional(),
    }).optional(),
    referencePrice: z.object({
      amount: z.number().optional(),
      windowDays: z.literal(30),
      asOf: z.number(),
      basis: z.literal("observed-history"),
      historyAvailable: z.boolean(),
    }),
    priceVersion: z.string(),
    nextPriceChangeAt: z.number().optional(),
  });
  export type ProductPricing = z.infer<typeof ProductPricingSchema>;

  export const VariantSchema = z.object({
    id: z.string(),
    name: z.string(),
    price: z.number(),
    currency: z.string(),
    metadata: MetadataSchema.optional(),
    images: z.array(z.string()),
    availableQuantity: z.number().optional(),
    isDeliverable: z.boolean().optional(),
    estimatedDeliveryAt: z.number().optional(),
    pricing: ProductPricingSchema.optional(),
  });
  export type Variant = z.infer<typeof VariantSchema>;

  export const PRODUCT_SORT_KEYS = [
    "manual",
    "newest",
    "updated",
    "name_asc",
    "name_desc",
    "price_asc",
    "price_desc",
    "bestselling",
  ] as const;
  export type ProductSortKey = (typeof PRODUCT_SORT_KEYS)[number];

  export const CategoryGroupRefSchema = z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
  });
  export type CategoryGroupRef = z.infer<typeof CategoryGroupRefSchema>;

  export const CATEGORY_METADATA_TYPES = [
    "text",
    "textarea",
    "url",
    "email",
    "image",
    "links",
  ] as const;
  export type CategoryMetadataFieldType =
    (typeof CATEGORY_METADATA_TYPES)[number];

  export const CategoryMetadataLinkSchema = z.object({
    platform: z.string(),
    url: z.string(),
  });
  export type CategoryMetadataLink = z.infer<typeof CategoryMetadataLinkSchema>;

  export const CategoryMetadataEntrySchema = z.object({
    key: z.string(),
    label: z.string().optional(),
    type: z.string() as z.ZodType<CategoryMetadataFieldType | (string & {})>,
    value: z.union([z.string(), z.array(CategoryMetadataLinkSchema)]),
  });
  export type CategoryMetadataEntry = z.infer<
    typeof CategoryMetadataEntrySchema
  >;

  export const CategoryRefSchema = z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    group: CategoryGroupRefSchema.optional(),
  });
  export type CategoryRef = z.infer<typeof CategoryRefSchema>;

  export const PublicCategorySchema = z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    description: z.string().nullable().default(null),
    /** Category picture: an absolute `https:` URL, or `null`. Servers older than 1.11 omit it (parsed as `null`). */
    imageUrl: z.string().nullable().default(null),
    /**
     * Rich-text description as HTML, sanitised on the server (allow-list: `p`, `br`,
     * `h2`-`h4`, `strong`/`b`, `em`/`i`, `u`, `s`, `ul`/`ol`/`li`, `blockquote` and
     * `https`/`mailto` links), or `null`. Servers older than 1.11 omit it (parsed as `null`).
     */
    descriptionHtml: z.string().nullable().default(null),
    /** Optional category group reference (`null` when ungrouped or on older servers). */
    group: CategoryGroupRefSchema.nullable().default(null),
    /** Optional typed custom metadata entries (`[]` when unset or on older servers). */
    metadata: z.array(CategoryMetadataEntrySchema).default([]),
    defaultSort: z.string() as z.ZodType<ProductSortKey | (string & {})>,
    productCount: z.number(),
  });
  export type PublicCategory = z.infer<typeof PublicCategorySchema>;

  export const PublicCategoryListSchema = z.object({
    items: z.array(PublicCategorySchema),
  });
  export type PublicCategoryList = z.infer<typeof PublicCategoryListSchema>;

  /** A product a buyer bought and reviewed. */
  export const ReviewedProductSchema = z.object({
    productId: z.string(),
    productName: z.string().catch(""),
    productImageUrl: z.string().optional().catch(undefined),
  });
  export type ReviewedProduct = z.infer<typeof ReviewedProductSchema>;

  /** The shop's public answer to a review. Dates are ISO 8601 strings. */
  export const TestimonialReplySchema = z.object({
    message: z.string(),
    authorName: z.string().catch(""),
    createdAt: z.string(),
    updatedAt: z.string().optional(),
  });
  export type TestimonialReply = z.infer<typeof TestimonialReplySchema>;

  /**
   * A published review. When `isAnonymous`, `customerName` is "Anonim" and
   * never the buyer's real name; render your own localized label instead.
   * `images` are the buyer's photos (a legacy author photo first when present).
   */
  export const TestimonialSchema = z.object({
    id: z.string(),
    customerName: z.string().catch(""),
    isAnonymous: z.boolean().catch(false),
    photoUrl: z.string().optional().catch(undefined),
    images: z.array(z.string()).catch([]),
    rating: z.number(),
    message: z.string(),
    createdAt: z.string(),
    verifiedPurchase: z.boolean().catch(false),
    reviewedProducts: z.array(ReviewedProductSchema).catch([]),
    reply: TestimonialReplySchema.optional().catch(undefined),
  });
  export type Testimonial = z.infer<typeof TestimonialSchema>;

  /** Rating statistics: only 1-5 ratings count; they ignore the `rating` filter. */
  export const TestimonialSummarySchema = z.object({
    count: z.number(),
    averageRating: z.number().optional(),
    countsByRating: z.array(z.object({ rating: z.number(), count: z.number() })).catch([]),
  });
  export type TestimonialSummary = z.infer<typeof TestimonialSummarySchema>;

  /** A page of reviews: `totalCount` counts every review matching the filter. */
  export const TestimonialsPageSchema = z.object({
    testimonials: z.array(TestimonialSchema),
    totalCount: z.number(),
    summary: TestimonialSummarySchema,
  });
  export type TestimonialsPage = z.infer<typeof TestimonialsPageSchema>;

  /** The owner's reply to a Google review. `updateTime` is ISO 8601. */
  export const GoogleReviewReplySchema = z.object({
    comment: z.string().catch(""),
    updateTime: z.string(),
  });
  export type GoogleReviewReply = z.infer<typeof GoogleReviewReplySchema>;

  /**
   * One Google review. Dates are ISO 8601 strings (as for testimonials).
   * When `isAnonymous`, `authorName` is "" and there is no photo: render your
   * own localized "Anonymous" label. `comment` may be "" (rating only).
   */
  export const GoogleReviewSchema = z.object({
    reviewID: z.string(),
    authorName: z.string().catch(""),
    authorPhotoUrl: z.string().refine((u) => { try { return new URL(u).protocol === "https:"; } catch { return false; } }).nullable().catch(null),
    isAnonymous: z.boolean().catch(false),
    starRating: z.number(),
    comment: z.string().catch(""),
    createTime: z.string(),
    updateTime: z.string(),
    reply: GoogleReviewReplySchema.nullable().catch(null),
  });
  export type GoogleReview = z.infer<typeof GoogleReviewSchema>;

  /** The shop's Google Business Profile reviews (never merge with testimonials). */
  export const GoogleReviewsSchema = z.object({
    locationTitle: z.string().catch(""),
    mapsUri: z.string().refine((u) => { try { return new URL(u).protocol === "https:"; } catch { return false; } }).nullable().catch(null),
    averageRating: z.number().nullable().catch(null),
    totalReviewCount: z.number().nullable().catch(null),
    fetchedAt: z.string(),
    reviews: z.array(GoogleReviewSchema),
  });
  export type GoogleReviews = z.infer<typeof GoogleReviewsSchema>;

  export const GoogleReviewsResponseSchema = z.object({
    googleReviews: GoogleReviewsSchema.nullable(),
  });

  /** Badge keys known to this SDK version. A newer server may send others. */
  export type BadgeKey =
    | "sale"
    | "sold_out"
    | "coming_soon"
    | "last_pieces"
    | "new";
  /** Badge tones known to this SDK version. A newer server may send others. */
  export type BadgeTone = "neutral" | "info" | "new" | "sale" | "warning";
  /** Badge kinds known to this SDK version (`"manual"` is reserved). */
  export type BadgeKind = "auto";

  /**
   * A product badge, resolved on the server. `label` is already localised.
   * `key`, `tone` and `kind` are typed with the known values but are plain
   * strings at runtime: a value from a newer server parses and must be drawn
   * with neutral styling (or ignored), never throw.
   */
  export const ResolvedBadgeSchema = z.object({
    key: z.string() as z.ZodType<BadgeKey | (string & {})>,
    label: z.string(),
    tone: z.string() as z.ZodType<BadgeTone | (string & {})>,
    kind: z.string() as z.ZodType<BadgeKind | (string & {})>,
  });
  export type ResolvedBadge = z.infer<typeof ResolvedBadgeSchema>;

  export const AdditionalSchema = z.object({
    sku: z.string().optional(),
    baselinkerFields: BaselinkerFieldsSchema.optional(),
    isPresale: z.boolean().optional(),
  });
  export type Additional = z.infer<typeof AdditionalSchema>;

  export const ItemSchema = z.object({
    id: z.string(),
    ownerID: z.string().optional(),
    name: z.string(),
    description: z.union([z.string(), z.null()]).optional(),
    createdAt: z.number().optional(),
    updatedAt: z.number().optional(),
    price: z.number(),
    currency: z.string(),
    metadata: MetadataSchema.optional(),
    image_url: z.string(),
    images: z.array(z.string()),
    isDeliverable: z.boolean().optional(),
    isPublished: z.boolean().optional(),
    availableQuantity: z.number().optional(),
    additional: AdditionalSchema.optional(),
    variants: z.array(VariantSchema).optional(),
    estimatedDeliveryAt: z.number().optional(),
    pricing: ProductPricingSchema.optional(),
    categories: z.array(CategoryRefSchema).optional(),
    /**
     * Product badges, ordered by priority and already capped by the server.
     * Set only by `getProducts` (from the public list card) and only when
     * non-empty: `undefined` when there are none or the server is older than
     * 1.12 (same as `categories`). `getProduct` never sets it.
     */
    badges: z.array(ResolvedBadgeSchema).optional().catch(undefined),
    /**
     * Price before the discount, in minor units: the lowest price of the 30
     * days before the discount (Omnibus). Set only by `getProducts`, from the
     * list card, when the product is on sale, and only when it pairs with
     * `price` (the card and the matched item show the same price). A `sale`
     * badge always pairs with it: draw the badge only next to this price and
     * say what it is
     * ("Lowest price in the 30 days before the discount").
     */
    compareAtPrice: z
      .number()
      .nullable()
      .transform((value) => value ?? undefined)
      .optional()
      .catch(undefined),
  });
  export type Item = z.infer<typeof ItemSchema>;

  export const DataSchema = z.object({
    success: z.boolean(),
    result: z.array(ItemSchema),
    totalCount: z.number(),
  });
  export type Data = z.infer<typeof DataSchema>;

  export const ProductsResultResultSchema = z.object({
    data: DataSchema,
  });
  export type ProductsResultResult = z.infer<typeof ProductsResultResultSchema>;

  export const ProductsResultElementSchema = z.array(
    z.object({
      result: ProductsResultResultSchema,
    }),
  );
  export type ProductsResultElement = z.infer<
    typeof ProductsResultElementSchema
  >;

  export const ProductResultSchema = z.array(
    z.object({
      result: z.object({
        data: z.object({
          success: z.boolean(),
          message: z.string().optional(),
          result: ItemSchema.optional(),
        }),
      }),
    }),
  );

  // Shop search (`bitsnap-js/search`); defined in search.models.ts. `type X = search.X` would be
  // published as `type X = X`: the bundler of the .d.ts files drops the `search.`.
  export const ShopSearchPriceSchema = search.ShopSearchPriceSchema;
  export type ShopSearchPrice = z.infer<typeof ShopSearchPriceSchema>;
  export const ShopSearchProductSchema = search.ShopSearchProductSchema;
  export type ShopSearchProduct = z.infer<typeof ShopSearchProductSchema>;
  export const ShopSearchCategorySchema = search.ShopSearchCategorySchema;
  export type ShopSearchCategory = z.infer<typeof ShopSearchCategorySchema>;
  export const ShopSearchPageSchema = search.ShopSearchPageSchema;
  export type ShopSearchPage = z.infer<typeof ShopSearchPageSchema>;
  export const ShopSearchOwnResultSchema = search.ShopSearchOwnResultSchema;
  export type ShopSearchOwnResult = z.infer<typeof ShopSearchOwnResultSchema>;
  export const AnswerCardSchema = search.AnswerCardSchema;
  export type AnswerCard = z.infer<typeof AnswerCardSchema>;
  export const ShopSearchResponseSchema = search.ShopSearchResponseSchema;
  export type ShopSearchResponse = z.infer<typeof ShopSearchResponseSchema>;
  export type ShopSearchPageKind = search.SearchPageKind;
  export type ShopSearchKind = search.SearchKind;
  export type ShopSearchSort = search.SearchSort;
}
