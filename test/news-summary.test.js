import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { collectSummaryNews, getNewsSummaryWindow } from "../src/news-summary.js";
import { renderNewsSummaryPage } from "../src/news-summary-page.js";

const timeZone = "Asia/Shanghai";

test("今日日报按项目时区截断，昨日日报覆盖午夜之间的完整日期", () => {
  const config = { range: "today", time: "08:07" };
  assert.equal(getNewsSummaryWindow(new Date("2026-12-11T00:06:00Z"), config, timeZone), null);
  const now = new Date("2026-12-11T00:43:00Z");
  const today = getNewsSummaryWindow(now, config, timeZone);
  assert.equal(today.start, "2026-12-11 00:00");
  assert.equal(today.end, "2026-12-11 08:07");
  const item = (id, pubDate) => ({ eventId: id, title: id, url: `https://news.example/${id}`, pubDate });
  const valid = item("eligible", "2026-12-11T00:06:59Z");
  const refreshed = { ...valid, titleZh: "译文" };
  const boundary = item("boundary", "2026-12-11T00:07:00Z");
  const old = item("yesterday", "2026-12-10T15:59:59Z");
  const newsDays = { days: { "2026-12-11": [refreshed, boundary] } };
  const archive = { items: [old, valid] };
  assert.deepEqual(collectSummaryNews(newsDays, archive, today), [refreshed]);
  const yesterday = getNewsSummaryWindow(now, { ...config, range: "yesterday" }, timeZone);
  assert.equal(yesterday.start, "2026-12-10 00:00");
  assert.equal(yesterday.end, "2026-12-11 00:00");
  assert.deepEqual(collectSummaryNews(newsDays, archive, yesterday), [old]);
  assert.throws(() => getNewsSummaryWindow(now, config, timeZone, "2026-02-30"), /有效的/);
});

test("用多篇正文写同一议题，剔除冲突和无证据引用并复用同一时段结果", async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), "newslive-summary-test-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const moduleUrl = new URL("../src/news-summary.js", import.meta.url).href;
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { mkdir, writeFile } from "node:fs/promises";
    import { runNewsSummary } from ${JSON.stringify(moduleUrl)};
    await mkdir("data");
    const base = { source: "测试新闻社", publishedAt: "2026-12-10T12:00:00Z" };
    const makeItem = (title, url) => ({ ...base, title, url, eventId: title });
    const items = [makeItem("有正文", "https://news.example/a"), makeItem("标题冲突", "https://news.example/b"),
      makeItem("重复报道", "https://other.example/c"), makeItem("无有效证据", "https://news.example/d"),
      makeItem("跳转到不允许的站点", "https://news.example/e"), makeItem("委员会预算", "https://news.example/f")];
    await writeFile("data/news-archive.json", JSON.stringify({ items }));
    await writeFile("topics.yaml", JSON.stringify({ topics: [
      { id: "budget", name: "公共预算", keywords: ["预算"], allowed_domains: ["news.example"] },
      { id: "disabled", name: "已停用", keywords: ["正文"], enabled: false }
    ] }));
    const settings = { timezone: "Asia/Shanghai", newsSummary: {
      enabled: true, range: "yesterday", time: "08:07", articleHosts: ["news.example"],
      model: "deepseek-flash", requestTimeoutSeconds: 5
    }, aiTranslation: { apiKey: "test-key", apiUrl: "https://model.example", provider: "google" } };
    const quote = "The vote was postponed until the council receives the revised plan.";
    const secondQuote = "The committee will publish the revised budget before its next meeting.";
    const usage = { prompt_tokens: 100, completion_tokens: 30 };
    let modelCalls = 0;
    const articleHosts = [];
    const directAgenda = /经济工作会议|房地产|养老金|企业账款/;
    globalThis.fetch = async (input, options) => {
      const url = new URL(input);
      if (url.hostname === "model.example") {
        const request = JSON.parse(options.body);
        assert.equal(request.model, "deepseek-flash");
        assert.equal(request.thinking.type, "disabled");
        modelCalls += 1;
        const prompt = request.messages[1].content;
        const task = modelCalls === 1 ? prompt.split("\\n[1,")[0] : JSON.parse(prompt).task.join("\\n");
        assert.doesNotMatch(task, directAgenda);
        if (modelCalls === 1) {
          assert.match(prompt, /公共预算/);
          assert.doesNotMatch(prompt, /已停用/);
          const candidates = prompt.split("\\n").filter((line) => line.startsWith("[")).map((line) => JSON.parse(line));
          assert.equal(candidates.length, items.length);
          assert.deepEqual(candidates[0][4], []);
          assert.deepEqual(candidates[5].slice(4, 6), [["budget"], ["预算"]]);
        }
        let data = { ids: [1, 2, 4, 5, 6], headlineIds: [3] };
        if (modelCalls === 2) data = {
          items: [{ id: 1, status: "supported", facts: [{ point: "议会推迟表决。", evidence: quote }] },
            { id: 2, status: "mismatch" },
            { id: 4, status: "supported", facts: [{ point: "模型新增的说法", evidence: "This claim is absent from the article." }] },
            { id: 6, status: "supported", facts: [{ point: "委员会将公开预算。", evidence: secondQuote }] }],
          duplicates: [[1, 3]]
        };
        if (modelCalls === 3) {
          const { verifiedReports, focusTopics } = JSON.parse(prompt);
          assert.deepEqual(verifiedReports.map(({ id }) => id), [1, 6]);
          assert.deepEqual(focusTopics.map(({ name }) => name), ["公共预算"]);
          assert.deepEqual(verifiedReports.map(({ tags, keywords }) => [tags, keywords]), [
            [[], []], [["公共预算"], ["预算"]]
          ]);
          data = { topics: [
            { title: "预算案推迟表决", paragraphs: ["议会推迟表决。", " ", "委员会将在下次会议前公开修订后的预算。"], sourceIds: [1, 6] },
            { title: "无证据议题", paragraphs: ["添加了没有证据的说法。"], sourceIds: [1, 4] }
          ] };
        }
        return Response.json({ choices: [{ message: { content: JSON.stringify(data) } }], usage });
      }
      articleHosts.push(url.hostname);
      assert.equal(options.redirect, "manual");
      if (url.pathname === "/e") return Response.redirect("https://other.example/e");
      const html = url.pathname === "/f"
        ? '<main><div itemprop="articleBody"><p>' + secondQuote + '</p></div></main>'
        : "<article><h1>Test</h1><p>" + quote.repeat(3) + "</p></article>";
      return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
    };
    const now = new Date("2026-12-11T01:00:00Z");
    const { status, report } = await runNewsSummary(settings, { now });
    assert.equal(status, "generated");
    assert.deepEqual(report.usage, { inputTokens: 300, outputTokens: 90, calls: 3 });
    assert.equal(report.bodiesRead, 4);
    assert.equal(report.discarded, 1);
    assert.equal(report.duplicates, 1);
    assert.deepEqual(articleHosts, Array(5).fill("news.example"));
    assert.equal(report.topics.length, 1);
    assert.deepEqual(report.topics[0].paragraphs, ["议会推迟表决。", "委员会将在下次会议前公开修订后的预算。"]);
    assert.deepEqual(report.topics[0].tags, ["公共预算"]);
    assert.deepEqual(report.topics[0].sources.map(({ url }) => url), ["https://news.example/a", "https://news.example/f"]);
    assert.deepEqual(report.entries.map(({ title }) => title), ["无有效证据", "跳转到不允许的站点"]);
    assert.equal((await runNewsSummary(settings, { now })).status, "already_generated");
    assert.equal(modelCalls, 3);
  `], { cwd });
});

test("新闻总结页显示统计区间，并把标题线索和正文摘要分开", () => {
  const html = renderNewsSummaryPage({
    start: "2026-12-10 00:00", end: "2026-12-11 00:00", timeZone, total: 2,
    entries: [
      { status: "checked", title: "正文报道", summary: "正文摘要", url: "https://news.example/report" },
      { status: "headline", title: "标题 <script>", url: "javascript:alert(1)" }
    ]
  });
  assert.match(html, /2026-12-10 00:00 - 2026-12-11 00:00/);
  assert.match(html, /已对照正文[\s\S]*正文摘要[\s\S]*仅据标题[\s\S]*标题 &lt;script&gt;/);
  assert.doesNotMatch(html, /javascript:|<script>/);
});

test("综合议题按模型段落渲染并保留旧日报和各篇原文链接", () => {
  const sources = [{ title: "表决报道", url: "https://news.example/a" }, { title: "预算报道", url: "https://news.example/f" }];
  const html = renderNewsSummaryPage({
    start: "2026-12-10 00:00", end: "2026-12-11 00:00", timeZone, total: 2,
    topics: [
      { title: "预算案调整", paragraphs: ["表决推迟。", "修订版将公开<预算>。"], sources, tags: ["公共<预算>"] },
      { title: "旧日报的议题", paragraph: "旧版单段正文。", sources }
    ]
  });
  assert.match(html, /2 个议题[\s\S]*预算案调整[\s\S]*<p>表决推迟。<\/p>\s*<p>修订版将公开&lt;预算&gt;。<\/p>/);
  assert.match(html, /旧日报的议题[\s\S]*<p>旧版单段正文。<\/p>/);
  assert.match(html, /<span class="tag">公共&lt;预算&gt;<\/span>/);
  assert.match(html, /2 篇原文报道[\s\S]*https:\/\/news\.example\/a[\s\S]*https:\/\/news\.example\/f/);
});
