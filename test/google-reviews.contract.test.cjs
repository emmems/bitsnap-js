const assert = require("node:assert/strict");
const test = require("node:test");
const { BitsnapBackend, BitsnapApiError } = require("../dist/backend.js");

const body = {
  googleReviews: {
    locationTitle: "Drugi Sort",
    mapsUri: "https://maps.google.com/?cid=1",
    averageRating: 4.8,
    totalReviewCount: 123,
    fetchedAt: "2026-12-14T08:00:00.000Z",
    reviews: [
      {
        reviewID: "abc",
        authorName: "Jan Kowalski",
        authorPhotoUrl: "https://lh3.googleusercontent.com/x",
        isAnonymous: false,
        starRating: 5,
        comment: "Super",
        createTime: "2026-12-01T10:00:00.000Z",
        updateTime: "2026-12-01T10:00:00.000Z",
        reply: { comment: "Dziękujemy!", updateTime: "2026-12-02T10:00:00.000Z" },
        futureField: "ignored",
      },
      {
        reviewID: "def",
        authorName: "",
        authorPhotoUrl: null,
        isAnonymous: true,
        starRating: 4,
        comment: "",
        createTime: "2026-11-01T10:00:00.000Z",
        updateTime: "2026-11-01T10:00:00.000Z",
        reply: null,
      },
    ],
  },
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
const json = (b, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

test("getGoogleReviews reads the public GET with limit, no API key, requestInit passed through", async () => {
  await withFetch(() => json(body), async (calls) => {
    const result = await BitsnapBackend.getGoogleReviews("proj 1", { limit: 6 }, { next: { revalidate: 300 } });
    const url = new URL(calls[0].url);
    assert.equal(url.pathname, "/api/integrations/proj%201/public-commerce/google-reviews");
    assert.deepEqual(Object.fromEntries(url.searchParams), { limit: "6" });
    assert.equal(calls[0].init.method, "GET");
    assert.deepEqual(calls[0].init.next, { revalidate: 300 });
    assert.equal(new Headers(calls[0].init.headers).get("authorization"), null);
    assert.equal(result.locationTitle, "Drugi Sort");
    assert.equal(result.totalReviewCount, 123);
    assert.equal(result.reviews[0].reply.comment, "Dziękujemy!");
    assert.equal("futureField" in result.reviews[0], false);
    assert.equal(result.reviews[1].isAnonymous, true);
    assert.equal(result.reviews[1].authorPhotoUrl, null);
    assert.equal(result.reviews[1].reply, null);
  });
});

test("getGoogleReviews without options sends no query", async () => {
  await withFetch(() => json(body), async (calls) => {
    await BitsnapBackend.getGoogleReviews("p");
    assert.equal(new URL(calls[0].url).search, "");
  });
});

test("getGoogleReviews resolves null when there is nothing to show", async () => {
  await withFetch(() => json({ googleReviews: null }), async () => {
    assert.equal(await BitsnapBackend.getGoogleReviews("p"), null);
  });
});

test("getGoogleReviews validates limit before any request", async () => {
  await withFetch(() => json(body), async (calls) => {
    for (const limit of [0, 51, 1.5, NaN, -1]) {
      await assert.rejects(BitsnapBackend.getGoogleReviews("p", { limit }), RangeError);
    }
    await BitsnapBackend.getGoogleReviews("p", { limit: 50 });
    await BitsnapBackend.getGoogleReviews("p", { limit: 1 });
    assert.equal(calls.length, 2);
  });
});

test("a refused request throws BitsnapApiError with the status", async () => {
  await withFetch(() => json({ error: "INVALID_INPUT" }, 400), async () => {
    await assert.rejects(BitsnapBackend.getGoogleReviews("p"), (e) => e instanceof BitsnapApiError && e.status === 400);
  });
});

test("non-https mapsUri and authorPhotoUrl become null", async () => {
  const bad = structuredClone(body);
  bad.googleReviews.mapsUri = "http://maps.google.com/?cid=1";
  bad.googleReviews.reviews[0].authorPhotoUrl = "javascript:alert(1)";
  bad.googleReviews.reviews[1].authorPhotoUrl = "http://lh3.googleusercontent.com/x";
  await withFetch(() => json(bad), async () => {
    const result = await BitsnapBackend.getGoogleReviews("p");
    assert.equal(result.mapsUri, null);
    assert.equal(result.reviews[0].authorPhotoUrl, null);
    assert.equal(result.reviews[1].authorPhotoUrl, null);
  });
});
