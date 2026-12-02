const assert = require("node:assert/strict");
const test = require("node:test");
const { BitsnapBackend } = require("../dist/backend.js");
const { BitsnapModels } = require("../dist/models.js");

function productItem(overrides = {}) {
  return {
    id: "prodv2_1",
    name: "Ebook",
    price: 4900,
    currency: "PLN",
    image_url: "https://cdn.example/ebook.png",
    images: ["https://cdn.example/ebook.png"],
    ...overrides,
  };
}

function card(overrides = {}) {
  return {
    id: "prodv2_1",
    uniqueSlug: "ebook",
    name: "Ebook",
    shortDescription: "Guide",
    image: { url: "https://cdn.example/ebook.png", thumbnailUrl: null },
    price: 4900,
    currency: "PLN",
    cartItemId: "prodv2_1",
    ...overrides,
  };
}

const json = (body) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

async function withFetch(handlers, run) {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (input) => {
      const url = String(input);
      for (const [match, respond] of handlers) {
        if (url.includes(match)) return respond();
      }
      throw new Error("unexpected request " + url);
    };
    return await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const publicHandlers = (cards, items) => [
  ["/public-commerce/product-list", () => json({ items: cards, totalCount: cards.length })],
  ["/public-commerce/products?", () => json({ success: true, result: items })],
];

const sale = { key: "sale", label: "-25%", tone: "sale", kind: "auto" };
const soldOut = { key: "sold_out", label: "Sold out", tone: "neutral", kind: "auto" };
const isNew = { key: "new", label: "New", tone: "new", kind: "auto" };

test("badges and compareAtPrice from the list card are merged into the matched item", async () => {
  await withFetch(
    publicHandlers(
      [card({ badges: [sale, isNew], compareAtPrice: 6500 })],
      [productItem()]
    ),
    async () => {
      const raw = await BitsnapBackend.getProducts("project-1", 10, 0);
      const parsed = BitsnapModels.ProductsResultResultSchema.parse(raw);
      const item = parsed.data.result[0];
      assert.deepEqual(item.badges, [sale, isNew]);
      assert.equal(item.compareAtPrice, 6500);
      // Detail fields are still the detailed item's.
      assert.equal(item.price, 4900);
    }
  );
});

test("compareAtPrice is merged without badges, and null is left out", async () => {
  await withFetch(
    publicHandlers(
      [
        card({ id: "prodv2_1", cartItemId: "prodv2_1", compareAtPrice: 6500 }),
        card({ id: "prodv2_2", cartItemId: "prodv2_2", compareAtPrice: null }),
      ],
      [productItem({ id: "prodv2_1" }), productItem({ id: "prodv2_2" })]
    ),
    async () => {
      const { data: { result } } = await BitsnapBackend.getProducts("project-1", 10, 0);
      assert.equal(result[0].compareAtPrice, 6500);
      assert.equal(result[0].badges, undefined);
      assert.equal("compareAtPrice" in result[1], false);
    }
  );
});

test("a server without badges (older) leaves badges and compareAtPrice undefined", async () => {
  await withFetch(publicHandlers([card()], [productItem()]), async () => {
    const raw = await BitsnapBackend.getProducts("project-1", 10, 0);
    const parsed = BitsnapModels.ProductsResultResultSchema.parse(raw);
    assert.equal(parsed.data.result[0].badges, undefined);
    assert.equal(parsed.data.result[0].compareAtPrice, undefined);
  });
});

test("an empty badges array from the server becomes undefined", async () => {
  await withFetch(publicHandlers([card({ badges: [] })], [productItem()]), async () => {
    const { data: { result } } = await BitsnapBackend.getProducts("project-1", 10, 0);
    assert.equal(result[0].badges, undefined);
  });
});

test("unknown badge key, tone and kind from a newer server parse and are kept", async () => {
  const future = { key: "bestseller", label: "Hit", tone: "gold", kind: "manual" };
  await withFetch(publicHandlers([card({ badges: [future, soldOut] })], [productItem()]), async () => {
    const raw = await BitsnapBackend.getProducts("project-1", 10, 0);
    const parsed = BitsnapModels.ProductsResultResultSchema.parse(raw);
    assert.deepEqual(parsed.data.result[0].badges, [future, soldOut]);
  });
  assert.deepEqual(BitsnapModels.ResolvedBadgeSchema.parse(future), future);
});

test("malformed badges do not break the product list", async () => {
  await withFetch(
    publicHandlers([card({ badges: [{ key: 1 }] })], [productItem()]),
    async () => {
      const { data: { result } } = await BitsnapBackend.getProducts("project-1", 10, 0);
      assert.equal(result.length, 1);
      assert.equal(result[0].badges, undefined);
    }
  );
});

test("a malformed card compareAtPrice does not break the product list and drops sale", async () => {
  await withFetch(
    publicHandlers([card({ compareAtPrice: "abc", badges: [sale] })], [productItem()]),
    async () => {
      const { data: { result } } = await BitsnapBackend.getProducts("project-1", 10, 0);
      assert.equal(result.length, 1);
      assert.equal(result[0].compareAtPrice, undefined);
      assert.equal(result[0].badges, undefined);
    }
  );
});

test("a sale badge without compareAtPrice is dropped, other badges stay", async () => {
  await withFetch(
    publicHandlers([card({ badges: [sale, isNew] })], [productItem()]),
    async () => {
      const { data: { result } } = await BitsnapBackend.getProducts("project-1", 10, 0);
      assert.deepEqual(result[0].badges, [isNew]);
    }
  );
});

test("the unmatched fallback item keeps other badges but never sale", async () => {
  // Details endpoint returns nothing for the card: fallback item without pricing.
  await withFetch(
    publicHandlers(
      [
        card({ id: "prodv2_9", cartItemId: "prodv2_9", badges: [sale, soldOut], compareAtPrice: 6500 }),
        card({ id: "prodv2_8", cartItemId: "prodv2_8", badges: [sale], compareAtPrice: 6500 }),
      ],
      []
    ),
    async () => {
      const { data: { result } } = await BitsnapBackend.getProducts("project-1", 10, 0);
      assert.equal(result[0].pricing, undefined);
      assert.deepEqual(result[0].badges, [soldOut]);
      // Only a sale badge: nothing is left, so the field is absent.
      assert.equal(result[1].badges, undefined);
      assert.equal("badges" in result[1], false);
    }
  );
});

test("getProduct does not set badges (details endpoint only)", async () => {
  await withFetch(
    [["/public-commerce/products?", () => json({ success: true, result: [productItem()] })]],
    async () => {
      const res = await BitsnapBackend.getProduct("project-1", "prodv2_1");
      assert.equal(res.data.result.badges, undefined);
    }
  );
});

test("a card price that differs from the matched item's price drops compareAtPrice and sale", async () => {
  await withFetch(
    publicHandlers(
      [card({ price: 3900, badges: [sale, isNew], compareAtPrice: 5200 })],
      [productItem({ price: 4900 })]
    ),
    async () => {
      const { data: { result } } = await BitsnapBackend.getProducts("project-1", 10, 0);
      assert.equal(result[0].price, 4900);
      assert.equal("compareAtPrice" in result[0], false);
      assert.deepEqual(result[0].badges, [isNew]);
    }
  );
});

test("a different currency also breaks the pairing", async () => {
  await withFetch(
    publicHandlers(
      [card({ currency: "EUR", badges: [sale], compareAtPrice: 6500 })],
      [productItem()]
    ),
    async () => {
      const { data: { result } } = await BitsnapBackend.getProducts("project-1", 10, 0);
      assert.equal("compareAtPrice" in result[0], false);
      assert.equal(result[0].badges, undefined);
    }
  );
});

test("the unmatched fallback item copies compareAtPrice (its price is the card's) and strips sale", async () => {
  await withFetch(
    publicHandlers(
      [card({ id: "prodv2_9", cartItemId: "prodv2_9", badges: [sale, soldOut], compareAtPrice: 6500 })],
      []
    ),
    async () => {
      const { data: { result } } = await BitsnapBackend.getProducts("project-1", 10, 0);
      assert.equal(result[0].price, 4900);
      assert.equal(result[0].compareAtPrice, 6500);
      assert.deepEqual(result[0].badges, [soldOut]);
    }
  );
});

test("details-side null compareAtPrice and malformed badges do not throw; getProduct never carries badges or compareAtPrice", async () => {
  await withFetch(
    [["/public-commerce/products?", () => json({ success: true, result: [
      productItem({ compareAtPrice: null, badges: [{ key: 1 }] }),
    ] })]],
    async () => {
      const res = await BitsnapBackend.getProduct("project-1", "prodv2_1");
      assert.equal(res.data.result.compareAtPrice, undefined);
      assert.equal(res.data.result.badges, undefined);
    }
  );
  await withFetch(
    [["/public-commerce/products?", () => json({ success: true, result: [
      productItem({ badges: [sale, isNew] }),
    ] })]],
    async () => {
      const res = await BitsnapBackend.getProduct("project-1", "prodv2_1");
      assert.equal(res.data.result.badges, undefined);
      assert.equal(res.data.result.compareAtPrice, undefined);
    }
  );
});
