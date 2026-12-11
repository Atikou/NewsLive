import assert from "node:assert/strict";
import test from "node:test";
import { crawlAllSources } from "../src/sources.js";

function installFetchMock(t, handler) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = handler;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
}

function makeSource(overrides = {}) {
  return {
    id: "source",
    name: "测试来源",
    type: "rss",
    url: "https://example.test/feed",
    minTitleLength: 2,
    maxItems: 20,
    headers: {},
    ...overrides
  };
}

test("来源只有在返回可用发布时间时才标记为正常", async (t) => {
  installFetchMock(t, async (url) => {
    if (url === "https://example.test/feed") {
      return new Response(
        `<?xml version="1.0"?><rss><channel><item><title>带时间新闻</title><link>https://example.test/news</link><pubDate>Mon, 03 Aug 2026 01:00:00 GMT</pubDate></item></channel></rss>`,
        { status: 200 }
      );
    }
    return new Response(
      `<html><body><a href="/news">没有发布时间的新闻链接</a></body></html>`,
      { status: 200 }
    );
  });

  const { sourceResults } = await crawlAllSources({
    sources: [
      makeSource(),
      makeSource({
        id: "html-source",
        name: "网页来源",
        type: "html_links",
        url: "https://example.test/page",
        linkSelector: "a"
      })
    ],
    requestTimeoutMs: 1_000
  });

  assert.deepEqual(
    sourceResults.map(({ status, itemCount, usableItemCount }) => ({
      status,
      itemCount,
      usableItemCount
    })),
    [
      { status: "success", itemCount: 1, usableItemCount: 1 },
      { status: "other", itemCount: 1, usableItemCount: 0 }
    ]
  );
  assert.match(sourceResults[1].errorMessage, /缺少可用发布时间/);
});

test("短暂网络失败会自动重试一次", async (t) => {
  let requestCount = 0;
  installFetchMock(t, async () => {
    requestCount += 1;
    if (requestCount === 1) throw new TypeError("fetch failed");
    return new Response(
      `<?xml version="1.0"?><rss><channel><item><title>重试成功新闻</title><link>https://example.test/retry</link><pubDate>Mon, 03 Aug 2026 01:00:00 GMT</pubDate></item></channel></rss>`,
      { status: 200 }
    );
  });

  const result = await crawlAllSources({
    sources: [makeSource()],
    requestTimeoutMs: 1_000
  });

  assert.equal(requestCount, 2);
  assert.equal(result.errors.length, 0);
  assert.equal(result.sourceResults[0].status, "success");
});

test("来源分类、地区和语言会进入新闻条目", async (t) => {
  installFetchMock(t, async () =>
    new Response(
      `<?xml version="1.0"?><rss><channel><item><title>国内财经新闻</title><link>https://example.test/finance</link><pubDate>Mon, 03 Aug 2026 01:00:00 GMT</pubDate></item></channel></rss>`,
      { status: 200 }
    )
  );
  const result = await crawlAllSources({
    sources: [makeSource({ category: "财经", region: "中国", language: "zh-CN" })],
    requestTimeoutMs: 1_000
  });
  assert.equal(result.items[0].category, "财经");
  assert.equal(result.items[0].region, "中国");
  assert.equal(result.items[0].language, "zh-CN");
  assert.equal(result.sourceResults[0].category, "财经");
});

test("公开 JSONP 列表按配置解析，并给北京时间加上时区", async (t) => {
  const payload = { data: { list: [
    { title: "带北京时间的报道", url: "https://example.test/one", focus_date: "2026-12-11 00:10:05" },
    { title: "带时区的报道", url: "https://example.test/two", focus_date: "2026-12-10T12:40:00Z" }
  ] } };
  installFetchMock(t, async (url) => new Response(
    `${url.endsWith("/unexpected") ? "other" : "news"}(${JSON.stringify(payload)});`
  ));
  const source = makeSource({
    type: "json_items", jsonpCallback: "news", itemsPath: "data.list", datePath: "focus_date",
    dateOffset: "+08:00", titlePaths: [], urlPaths: [], idPaths: [], datePaths: []
  });
  const { items, sourceResults } = await crawlAllSources({
    sources: [source, { ...source, id: "unexpected", url: "https://example.test/unexpected" }],
    requestTimeoutMs: 1_000
  });

  assert.equal(sourceResults[0].usableItemCount, 2);
  assert.equal(new Date(items[0].pubDate).toISOString(), "2026-12-10T16:10:05.000Z");
  assert.equal(items[1].pubDate, "2026-12-10T12:40:00Z");
  assert.equal(sourceResults[1].itemCount, 0);
  assert.match(sourceResults[1].errorMessage, /JSONP 回调格式不匹配/);
});
