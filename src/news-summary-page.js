function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) ? url.href : "#";
  } catch {
    return "#";
  }
}

function renderSection(title, items) {
  if (!items.length) return "";
  return `<section class="summary-section">
    <h2>${title}</h2>
    ${items.map((item) => `<article class="summary-entry">
      <div class="summary-entry-meta"><span>${escapeHtml(item.source || "新闻来源")}</span>
        ${item.category ? `<span>${escapeHtml(item.category)}</span>` : ""}</div>
      <h3><a href="${escapeHtml(safeUrl(item.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a></h3>
      ${item.summary ? `<p>${escapeHtml(item.summary)}</p>` : ""}
    </article>`).join("")}
  </section>`;
}

function renderTopics(topics) {
  if (!topics.length) return '<div class="panel empty-state">本时段暂无可对照正文的综合摘要。</div>';
  return `<div class="summary-section summary-topics">
    ${topics.map((topic) => `<article class="summary-entry summary-topic">
      <h2>${escapeHtml(topic.title)}</h2>
      ${topic.tags?.length ? `<div class="tags">${topic.tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("")}</div>` : ""}
      <div class="summary-topic-body">
        ${(topic.paragraphs ?? [topic.paragraph]).map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("\n        ")}
      </div>
      <details class="summary-sources">
        <summary>${topic.sources.length} 篇原文报道</summary>
        <ul>${topic.sources.map((source) => `<li>
          <a href="${escapeHtml(safeUrl(source.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.title)}</a>
          ${source.source ? `<span>${escapeHtml(source.source)}</span>` : ""}
        </li>`).join("")}</ul>
      </details>
    </article>`).join("")}
  </div>`;
}

export function renderNewsSummaryPage(report) {
  const period = report ? `${report.start} - ${report.end}` : "";
  const entries = report?.entries || [];
  const checked = entries.filter((item) => item.status === "checked");
  const headlines = entries.filter((item) => item.status === "headline");
  const topics = report?.topics;
  const coverage = topics ? `${topics.length} 个议题` : `${checked.length} 条对照正文`;
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>新闻总结${period ? ` · ${escapeHtml(period)}` : ""} · NewsLive</title>
    <link rel="stylesheet" href="./news-theme.css" />
  </head>
  <body>
    <header class="site-header">
      <div class="header-inner">
        <a class="brand" href="./index.html" aria-label="NewsLive 首页">
          <span class="brand-mark" aria-hidden="true"></span><span class="brand-name">NewsLive</span>
          <span class="brand-note">新闻聚合</span>
        </a>
        <nav class="site-nav" aria-label="主导航">
          <a class="nav-link" href="./index.html">今日新闻</a>
          <a class="nav-link active" href="./summary.html" aria-current="page">新闻总结</a>
          <a class="nav-link" href="./rankings.html">实时榜单</a>
          <a class="nav-link" href="./archive.html">新闻归档</a>
        </nav>
      </div>
    </header>
    <main class="page-main summary-main">
      <header class="summary-heading">
        <h1 class="page-title">新闻总结${period ? `<span class="summary-period">${escapeHtml(period)}</span>` : ""}</h1>
        ${report ? `<p>${escapeHtml(report.timeZone === "Asia/Shanghai" ? "北京时间" : report.timeZone)} · ${escapeHtml(report.total)} 条新闻 · ${coverage}</p>` : ""}
      </header>
      ${report ? `
        ${topics ? renderTopics(topics) : renderSection("已对照正文", checked)}
        ${renderSection("仅据标题", headlines)}
      ` : '<div class="panel empty-state">首份新闻总结将在配置的统计时间之后生成。</div>'}
    </main>
  </body>
</html>`;
}
