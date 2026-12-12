const assert = require("node:assert/strict");
const test = require("node:test");
const { BitsnapBackend, BitsnapApiError } = require("../dist/backend.js");
const { createBitsnapClient } = require("../dist/client.js");
const { BitsnapModels } = require("../dist/models.js");

// Note: `API_KEY` is module-level state in dist/backend.js with no reset API,
// so keyless `BitsnapBackend` tests run BEFORE `BitsnapBackend.setApiKey(...)`.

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

function apiProduct(overrides = {}) {
  return {
    id: "prodv2_1",
    name: "Ebook",
    status: "PRODUCT_STATUS_PUBLISHED",
    price: { amount: 4900, currency: "PLN" },
    images: ["https://cdn.example/ebook.png"],
    variants: [],
    revision: 1,
    ...overrides,
  };
}

const json = (body, init = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });

async function withFetch(handlers, run) {
  const calls = [];
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      const call = {
        url,
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: init?.body === undefined ? undefined : JSON.parse(init.body),
      };
      calls.push(call);
      for (const [match, respond] of handlers) {
        if (url.includes(match)) return respond(call, calls.length);
      }
      throw new Error("unexpected request " + url);
    };
    return await run(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const publicHandlers = (cards, items, totalCount = cards.length) => [
  ["/public-commerce/product-list", () => json({ items: cards, totalCount })],
  ["/public-commerce/products?", () => json({ success: true, result: items })],
];

// ---- Public REST: query building ------------------------------------------

test("getProducts with no new options sends only limit and offset (backward compatible)", async () => {
  await withFetch(publicHandlers([card()], [productItem()]), async (calls) => {
    await BitsnapBackend.getProducts("project-1", 10, 0);
    await BitsnapBackend.getProducts("project-1", 10, 0, undefined, {
      groupVariants: true,
    });
    await BitsnapBackend.getProducts("project-1", 10, 0, undefined, {
      category: [],
      search: "   ",
    });

    const listCalls = calls.filter((c) => c.url.includes("product-list"));
    assert.equal(listCalls.length, 3);
    for (const call of listCalls) {
      const params = new URL(call.url).searchParams;
      assert.deepEqual([...params.keys()], ["limit", "offset"]);
      assert.equal(params.get("limit"), "10");
      assert.equal(params.get("offset"), "0");
    }
  });
});

test("getProducts builds category, sort and search query params across pages", async () => {
  const cards = Array.from({ length: 55 }, (_, i) =>
    card({ id: `prodv2_${i}`, cartItemId: `prodv2_${i}` })
  );
  const handlers = [
    [
      "/public-commerce/product-list",
      (call) => {
        const params = new URL(call.url).searchParams;
        const offset = Number(params.get("offset"));
        const limit = Number(params.get("limit"));
        return json({ items: cards.slice(offset, offset + limit), totalCount: 55 });
      },
    ],
    [
      "/public-commerce/products?",
      (call) => {
        const ids = new URL(call.url).searchParams.get("ids").split(",");
        return json({ success: true, result: ids.map((id) => productItem({ id })) });
      },
    ],
  ];

  await withFetch(handlers, async (calls) => {
    await BitsnapBackend.getProducts("project-1", 55, 0, undefined, {
      category: ["ebooks", " courses ", ""],
      sort: "price_asc",
      search: "  guide ",
    });

    const listCalls = calls.filter((c) => c.url.includes("product-list"));
    assert.equal(listCalls.length, 2);
    for (const call of listCalls) {
      const params = new URL(call.url).searchParams;
      assert.equal(params.get("category"), "ebooks,courses");
      assert.equal(params.get("sort"), "price_asc");
      assert.equal(params.get("search"), "guide");
    }
  });
});

test("getProducts accepts a single category string and surfaces 400 validation errors as BitsnapApiError", async () => {
  await withFetch(publicHandlers([card()], [productItem()]), async (calls) => {
    await BitsnapBackend.getProducts("project-1", 10, 0, undefined, {
      category: "ebooks",
      sort: "bestselling",
    });
    const params = new URL(calls[0].url).searchParams;
    assert.equal(params.get("category"), "ebooks");
    assert.equal(params.get("sort"), "bestselling");
  });

  for (const errorCode of ["too_many_categories", "invalid_category", "invalid_sort"]) {
    await withFetch(
      [["/public-commerce/product-list", () => json({ error: errorCode }, { status: 400 })]],
      async () => {
        await assert.rejects(
          () => BitsnapBackend.getProducts("project-1", 10, 0, undefined, { category: "x" }),
          (err) => {
            assert.ok(err instanceof BitsnapApiError);
            assert.equal(err.status, 400);
            assert.equal(err.reason, errorCode);
            assert.equal(err.code, errorCode.toUpperCase());
            return true;
          }
        );
      }
    );
  }
});

// ---- Public REST: categories parsing & hydration --------------------------

test("getProducts and getProduct parse optional categories and stay compatible with older servers", async () => {
  const cat = { id: "cat_1", slug: "ebooks", name: "Ebooks" };
  const cat2 = { id: "cat_2", slug: "courses", name: "Courses" };

  // 1. Hydrated product carries categories; ProductsResultResultSchema keeps them.
  await withFetch(
    publicHandlers(
      [
        card({ id: "prodv2_1", cartItemId: "prodv2_1", categories: [cat] }),
        card({ id: "prodv2_2", cartItemId: "prodv2_2", categories: [cat2] }),
        card({ id: "prodv2_3", cartItemId: "prodv2_3", categories: [cat] }),
      ],
      [
        productItem({ id: "prodv2_1", categories: [cat, cat2] }),
        // Hydrated product without categories inherits card categories.
        productItem({ id: "prodv2_2" }),
        // prodv2_3 missing from details -> card fallback keeps card categories.
      ]
    ),
    async () => {
      const raw = await BitsnapBackend.getProducts("project-1", 10, 0);
      const parsed = BitsnapModels.ProductsResultResultSchema.parse(raw);
      assert.deepEqual(parsed.data.result[0].categories, [cat, cat2]);
      assert.deepEqual(parsed.data.result[1].categories, [cat2]);
      assert.deepEqual(parsed.data.result[2].categories, [cat]);
    }
  );

  // 2. Older server omitting categories everywhere still parses cleanly.
  await withFetch(publicHandlers([card()], [productItem()]), async () => {
    const raw = await BitsnapBackend.getProducts("project-1", 10, 0);
    const parsed = BitsnapModels.ProductsResultResultSchema.parse(raw);
    assert.equal(parsed.data.result[0].categories, undefined);
  });

  // 3. getProduct preserves optional categories.
  await withFetch(
    [["/public-commerce/products?", () => json({ success: true, result: [productItem({ categories: [cat] })] })]],
    async () => {
      const res = await BitsnapBackend.getProduct("project-1", "prodv2_1");
      assert.deepEqual(res.data.result.categories, [cat]);
    }
  );
});

// ---- Public REST: getCategories -------------------------------------------

test("getCategories fetches public-commerce/categories without Authorization and parses items", async () => {
  const payload = {
    items: [
      {
        id: "cat_1",
        slug: "ebooks",
        name: "Ebooks",
        description: "Digital books",
        imageUrl: "https://cdn.example/ebooks.png",
        descriptionHtml: "<p>Digital <strong>books</strong></p>",
        defaultSort: "manual",
        productCount: 4,
      },
      {
        id: "cat_2",
        slug: "merch",
        name: "Merch",
        description: null,
        imageUrl: null,
        descriptionHtml: null,
        defaultSort: "future_sort_key",
        productCount: 0,
      },
    ],
  };

  await withFetch([["/public-commerce/categories", () => json(payload)]], async (calls) => {
    const result = await BitsnapBackend.getCategories("project-1", {
      headers: { "X-Custom": "yes" },
    });

    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].url,
      "https://bitsnap.pl/api/integrations/project-1/public-commerce/categories"
    );
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].headers.get("authorization"), null);
    assert.equal(calls[0].headers.get("x-custom"), "yes");
    assert.ok(calls[0].headers.get("x-bitsnap-client"));
    assert.deepEqual(result, {
      items: payload.items.map((item) => ({
        ...item,
        group: null,
        metadata: [],
      })),
    });
  });

  // 429 rate-limit response propagates Retry-After onto BitsnapApiError.
  await withFetch(
    [
      [
        "/public-commerce/categories",
        () => new Response(null, { status: 429, headers: { "Retry-After": "10" } }),
      ],
    ],
    async () => {
      await assert.rejects(
        () => BitsnapBackend.getCategories("project-1"),
        (err) => err instanceof BitsnapApiError && err.status === 429 && err.retryAfter === 10
      );
    }
  );
});

test("getCategories maps a missing imageUrl and descriptionHtml (older server) to null", async () => {
  const olderServer = {
    items: [
      {
        id: "cat_1",
        slug: "ebooks",
        name: "Ebooks",
        description: "Digital books",
        defaultSort: "manual",
        productCount: 4,
      },
    ],
  };

  await withFetch([["/public-commerce/categories", () => json(olderServer)]], async () => {
    const result = await BitsnapBackend.getCategories("project-1");
    assert.deepEqual(result, {
      items: [{ ...olderServer.items[0], imageUrl: null, descriptionHtml: null, group: null, metadata: [] }],
    });
    assert.strictEqual(result.items[0].imageUrl, null);
    assert.strictEqual(result.items[0].descriptionHtml, null);
  });

  // The schema itself behaves the same way, and keeps real values untouched.
  const parsed = BitsnapModels.PublicCategorySchema.parse({
    id: "cat_1",
    slug: "ebooks",
    name: "Ebooks",
    imageUrl: "https://cdn.example/a.png",
    descriptionHtml: "<p>Hi</p>",
    defaultSort: "newest",
    productCount: 0,
  });
  assert.equal(parsed.imageUrl, "https://cdn.example/a.png");
  assert.equal(parsed.descriptionHtml, "<p>Hi</p>");
  assert.equal(parsed.description, null);
});

// ---- Backend with includeDrafts (API v1 bridge) ---------------------------

test("getProducts with includeDrafts forwards category/sort/search and maps categories", async () => {
  await BitsnapBackend.setApiKey("bs_test_key");

  // 1. Old caller without category/sort/search sends the exact same body.
  await withFetch(
    [
      [
        "ProductsService/ListProducts",
        () => json({ products: [apiProduct()], nextCursor: "" }),
      ],
    ],
    async (calls) => {
      const res = await BitsnapBackend.getProducts("project-1", 10, 0, undefined, {
        includeDrafts: true,
      });
      assert.deepEqual(calls[0].body, { includeDrafts: true, limit: 10 });
      assert.equal(res.data.result[0].categories, undefined);
    }
  );

  // 2. With category/sort/search across multiple cursor pages + mapped categories.
  const cat = { id: "cat_1", slug: "ebooks", name: "Ebooks" };
  let pageNum = 0;
  await withFetch(
    [
      [
        "ProductsService/ListProducts",
        () => {
          pageNum += 1;
          if (pageNum === 1) {
            return json({
              products: Array.from({ length: 100 }, (_, i) =>
                apiProduct({ id: `prodv2_${i}`, categories: [cat] })
              ),
              nextCursor: "sc2:page2",
            });
          }
          return json({
            products: [apiProduct({ id: "prodv2_100", categories: [] })],
            nextCursor: "",
          });
        },
      ],
    ],
    async (calls) => {
      const res = await BitsnapBackend.getProducts("project-1", 10, 95, undefined, {
        includeDrafts: true,
        category: ["ebooks", "cat_2"],
        sort: "bestselling",
        search: "guide",
      });

      assert.equal(calls.length, 2);
      assert.deepEqual(calls[0].body, {
        includeDrafts: true,
        limit: 100,
        category: "ebooks,cat_2",
        sort: "bestselling",
        search: "guide",
      });
      assert.deepEqual(calls[1].body, {
        includeDrafts: true,
        limit: 5,
        cursor: "sc2:page2",
        category: "ebooks,cat_2",
        sort: "bestselling",
        search: "guide",
      });
      assert.equal(res.data.result.length, 6);
      assert.deepEqual(res.data.result[0].categories, [cat]);
      assert.deepEqual(res.data.result[5].categories, []);
    }
  );
});

// ---- API v1 client: client.categories.* and client.products.list ----------

function makeClientRecorder(respond) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({
      url: String(url),
      method: init.method,
      headers: new Headers(init.headers),
      body: init.body === undefined ? undefined : JSON.parse(init.body),
    });
    return respond(calls[calls.length - 1], calls.length - 1);
  };
  return { calls, fetch };
}

test("API v1 client.categories calls CategoriesService RPCs with proper auth and Idempotency-Key", async () => {
  const category = {
    id: "cat_1",
    name: "Ebooks",
    slug: "ebooks",
    description: "Digital books",
    position: 0,
    visibleOnStorefront: true,
    defaultSort: "newest",
    productCount: 3,
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-01T10:00:00Z",
  };
  const categoryRef = { id: "cat_1", slug: "ebooks", name: "Ebooks" };

  const { calls, fetch } = makeClientRecorder((call) => {
    const rpc = call.url.split("/").pop();
    if (rpc === "ListCategories") return json({ categories: [category] });
    if (rpc === "CreateCategory") return json({ category });
    if (rpc === "UpdateCategory") return json({ category: { ...category, name: "Books" } });
    if (rpc === "DeleteCategory") return json({});
    if (rpc === "SetProductCategories") return json({ categories: [categoryRef] });
    throw new Error("unexpected rpc " + rpc);
  });

  const client = createBitsnapClient({
    apiKey: "bs_test_abc",
    host: "https://example.test",
    fetch,
  });

  const listedAll = await client.categories.list();
  const listedVisible = await client.categories.list({ visibleOnly: true });
  const created = await client.categories.create(
    { name: "Ebooks", description: "Digital books", defaultSort: "newest" },
    { idempotencyKey: "cat-create-1" }
  );
  const updated = await client.categories.update({
    id: "cat_1",
    name: "Books",
    visibleOnStorefront: false,
    defaultSort: "price_asc",
  });
  const deleted = await client.categories.delete(
    { id: "cat_1" },
    { idempotencyKey: "cat-del-1" }
  );
  const assigned = await client.categories.setProductCategories(
    { productId: "prodv2_1", categoryIds: ["cat_1"] },
    { idempotencyKey: "cat-set-1" }
  );

  assert.deepEqual(listedAll, { categories: [category] });
  assert.deepEqual(listedVisible, { categories: [category] });
  assert.equal(created.category.id, "cat_1");
  assert.equal(updated.category.name, "Books");
  assert.deepEqual(deleted, {});
  assert.deepEqual(assigned, { categories: [categoryRef] });

  assert.equal(calls.length, 6);
  assert.equal(calls[0].url, "https://example.test/api/v1/bitsnap.v1.CategoriesService/ListCategories");
  assert.deepEqual(calls[0].body, {});
  assert.equal(calls[0].headers.has("idempotency-key"), false);

  assert.equal(calls[1].url, "https://example.test/api/v1/bitsnap.v1.CategoriesService/ListCategories");
  assert.deepEqual(calls[1].body, { visibleOnly: true });
  assert.equal(calls[1].headers.has("idempotency-key"), false);

  assert.equal(calls[2].url, "https://example.test/api/v1/bitsnap.v1.CategoriesService/CreateCategory");
  assert.deepEqual(calls[2].body, {
    name: "Ebooks",
    description: "Digital books",
    defaultSort: "newest",
  });
  assert.equal(calls[2].headers.get("idempotency-key"), "cat-create-1");

  assert.equal(calls[3].url, "https://example.test/api/v1/bitsnap.v1.CategoriesService/UpdateCategory");
  assert.deepEqual(calls[3].body, {
    id: "cat_1",
    name: "Books",
    visibleOnStorefront: false,
    defaultSort: "price_asc",
  });
  assert.ok(calls[3].headers.get("idempotency-key"));

  assert.equal(calls[4].url, "https://example.test/api/v1/bitsnap.v1.CategoriesService/DeleteCategory");
  assert.deepEqual(calls[4].body, { id: "cat_1" });
  assert.equal(calls[4].headers.get("idempotency-key"), "cat-del-1");

  assert.equal(
    calls[5].url,
    "https://example.test/api/v1/bitsnap.v1.CategoriesService/SetProductCategories"
  );
  assert.deepEqual(calls[5].body, { productId: "prodv2_1", categoryIds: ["cat_1"] });
  assert.equal(calls[5].headers.get("idempotency-key"), "cat-set-1");
});

test("API v1 client.products.list sends category and sort only when provided", async () => {
  const catRef = { id: "cat_1", slug: "ebooks", name: "Ebooks" };
  const { calls, fetch } = makeClientRecorder(() =>
    json({ products: [apiProduct({ categories: [catRef] })], nextCursor: "" })
  );
  const client = createBitsnapClient({ apiKey: "bs_test_abc", fetch });

  await client.products.list({ limit: 10 });
  const filtered = await client.products.list({
    limit: 10,
    category: "ebooks,cat_2",
    sort: "price_desc",
  });

  assert.deepEqual(calls[0].body, { limit: 10 });
  assert.deepEqual(calls[1].body, {
    limit: 10,
    category: "ebooks,cat_2",
    sort: "price_desc",
  });
  assert.deepEqual(filtered.products[0].categories, [catRef]);
});

test("API v1 category error reasons map to BitsnapApiError", async () => {
  const { fetch } = makeClientRecorder(() =>
    json(
      {
        code: "not_found",
        message: "[category_not_found] No category with this id in this project.",
        details: [
          {
            type: "bitsnap.v1.ErrorInfo",
            debug: { reason: "category_not_found", metadata: { id: "cat_missing" } },
          },
        ],
      },
      { status: 404, headers: { "Content-Type": "application/json", "X-Request-ID": "req-cat-1" } }
    )
  );
  const client = createBitsnapClient({ apiKey: "bs_test_abc", fetch });

  await assert.rejects(
    () => client.categories.delete({ id: "cat_missing" }),
    (err) => {
      assert.ok(err instanceof BitsnapApiError);
      assert.equal(err.status, 404);
      assert.equal(err.reason, "category_not_found");
      assert.deepEqual(err.metadata, { id: "cat_missing" });
      assert.equal(err.requestId, "req-cat-1");
      return true;
    }
  );
});

test("API v1 client.categories create/update send imageUrl and descriptionHtml, and list returns them", async () => {
  const category = {
    id: "cat_1",
    name: "Ebooks",
    slug: "ebooks",
    description: "Digital books",
    imageUrl: "https://cdn.example/ebooks.png",
    descriptionHtml: "<p>Digital books</p>",
    position: 0,
    visibleOnStorefront: true,
    defaultSort: "newest",
    productCount: 3,
  };

  const { calls, fetch } = makeClientRecorder((call) => {
    const rpc = call.url.split("/").pop();
    if (rpc === "ListCategories") return json({ categories: [category] });
    if (rpc === "CreateCategory") return json({ category });
    if (rpc === "UpdateCategory") {
      return json({ category: { ...category, imageUrl: "", descriptionHtml: "" } });
    }
    throw new Error("unexpected rpc " + rpc);
  });

  const client = createBitsnapClient({
    apiKey: "bs_test_abc",
    host: "https://example.test",
    fetch,
  });

  const listed = await client.categories.list();
  const created = await client.categories.create({
    name: "Ebooks",
    imageUrl: "https://cdn.example/ebooks.png",
    descriptionHtml: "<p>Digital books</p>",
  });
  // "" clears; the empty strings must reach the server, not be dropped.
  const cleared = await client.categories.update({
    id: "cat_1",
    imageUrl: "",
    descriptionHtml: "",
  });
  // undefined keeps: the fields are not sent at all.
  await client.categories.update({ id: "cat_1", name: "Books" });
  await client.categories.update({
    id: "cat_1",
    imageUrl: "https://cdn.example/new.png",
    descriptionHtml: "<h2>Books</h2>",
  });

  assert.equal(listed.categories[0].imageUrl, "https://cdn.example/ebooks.png");
  assert.equal(listed.categories[0].descriptionHtml, "<p>Digital books</p>");
  assert.equal(created.category.imageUrl, "https://cdn.example/ebooks.png");
  assert.equal(cleared.category.imageUrl, "");
  assert.equal(cleared.category.descriptionHtml, "");

  assert.equal(calls.length, 5);
  assert.deepEqual(calls[1].body, {
    name: "Ebooks",
    imageUrl: "https://cdn.example/ebooks.png",
    descriptionHtml: "<p>Digital books</p>",
  });
  assert.deepEqual(calls[2].body, { id: "cat_1", imageUrl: "", descriptionHtml: "" });
  assert.deepEqual(calls[3].body, { id: "cat_1", name: "Books" });
  assert.equal("imageUrl" in calls[3].body, false);
  assert.equal("descriptionHtml" in calls[3].body, false);
  assert.deepEqual(calls[4].body, {
    id: "cat_1",
    imageUrl: "https://cdn.example/new.png",
    descriptionHtml: "<h2>Books</h2>",
  });
});

test("API v1 category image and description errors expose the offending field", async () => {
  for (const field of ["image_url", "description_html"]) {
    const { fetch } = makeClientRecorder(() =>
      json(
        {
          code: "invalid_argument",
          message: "[invalid_request] " + field + " is not valid.",
          details: [
            {
              type: "bitsnap.v1.ErrorInfo",
              debug: { reason: "invalid_request", metadata: { field } },
            },
          ],
        },
        { status: 400, headers: { "Content-Type": "application/json", "X-Request-ID": "req-" + field } }
      )
    );
    const client = createBitsnapClient({ apiKey: "bs_test_abc", fetch });
    const request =
      field === "image_url"
        ? { name: "X", imageUrl: "http://insecure.example/a.png" }
        : { name: "X", descriptionHtml: "<p>" + "a".repeat(20001) + "</p>" };

    await assert.rejects(
      () => client.categories.create(request),
      (err) => {
        assert.ok(err instanceof BitsnapApiError);
        assert.equal(err.status, 400);
        assert.equal(err.reason, "invalid_request");
        assert.equal(err.metadata.field, field);
        assert.equal(err.requestId, "req-" + field);
        return true;
      }
    );
  }
});

test("BitsnapBackend.getCategories passes locale & group options and parses group + metadata", async () => {
  await withFetch(
    [
      [
        "/api/integrations/proj_1/public-commerce/categories",
        () =>
          json({
            items: [
              {
                id: "cat_1",
                slug: "kowalski-studio",
                name: "Kowalski Studio EN",
                description: "Warsaw design studio",
                imageUrl: "https://cdn.example.com/hero.jpg",
                descriptionHtml: "<p>Warsaw design studio</p>",
                group: { id: "catgrp_1", slug: "projektanci", name: "Designers" },
                metadata: [
                  { key: "displayNameImage", type: "image", value: "https://cdn.example.com/wordmark.svg" },
                  {
                    key: "socials",
                    type: "links",
                    value: [{ platform: "instagram", url: "https://instagram.com/kowalski" }],
                  },
                ],
                defaultSort: "newest",
                productCount: 4,
              },
            ],
          }),
      ],
    ],
    async (calls) => {
      const res = await BitsnapBackend.getCategories("proj_1", {
        group: "projektanci",
        locale: "en",
      });
      const parsedUrl = new URL(calls[0].url);
      assert.equal(parsedUrl.searchParams.get("group"), "projektanci");
      assert.equal(parsedUrl.searchParams.get("locale"), "en");
      assert.equal(res.items.length, 1);
      assert.deepEqual(res.items[0].group, {
        id: "catgrp_1",
        slug: "projektanci",
        name: "Designers",
      });
      assert.equal(res.items[0].metadata.length, 2);
    }
  );
});

test("BitsnapBackend.getProducts sends group[<slug>] AND filters and locale", async () => {
  await withFetch(
    [
      [
        "/public-commerce/product-list",
        () =>
          json({
            items: [
              {
                id: "prodv2_1",
                name: "Bluza Kowalski",
                price: 29900,
                currency: "PLN",
                categories: [
                  { id: "cat_1", slug: "bluzy", name: "Hoodies" },
                  {
                    id: "cat_2",
                    slug: "kowalski-studio",
                    name: "Kowalski Studio",
                    group: { id: "catgrp_1", slug: "projektanci", name: "Designers" },
                  },
                ],
              },
            ],
            totalCount: 1,
          }),
      ],
      [
        "/public-commerce/products",
        () =>
          json({
            success: true,
            result: [
              {
                id: "prodv2_1",
                name: "Bluza Kowalski",
                price: 29900,
                currency: "PLN",
                image_url: "",
                images: [],
                categories: [
                  { id: "cat_1", slug: "bluzy", name: "Hoodies" },
                  {
                    id: "cat_2",
                    slug: "kowalski-studio",
                    name: "Kowalski Studio",
                    group: { id: "catgrp_1", slug: "projektanci", name: "Designers" },
                  },
                ],
              },
            ],
          }),
      ],
    ],
    async (calls) => {
      const res = await BitsnapBackend.getProducts("proj_1", 10, 0, undefined, {
        category: "bluzy",
        categoryGroups: { projektanci: ["kowalski-studio", "maja-nowak"] },
        locale: "en",
      });
      const listUrl = new URL(calls[0].url);
      assert.equal(listUrl.searchParams.get("category"), "bluzy");
      assert.equal(listUrl.searchParams.get("group[projektanci]"), "kowalski-studio,maja-nowak");
      assert.equal(listUrl.searchParams.get("locale"), "en");
      const productsUrl = new URL(calls[1].url);
      assert.equal(productsUrl.searchParams.get("locale"), "en");
      assert.equal(res.data.result[0].categories[1].group.slug, "projektanci");
    }
  );
});

test("API v1 client.categories group & translation RPCs route to CategoriesService", async () => {
  const { calls, fetch } = makeClientRecorder((call) => {
    const url = call.url;
    if (url.endsWith("/ListCategoryGroups")) return json({ groups: [] });
    if (url.endsWith("/CreateCategoryGroup")) {
      return json({ group: { id: "catgrp_1", name: "Projektanci", slug: "projektanci", position: 0, visibleOnStorefront: true, categoryCount: 0 } });
    }
    if (url.endsWith("/UpdateCategoryGroup")) {
      return json({ group: { id: "catgrp_1", name: "Twórcy", slug: "projektanci", position: 0, visibleOnStorefront: true, categoryCount: 0 } });
    }
    if (url.endsWith("/DeleteCategoryGroup")) return json({});
    if (url.endsWith("/ListCategoryTranslations")) return json({ translations: [] });
    if (url.endsWith("/UpsertCategoryTranslation")) {
      return json({ translation: { categoryId: "cat_1", locale: "en-US", name: "Designers EN", description: "", descriptionHtml: "" } });
    }
    if (url.endsWith("/DeleteCategoryTranslation")) return json({});
    return json({});
  });
  const client = createBitsnapClient({ apiKey: "bs_test_abc", fetch });

  await client.categories.listGroups({});
  await client.categories.createGroup({
    name: "Projektanci",
    localizedNames: { "en-US": "Designers" },
    metadataSchema: [{ key: "displayNameImage", type: "image" }],
  });
  await client.categories.updateGroup({ id: "catgrp_1", name: "Twórcy" });
  await client.categories.deleteGroup({ id: "catgrp_1" });
  await client.categories.listTranslations({ categoryId: "cat_1" });
  await client.categories.upsertTranslation({
    categoryId: "cat_1",
    locale: "en-US",
    name: "Designers EN",
    metadataOverrides: { city: "Warsaw" },
  });
  await client.categories.deleteTranslation({ categoryId: "cat_1", locale: "en-US" });

  assert.deepEqual(
    calls.map((c) => new URL(c.url).pathname),
    [
      "/api/v1/bitsnap.v1.CategoriesService/ListCategoryGroups",
      "/api/v1/bitsnap.v1.CategoriesService/CreateCategoryGroup",
      "/api/v1/bitsnap.v1.CategoriesService/UpdateCategoryGroup",
      "/api/v1/bitsnap.v1.CategoriesService/DeleteCategoryGroup",
      "/api/v1/bitsnap.v1.CategoriesService/ListCategoryTranslations",
      "/api/v1/bitsnap.v1.CategoriesService/UpsertCategoryTranslation",
      "/api/v1/bitsnap.v1.CategoriesService/DeleteCategoryTranslation",
    ]
  );
});
