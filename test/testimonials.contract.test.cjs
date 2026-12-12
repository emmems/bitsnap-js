const assert = require("node:assert/strict");
const test = require("node:test");
const { BitsnapBackend, BitsnapApiError } = require("../dist/backend.js");

const page = {
  testimonials: [
    {
      id: "r1",
      customerName: "Anonim",
      isAnonymous: true,
      images: ["https://cdn.example/1.png"],
      rating: 5,
      message: "Super kurtka",
      createdAt: "2026-12-01T10:00:00.000Z",
      verifiedPurchase: true,
      reviewedProducts: [{ productId: "prodv2_a", productName: "Kurtka", productImageUrl: "https://cdn.example/a.png" }],
      reply: { message: "Dzięki!", authorName: "Sklep", createdAt: "2026-12-02T10:00:00.000Z" },
      futureField: "ignored",
    },
    // An older server: no images / isAnonymous / reviewedProducts.
    { id: "r2", customerName: "Ola", rating: 4, message: "OK", createdAt: "2026-11-01T10:00:00.000Z", verifiedPurchase: false },
  ],
  totalCount: 12,
  summary: { count: 12, averageRating: 4.5, countsByRating: [{ rating: 5, count: 6 }, { rating: 4, count: 6 }] },
};

async function withFetch(respond, run) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return respond();
  };
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("getShopTestimonials reads the public GET with paging, no API key, and passes requestInit through", async () => {
  await withFetch(() => json(page), async (calls) => {
    const result = await BitsnapBackend.getShopTestimonials(
      "proj 1",
      { limit: 6, offset: 12, rating: 5 },
      { next: { revalidate: 300 } }
    );
    const url = new URL(calls[0].url);
    assert.equal(url.pathname, "/api/integrations/proj%201/public-commerce/testimonials");
    assert.deepEqual(Object.fromEntries(url.searchParams), { rating: "5", limit: "6", offset: "12" });
    assert.equal(calls[0].init.method, "GET");
    assert.deepEqual(calls[0].init.next, { revalidate: 300 });
    assert.equal(new Headers(calls[0].init.headers).get("authorization"), null);
    assert.equal(result.totalCount, 12);
    assert.equal(result.summary.averageRating, 4.5);
    assert.deepEqual(result.testimonials[0].reviewedProducts, page.testimonials[0].reviewedProducts);
    assert.equal(result.testimonials[0].isAnonymous, true);
    assert.equal("futureField" in result.testimonials[0], false);
    assert.deepEqual(
      { images: result.testimonials[1].images, isAnonymous: result.testimonials[1].isAnonymous, reviewedProducts: result.testimonials[1].reviewedProducts },
      { images: [], isAnonymous: false, reviewedProducts: [] }
    );
  });
});

test("getShopTestimonials without options sends no query", async () => {
  await withFetch(() => json(page), async (calls) => {
    await BitsnapBackend.getShopTestimonials("p");
    assert.equal(new URL(calls[0].url).search, "");
  });
});

test("getProductTestimonials narrows to the product", async () => {
  await withFetch(() => json(page), async (calls) => {
    await BitsnapBackend.getProductTestimonials("p", "prodv2_a_blue", { limit: 3 });
    assert.deepEqual(Object.fromEntries(new URL(calls[0].url).searchParams), { product: "prodv2_a_blue", limit: "3" });
  });
});

test("a refused request throws BitsnapApiError with the status", async () => {
  await withFetch(() => json({ error: "INVALID_INPUT" }, 400), async () => {
    await assert.rejects(BitsnapBackend.getShopTestimonials("p", { rating: 9 }), (e) => e instanceof BitsnapApiError && e.status === 400);
  });
});
