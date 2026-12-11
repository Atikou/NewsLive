import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { isPublishedAfter } from "../src/crawler.js";

test("即时推送只接收上次成功抓取之后发布的事件", () => {
  const cutoff = new Date("2026-08-03T01:00:00.000Z");

  assert.equal(
    isPublishedAfter({ pubDate: "2026-08-03T01:00:01.000Z" }, cutoff),
    true
  );
  assert.equal(
    isPublishedAfter({ pubDate: "2026-08-03T01:00:00.000Z" }, cutoff),
    false
  );
  assert.equal(
    isPublishedAfter({ pubDate: "2026-08-03T00:59:59.000Z" }, cutoff),
    false
  );
  assert.equal(isPublishedAfter({ pubDate: "not-a-date" }, cutoff), false);
});

test("超出每轮上限的标题脱离来源后继续补译，跨日也能补到归档", async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), "newslive-crawler-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const crawlerUrl = new URL("../src/crawler.js", import.meta.url).href;
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { readFile, writeFile } from "node:fs/promises";
    import { mock } from "node:test";
    import { NewsCrawler } from ${JSON.stringify(crawlerUrl)};

    await writeFile("setting.yaml", JSON.stringify({
      news_retention: { cleanup_interval_days: 1, archive_on_cleanup: true },
      ai_translation: { enabled: true, mymemory_enabled: true, max_items_per_run: 1 },
      push: { enabled: false }, rankings: { enabled: false }
    }));
    await writeFile("sources.yaml", JSON.stringify({
      sources: [{ type: "json_items", url: "https://feed.example/news", language: "en" }]
    }));

    const titles = ["Ocean currents change", "New satellite reaches orbit",
      "Court dismisses appeal", "Harvest sets record"];
    const translations = ["洋流发生变化", "新卫星进入轨道", "法院驳回上诉", "收成创新纪录"];
    let feed = titles.map((title, i) => ({
      title, url: "https://feed.example/news/" + i, pubDate: "2026-12-11T00:00:00Z"
    }));
    const calls = [];
    const myMemoryCalls = [];
    globalThis.fetch = async (input) => {
      const url = new URL(input);
      if (url.hostname === "feed.example") return Response.json(feed);
      const title = url.searchParams.get("q");
      if (url.hostname === "api.mymemory.translated.net") {
        myMemoryCalls.push(title);
        return Response.json({ responseStatus: 200, responseData: { translatedText: translations[titles.indexOf(title)] } });
      }
      assert.equal(url.hostname, "translate.googleapis.com");
      calls.push(title);
      if (title === titles[3]) return new Response(null, { status: 429 });
      return Response.json([[[translations[titles.indexOf(title)]]]]);
    };

    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-11T01:00:00Z") });
    async function run(date) {
      mock.timers.setTime(Date.parse(date));
      const crawler = new NewsCrawler();
      const result = await crawler.run();
      assert.equal(result.translated, 1, JSON.stringify(result));
      return { result, items: crawler.getState().items };
    }

    const first = await run("2026-12-11T01:00:00Z");
    assert.equal(first.items.length, 4);
    assert.equal(first.items.filter((item) => item.titleZh).length, 1);
    feed = [];
    const second = await run("2026-12-11T02:00:00Z");
    assert.equal(second.result.newEvents, 0);
    assert.equal(second.items.filter((item) => item.titleZh).length, 2);

    const readArchive = async () => JSON.parse(await readFile("data/news-archive.json", "utf8")).items;
    const third = await run("2026-12-12T01:00:00Z");
    assert.equal(third.items.length, 0);
    const archive = await readArchive();
    assert.equal(archive.length, 4);
    assert.equal(archive.filter((item) => item.titleZh).length, 3);

    await run("2026-12-12T02:00:00Z");
    const completed = await readArchive();
    assert.equal(completed.length, 4);
    assert.deepEqual(completed.map((item) => item.titleZh), translations);
    assert.equal(completed[3].title, titles[3]);
    assert.equal(completed[3].language, "en");
    assert.deepEqual(calls, titles);
    assert.deepEqual(myMemoryCalls, [titles[3]]);
  `], { cwd, env: { ...process.env, NEWS_TIMEZONE: "Asia/Shanghai", TRANSLATION_PROVIDER: "google" } });
});
