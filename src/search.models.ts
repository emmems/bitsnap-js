import * as z from "zod";

// In a file of its own: `BitsnapModels` is a namespace, which bundlers cannot tree-shake,
// and `bitsnap-js/search` runs in the buyer's browser.

/**
 * A list that keeps the items it understands and leaves out the others, so one
 * new or malformed item never fails the whole answer.
 */
function listOf<Item extends z.ZodType>(item: Item) {
  return z.array(z.unknown()).transform((values) => {
    const items: z.output<Item>[] = [];
    for (const value of values) {
      const parsed = item.safeParse(value);
      if (parsed.success) items.push(parsed.data);
    }
    return items;
  });
}

export type ShopSearchPageKind =
  | "site_page"
  | "site_section"
  | "faq"
  | "legal"
  | "returns"
  | "zip_page";

/** What a search can find. `own_result` is reserved and finds nothing today. */
export type ShopSearchKind =
  | "product"
  | "category"
  | ShopSearchPageKind
  | "own_result";

/** The price sorts use the regular price, as `getProducts` does. */
export type ShopSearchSort =
  | "relevance"
  | "bestselling"
  | "price_asc"
  | "price_desc";

export const ShopSearchPriceSchema = z.object({
  /** What the buyer pays now, promotion included, in minor units (grosze, cents). */
  amountMinor: z.number(),
  currency: z.string(),
  /** The product has several prices and this is the lowest: show "from" ("od"). */
  from: z.boolean(),
  /** Lowest price of the 30 days before the promotion (Omnibus), or `null`. */
  compareAtMinor: z.number().nullable(),
});
export type ShopSearchPrice = z.infer<typeof ShopSearchPriceSchema>;

export const ShopSearchProductSchema = z.object({
  kind: z.literal("product"),
  /** The `id` of the public product list: `prodv2_…`. */
  id: z.string(),
  /** Build your own product link from it. */
  slug: z.string(),
  title: z.string(),
  /** Plain text, may be `""`. */
  snippet: z.string(),
  /** A path or an absolute URL: pass it to `resolveSearchUrl`. */
  url: z.string(),
  /** Absolute, or `null`. */
  imageUrl: z.string().nullable(),
  /**
   * `null` means: show no price (never 0). With `quoteOnly` the product is
   * priced on request; without it the price could not be read just now.
   */
  price: ShopSearchPriceSchema.nullable(),
  inStock: z.boolean(),
  productType: z.string().nullable(),
  isRecurring: z.boolean(),
  /** Sold by a quote: no cart button. Such a product can still have a `price`. */
  quoteOnly: z.boolean(),
  categorySlugs: z.array(z.string()),
});
export type ShopSearchProduct = z.infer<typeof ShopSearchProductSchema>;

export const ShopSearchCategorySchema = z.object({
  kind: z.literal("category"),
  /** The `id` of `getCategories`: `cat_…`. */
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  snippet: z.string(),
  /** A path, an absolute URL, or `null` when no Bitsnap address shows the category. */
  url: z.string().nullable(),
  /** Absolute, or `null`. */
  imageUrl: z.string().nullable(),
});
export type ShopSearchCategory = z.infer<typeof ShopSearchCategorySchema>;

export const ShopSearchPageSchema = z.object({
  /** New kinds may appear; treat one you do not know as a plain page. */
  kind: z.string() as z.ZodType<ShopSearchPageKind | (string & {})>,
  title: z.string(),
  snippet: z.string(),
  /** A path, an absolute URL, or `null` when no Bitsnap address shows the page. */
  url: z.string().nullable(),
});
export type ShopSearchPage = z.infer<typeof ShopSearchPageSchema>;

export const ShopSearchOwnResultSchema = z.object({
  title: z.string(),
  snippet: z.string(),
  url: z.string(),
  imageUrl: z.string().nullable(),
});
export type ShopSearchOwnResult = z.infer<typeof ShopSearchOwnResultSchema>;

/** A short answer about the shop's rules, shown above the results. `type` tells the cards apart. */
export const AnswerCardSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("returns"),
    /** Days in which the shop accepts a return; `null` when there is no number to state. */
    windowDays: z.number().nullable(),
    /** The goods the window is about; `null` without a window. */
    windowKind: z.enum(["physical", "digital"]).nullable(),
    /** The return form; `null` while the shop has returns off. */
    returnsUrl: z.string().nullable(),
    /** Where to send a complaint. */
    complaints: z
      .object({ email: z.string().nullable(), address: z.string().nullable() })
      .nullable(),
  }),
  z.object({
    type: z.literal("delivery"),
    methods: z.array(
      z.object({
        name: z.string(),
        /** The lowest price, in minor units of `currency`. */
        priceMinor: z.number(),
        currency: z.string(),
        /** The method has other, higher prices too: show "from" ("od"). */
        from: z.boolean(),
        /** Order value from which the method is free at every one of its prices. */
        freeOverMinor: z.number().nullable(),
        minDays: z.number().nullable(),
        maxDays: z.number().nullable(),
      }),
    ),
  }),
  z.object({
    type: z.literal("legal"),
    termsUrl: z.string(),
    privacyUrl: z.string(),
    seller: z
      .object({ name: z.string().nullable(), address: z.string().nullable() })
      .nullable(),
  }),
  z.object({
    type: z.literal("contact"),
    name: z.string().nullable(),
    /** One line, with the tax id and register numbers when the shop has filled them in. */
    address: z.string().nullable(),
    phone: z.string().nullable(),
    email: z.string().nullable(),
    contactUrl: z.string().nullable(),
  }),
]);
export type AnswerCard = z.infer<typeof AnswerCardSchema>;

/**
 * The answer of the shop search. Unknown keys are ignored. An item this version
 * cannot read (a new answer card type, a malformed product) is left out, and the
 * items after it move up. The click `position` counts places in the server's
 * list, so it is then too low by one for every item left out before the result;
 * the click is still counted for its query.
 */
export const ShopSearchResponseSchema = z.object({
  /** Origin that every path in the answer is relative to; see `resolveSearchUrl`. */
  baseUrl: z.string(),
  /** At most one of each type, only on the first page and without `category`. */
  answerCards: listOf(AnswerCardSchema),
  products: listOf(ShopSearchProductSchema),
  categories: listOf(ShopSearchCategorySchema),
  pages: listOf(ShopSearchPageSchema),
  /** Reserved for results the seller supplies; always `[]` today. */
  ownResults: listOf(ShopSearchOwnResultSchema),
  /** All matches, answer cards not counted. There is a next page while `offset + limit < totalCount`. */
  totalCount: z.number(),
  /** Not every word had to match: say "similar results". */
  relaxedQuery: z.boolean(),
});
export type ShopSearchResponse = z.infer<typeof ShopSearchResponseSchema>;
