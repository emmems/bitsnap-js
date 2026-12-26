const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { existsSync, readFileSync, readdirSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const search = require("../dist/search.js");
const { BitsnapModels } = require("../dist/models.js");
const pkg = require("../package.json");

const { createShopSearchClient, resolveSearchUrl, searchShop, trackSearchClick, BitsnapApiError } = search;

// The JSON examples of the API contract (instapay docs/shop-search-api.md), copied verbatim.
const fixtures = path.join(__dirname, "fixtures/shop-search");
const fixture = (name) => JSON.parse(readFileSync(path.join(fixtures, `${name}.json`), "utf8"));
const cardNames = readdirSync(fixtures)
  .filter((file) => file.startsWith("answer-card-"))
  .map((file) => file.replace(".json", ""));

const root = path.join(__dirname, "..");
const client = `bitsnap-js@${pkg.version}`;
const reply = (body, status = 200, headers = {}) =>
  new Response(typeof body === "string" || body === null ? body : JSON.stringify(body), { status, headers });

/** A fetch that records its calls and answers with `respond()`. */
function fakeFetch(respond = () => reply(fixture("response"))) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init, headers: new Headers(init?.headers) });
    return respond();
  };
  return { calls, fetch };
}

/** The parsed query of one search, without the client identification. */
async function queryOf(params) {
  const { calls, fetch } = fakeFetch();
  await searchShop({ projectId: "p", ...params }, { fetch });
  const query = new URL(calls[0].url).searchParams;
  query.delete("bs_client");
  return Object.fromEntries(query);
}

const searchAnswer = (body) => searchShop({ projectId: "p", q: "x" }, { fetch: fakeFetch(() => reply(body)).fetch });

test("the examples of the contract parse without losing anything", async () => {
  const response = fixture("response");
  assert.deepEqual(BitsnapModels.ShopSearchResponseSchema.parse(response), response);
  assert.deepEqual(await searchAnswer(response), response);

  assert.deepEqual(cardNames, [
    "answer-card-contact",
    "answer-card-delivery",
    "answer-card-legal",
    "answer-card-returns",
  ]);
  const cards = cardNames.map(fixture);
  for (const card of cards) assert.deepEqual(BitsnapModels.AnswerCardSchema.parse(card), card);
  assert.deepEqual((await searchAnswer({ ...response, answerCards: cards })).answerCards, cards);

  const own = [{ title: "Wpis", snippet: "", url: "https://a.example/", imageUrl: null }];
  assert.deepEqual((await searchAnswer({ ...response, ownResults: own })).ownResults, own);
});

test("BitsnapModels has a schema for every part of the answer", () => {
  const { products, categories, pages } = fixture("response");
  for (const product of products) assert.deepEqual(BitsnapModels.ShopSearchProductSchema.parse(product), product);
  assert.deepEqual(BitsnapModels.ShopSearchPriceSchema.parse(products[0].price), products[0].price);
  assert.deepEqual(BitsnapModels.ShopSearchCategorySchema.parse(categories[0]), categories[0]);
  for (const page of pages) assert.deepEqual(BitsnapModels.ShopSearchPageSchema.parse(page), page);
  assert.ok(BitsnapModels.ShopSearchOwnResultSchema);
});

test("unknown keys are ignored at every level", async () => {
  const response = fixture("response");
  const future = structuredClone(response);
  future.newKey = { a: 1 };
  future.answerCards[0].newKey = 1;
  future.answerCards[0].complaints.newKey = 1;
  future.products[0].newKey = 1;
  future.products[0].price.newKey = 1;
  future.categories[0].newKey = 1;
  future.pages[0].newKey = 1;
  assert.deepEqual(await searchAnswer(future), response);
});

test("a page of an unknown kind is kept", async () => {
  const response = fixture("response");
  const page = { kind: "blog_post", title: "Wpis", snippet: "", url: "/blog/wpis" };
  response.pages.unshift(page);
  assert.deepEqual((await searchAnswer(response)).pages, response.pages);
});

test("a category and a page without a Bitsnap address are kept", async () => {
  const response = fixture("response");
  response.categories[0].url = null;
  response.pages[0].url = null;
  assert.deepEqual(await searchAnswer(response), response);
});

test("an unknown answer card and malformed items are left out, the rest stays", async () => {
  const response = fixture("response");
  const broken = structuredClone(response);
  broken.answerCards.unshift({ type: "opening_hours", days: [] }, null);
  broken.answerCards.push({ type: "legal", termsUrl: 5 });
  broken.products.splice(1, 0, { ...response.products[0], price: "49 zł" }, { ...response.products[0], kind: "bundle" });
  broken.categories.unshift("kubki");
  broken.pages.push({ kind: "faq" });
  broken.ownResults.push({ title: "no url" });
  assert.deepEqual(await searchAnswer(broken), response);
});

test("a 200 that is not a search answer rejects with a clear error", async () => {
  const response = fixture("response");
  const { products: _products, ...withoutProducts } = response;
  const notAnswers = [
    "<!doctype html><title>Kubkarnia</title>",
    "",
    "null",
    {},
    [],
    { error: "not_found" },
    { ...response, products: {} },
    { ...response, totalCount: "5" },
    withoutProducts,
  ];
  for (const body of notAnswers) {
    await assert.rejects(searchAnswer(body), (error) => {
      assert.match(error.message, /did not send a search answer/);
      assert.ok(!(error instanceof BitsnapApiError));
      return true;
    });
  }
});

test("every parameter reaches the query, and only the given ones", async () => {
  assert.deepEqual(await queryOf({ q: "kubek & łyżka" }), { q: "kubek & łyżka" });
  assert.deepEqual(await queryOf({ q: "" }), { q: "" });
  assert.deepEqual(
    await queryOf({
      q: "kubek",
      locale: "en-US",
      kinds: ["product", "category"],
      answerCards: false,
      category: ["kubki", "misy"],
      sort: "price_asc",
      inStockOnly: true,
      limit: 48,
      offset: 0,
    }),
    {
      q: "kubek",
      locale: "en-US",
      kinds: "product,category",
      answerCards: "0",
      category: "kubki,misy",
      sort: "price_asc",
      inStockOnly: "1",
      limit: "48",
      offset: "0",
    },
  );
  assert.deepEqual(
    await queryOf({ q: "a", kinds: "product", category: "kubki", answerCards: true, inStockOnly: false }),
    { q: "a", kinds: "product", category: "kubki", answerCards: "1", inStockOnly: "0" },
  );
  assert.deepEqual(await queryOf({ q: "a", kinds: [], category: [], locale: undefined, limit: undefined }), { q: "a" });
});

test("searchShop calls bitsnap.pl without cookies and without a preflight", async () => {
  const { calls, fetch } = fakeFetch();
  await searchShop({ projectId: "a/b ?", q: "kubek" }, { fetch });
  const [{ url, init, headers }] = calls;
  assert.equal(
    url,
    `https://bitsnap.pl/api/integrations/a%2Fb%20%3F/public-commerce/search?q=kubek&bs_client=${encodeURIComponent(client)}`,
  );
  assert.equal(new URL(url).searchParams.get("bs_client"), client);
  assert.equal(init.method ?? "GET", "GET");
  assert.equal(init.credentials, "omit");
  assert.ok(init.signal);
  // Any header here, X-Bitsnap-Client above all, would make each new URL cost an OPTIONS request.
  assert.deepEqual([...headers], []);
});

test("host: trailing slashes are stripped and an empty one gives a relative URL", async () => {
  for (const [host, start] of [
    ["https://demo.example//", "https://demo.example/api/"],
    ["", "/api/"],
    ["/", "/api/"],
  ]) {
    const { calls, fetch } = fakeFetch();
    await searchShop({ projectId: "p", q: "x" }, { host, fetch });
    await trackSearchClick({ projectId: "p", q: "x", position: 0, resultKind: "faq" }, { host, fetch });
    assert.ok(calls[0].url.startsWith(`${start}integrations/p/public-commerce/search?`), calls[0].url);
    assert.equal(calls[1].url, `${start}integrations/p/public-commerce/search-click`);
  }
});

test("a missing projectId is a clear error, not a request", async () => {
  const { calls, fetch } = fakeFetch();
  for (const projectId of [undefined, ""]) {
    await assert.rejects(searchShop({ projectId, q: "x" }, { fetch }), /projectId is required/);
    await trackSearchClick({ projectId, q: "x", position: 0, resultKind: "faq" }, { fetch });
  }
  assert.equal(calls.length, 0);
});

test("trackSearchClick sends the documented body, with keepalive, at once", async () => {
  const { calls, fetch } = fakeFetch(() => reply(null, 204));
  const done = trackSearchClick({ projectId: "p 1", q: " kubek ", position: 0, resultKind: "product" }, { fetch });
  assert.equal(calls.length, 1, "sent before the caller goes on, the page may be closing");
  assert.equal(await done, undefined);
  const [{ url, init, headers }] = calls;
  assert.equal(url, "https://bitsnap.pl/api/integrations/p%201/public-commerce/search-click");
  assert.equal(init.method, "POST");
  assert.equal(init.credentials, "omit");
  assert.equal(init.keepalive, true);
  assert.equal(headers.get("content-type"), "application/json");
  assert.equal(headers.get("x-bitsnap-client"), client);
  assert.deepEqual(JSON.parse(init.body), fixture("click"));
});

test("trackSearchClick sends nothing for an empty query and cuts a long one", async () => {
  const { calls, fetch } = fakeFetch(() => reply(null, 204));
  await trackSearchClick({ projectId: "p", q: "", position: 0, resultKind: "faq" }, { fetch });
  await trackSearchClick({ projectId: "p", q: "  ", position: 0, resultKind: "faq" }, { fetch });
  assert.equal(calls.length, 0);
  await trackSearchClick({ projectId: "p", q: "x".repeat(501), position: 0, resultKind: "faq" }, { fetch });
  assert.equal(JSON.parse(calls[0].init.body).q, "x".repeat(500));
});

test("trackSearchClick never throws and never rejects", async () => {
  const click = { projectId: "p", q: "x", position: 0, resultKind: "faq" };
  const hang = () => new Promise(() => {});
  const failures = {
    "network error": [click, { fetch: () => Promise.reject(new TypeError("Failed to fetch")) }],
    "fetch throws": [click, { fetch: () => { throw new Error("blocked"); } }],
    "fetch returns nothing": [click, { fetch: () => undefined }],
    "fetch is not a function": [click, { fetch: 5 }],
    timeout: [click, { fetch: hang, timeoutMs: 5 }],
    "aborted signal": [click, { fetch: hang, signal: AbortSignal.abort() }],
    "no arguments": [],
    "null arguments": [null, null],
    "null options": [click, null],
    "q is not a string": [{ ...click, q: 5 }, { fetch: hang }],
    "no project": [{ ...click, projectId: undefined }, { fetch: hang }],
    "project id that cannot be encoded": [{ ...click, projectId: "\ud800" }, { fetch: hang }],
    "body that cannot be encoded": [{ ...click, position: 1n }, { fetch: hang }],
  };
  for (const status of [400, 404, 429, 500, 503]) {
    failures[`status ${status}`] = [click, { fetch: fakeFetch(() => reply("<html>", status)).fetch }];
  }
  for (const [name, args] of Object.entries(failures)) {
    assert.equal(await trackSearchClick(...args), undefined, name);
  }

  const original = globalThis.fetch;
  try {
    globalThis.fetch = undefined;
    await trackSearchClick(click);
  } finally {
    globalThis.fetch = original;
  }

  const bound = createShopSearchClient({ projectId: "p", fetch: hang });
  await bound.trackClick();
  await bound.trackClick(null, null);
});

test("the global fetch is looked up at call time and never called as a method", async () => {
  const original = globalThis.fetch;
  const seen = [];
  // A browser's fetch throws "Illegal invocation" for any other `this`.
  const strictFetch = async function (url) {
    if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
    seen.push(url);
    return reply(fixture("response"));
  };
  const bound = createShopSearchClient({ projectId: "p" });
  try {
    globalThis.fetch = strictFetch;
    await bound.search({ q: "x" });
    await bound.trackClick({ q: "x", position: 0, resultKind: "faq" });
    await searchShop({ projectId: "p", q: "x" }, { fetch: strictFetch });
    await createShopSearchClient({ projectId: "p", fetch: strictFetch }).search({ q: "x" });
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(seen.length, 4);
});

test("createShopSearchClient binds the project and the options", async () => {
  const { calls, fetch } = fakeFetch();
  const bound = createShopSearchClient({ projectId: "p", host: "https://demo.example/", fetch });
  assert.deepEqual(await bound.search({ q: "x", limit: 5 }), fixture("response"));
  await bound.trackClick({ q: "x", position: 2, resultKind: "category" });
  assert.match(calls[0].url, /^https:\/\/demo\.example\/api\/integrations\/p\/public-commerce\/search\?q=x&limit=5&/);
  assert.equal(calls[1].url, "https://demo.example/api/integrations/p/public-commerce/search-click");
  assert.deepEqual(JSON.parse(calls[1].init.body), { q: "x", position: 2, result_kind: "category" });
  await assert.rejects(bound.search({ q: "x" }, { signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.equal(calls.length, 2);

  const slow = createShopSearchClient({ projectId: "p", timeoutMs: 5, fetch: () => new Promise(() => {}) });
  await assert.rejects(slow.search({ q: "x" }), { name: "TimeoutError" });
});

test("a timeout covers the connection and the body, and aborts the request", async () => {
  let signal;
  const stalledBody = async (_url, init) => {
    signal = init.signal;
    return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("{")) }));
  };
  const stalledConnection = (_url, init) => {
    signal = init.signal;
    return new Promise(() => {});
  };
  for (const fetch of [stalledBody, stalledConnection]) {
    await assert.rejects(searchShop({ projectId: "p", q: "x" }, { fetch, timeoutMs: 10 }), (error) => {
      assert.equal(error.name, "TimeoutError");
      assert.match(error.message, /timed out after 10 ms/);
      return true;
    });
    assert.equal(signal.aborted, true);
  }
});

test("a timeout longer than a timer can hold does not fire at once", async () => {
  const slow = () => new Promise((resolve) => setTimeout(() => resolve(reply(fixture("response"))), 20));
  for (const timeoutMs of [Infinity, 3e9]) {
    assert.deepEqual(await searchShop({ projectId: "p", q: "x" }, { fetch: slow, timeoutMs }), fixture("response"));
  }
});

test("the caller's abort rejects with its own reason, not as a timeout", async () => {
  const hang = () => new Promise(() => {});
  const controller = new AbortController();
  const pending = searchShop({ projectId: "p", q: "x" }, { fetch: hang, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error) => error === controller.signal.reason && error.name === "AbortError");

  const reason = new Error("typed on");
  const withReason = new AbortController();
  const other = searchShop({ projectId: "p", q: "x" }, { fetch: hang, signal: withReason.signal });
  withReason.abort(reason);
  await assert.rejects(other, (error) => error === reason);

  const { calls, fetch } = fakeFetch();
  await assert.rejects(searchShop({ projectId: "p", q: "x" }, { fetch, signal: AbortSignal.abort(reason) }), (e) => e === reason);
  assert.equal(calls.length, 0);
});

test("a finished search leaves no listener on the caller's signal", async () => {
  const { signal } = new AbortController();
  let listeners = 0;
  const { addEventListener, removeEventListener } = signal;
  signal.addEventListener = (...args) => (listeners++, addEventListener.apply(signal, args));
  signal.removeEventListener = (...args) => (listeners--, removeEventListener.apply(signal, args));
  await searchShop({ projectId: "p", q: "x" }, { fetch: fakeFetch().fetch, signal });
  await searchShop({ projectId: "p", q: "x" }, { fetch: fakeFetch(() => reply("", 500)).fetch, signal }).catch(() => {});
  assert.equal(listeners, 0);
});

test("a non-2xx answer throws BitsnapApiError with its status", async () => {
  const failure = async (body, status, headers) => {
    const { fetch } = fakeFetch(() => reply(body, status, headers));
    try {
      await searchShop({ projectId: "p", q: "x" }, { fetch });
    } catch (error) {
      assert.ok(error instanceof BitsnapApiError);
      assert.ok(error instanceof require("../dist/errors.js").BitsnapApiError);
      assert.equal(error.status, status);
      return error;
    }
    assert.fail("did not reject");
  };

  const invalid = await failure(fixture("error"), 400, { "X-Request-ID": "req-1" });
  assert.equal(invalid.reason, "invalid_kinds");
  assert.equal(invalid.requestId, "req-1");
  assert.equal((await failure({ error: "not_found" }, 404)).reason, "not_found");

  assert.equal((await failure({ error: "rate_limited" }, 429, { "Retry-After": "7" })).retryAfter, 7);
  assert.equal((await failure({ error: "rate_limited" }, 429)).retryAfter, undefined);

  const paused = await failure({ error: "shop_paused" }, 503);
  assert.equal(paused.reason, "shop_paused");
  assert.equal(paused.retryAfter, undefined);

  const maintenance = { error: "MAINTENANCE", message: "Bitsnap is under maintenance.", retryAfter: 120 };
  const hidden = await failure(maintenance, 503);
  assert.equal(hidden.retryAfter, 120);
  assert.equal(hidden.reason, undefined);
  assert.deepEqual(hidden.body, maintenance);
  assert.equal((await failure(maintenance, 503, { "Retry-After": "60" })).retryAfter, 60);

  assert.equal((await failure("<html>Bad gateway</html>", 502)).body, "<html>Bad gateway</html>");
  await failure("", 504);
  await failure("null", 500);
});

test("resolveSearchUrl follows the link rule of the contract", () => {
  const base = "https://kubkarnia.bitsnap.site";
  assert.equal(resolveSearchUrl("/p/kubek-gliniany", base), "https://kubkarnia.bitsnap.site/p/kubek-gliniany");
  assert.equal(resolveSearchUrl("/?category=kubki", base), "https://kubkarnia.bitsnap.site/?category=kubki");
  assert.equal(resolveSearchUrl("https://firma.example/regulamin", base), "https://firma.example/regulamin");
  for (const url of [null, undefined, "", "https://", "http://[", "javascript:alert(1)", " JAVA\nscript:alert(1)", "data:text/html,x"]) {
    assert.equal(resolveSearchUrl(url, base), null, String(url));
  }
  assert.equal(resolveSearchUrl("/p/x", "not a url"), null);
  assert.equal(resolveSearchUrl("/p/x", undefined), null);
});

test("the package root exports the same operations", () => {
  const main = require("../dist/index.js");
  for (const name of ["createShopSearchClient", "resolveSearchUrl", "searchShop", "trackSearchClick"]) {
    assert.equal(typeof main[name], "function", name);
  }
});

test("bitsnap-js/search resolves for import, require and types", () => {
  const dist = (file) => path.join(root, "dist", file);
  assert.equal(require.resolve("bitsnap-js/search"), dist("search.js"));
  const imported = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'const m = await import("bitsnap-js/search"); console.log(import.meta.resolve("bitsnap-js/search"), Object.keys(m).join())',
    ],
    { cwd: root, encoding: "utf8" },
  );
  const [url, names] = imported.trim().split(" ");
  assert.equal(url, require("node:url").pathToFileURL(dist("search.mjs")).href);
  assert.deepEqual(names.split(","), Object.keys(search).sort());
  assert.ok(existsSync(path.join(root, pkg.exports["./search"].types)));
  assert.deepEqual(pkg.typesVersions["*"].search, [pkg.exports["./search"].types]);
});

test("the published types of BitsnapModels and bitsnap-js/search are the same and real", () => {
  const ts = require("typescript");
  const program = ts.createProgram([path.join(__dirname, "search.types.ts")], {
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    types: [],
  });
  const messages = ts
    .getPreEmitDiagnostics(program)
    .map((d) => `${d.start}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
  assert.deepEqual(messages, []);
  assert.doesNotMatch(
    readFileSync(path.join(root, "dist/models.d.ts"), "utf8"),
    /type ((?:ShopSearch|AnswerCard)\w*) = \1;/,
  );
});

test("the browser bundle of bitsnap-js/search has no Node code and runs without Node globals", async () => {
  // esbuild is a dependency of tsup, so it is resolved from there.
  const esbuild = createRequire(require.resolve("tsup"))("esbuild");
  const { errors, metafile, outputFiles } = await esbuild.build({
    entryPoints: [path.join(root, "dist/search.mjs")],
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "search",
    metafile: true,
    write: false,
    logLevel: "silent",
  });
  assert.deepEqual(errors, []);

  const inputs = Object.keys(metafile.inputs);
  const imports = Object.values(metafile.inputs).flatMap((input) => input.imports.map((entry) => entry.path));
  assert.ok(inputs.some((input) => input.includes("/zod/")), "dependencies are bundled");
  for (const name of [...inputs, ...imports]) {
    assert.doesNotMatch(name, /@connectrpc|@bufbuild|^node:|\(disabled\)/, name);
  }

  const { calls, fetch } = fakeFetch();
  const context = vm.createContext({
    AbortController,
    DOMException,
    URL,
    URLSearchParams,
    clearTimeout,
    fetch,
    setTimeout,
  });
  vm.runInContext(outputFiles[0].text, context);
  assert.equal(vm.runInContext("typeof process + typeof Buffer + typeof require", context), "undefined".repeat(3));
  const answer = await vm.runInContext(
    'search.createShopSearchClient({ projectId: "p", host: "" }).search({ q: "kubek" })',
    context,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(answer)), fixture("response"));
  assert.match(calls[0].url, /^\/api\/integrations\/p\/public-commerce\/search\?q=kubek&/);
});
