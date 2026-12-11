import { load } from "cheerio";

const MAX_HTML_BYTES = 1_500_000;
const MAX_ARTICLE_CHARS = 3_600;

function allowedUrl(value, hosts) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
        hosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))) {
      return url;
    }
  } catch {
    return null;
  }
  return null;
}

export function articleLinks(item, hosts) {
  const links = new Map();
  for (const link of [item, ...(item.relatedLinks || [])]) {
    const url = allowedUrl(link?.url, hosts);
    if (url && !links.has(url.href)) links.set(url.href, { url: url.href, source: link.source || item.source });
  }
  return [...links.values()];
}

async function readHtml(response) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > MAX_HTML_BYTES) break;
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const buffer = Buffer.concat(chunks);
  const charset = response.headers.get("content-type")?.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1] ||
    buffer.subarray(0, 8192).toString("ascii").match(/charset\s*=\s*["']?([\w-]+)/i)?.[1] || "utf-8";
  try {
    return new TextDecoder(charset).decode(buffer);
  } catch {
    return buffer.toString("utf8");
  }
}

export function normalizeArticleText(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function extractArticle(html) {
  const $ = load(html);
  const title = normalizeArticleText($("meta[property='og:title']").attr("content") || $("h1").first().text());
  $("script, style, aside, nav, footer, figure, [aria-hidden='true']").remove();
  for (const selector of [
    "[itemprop='articleBody']", "#cont_1_1_2", "#detailContent", "#articleBody",
    "#article-body", ".article-body", ".wysiwyg--all-content", "article"
  ]) {
    const content = $(selector).first();
    const paragraphs = content.find("p").map((_, paragraph) => normalizeArticleText($(paragraph).text())).get();
    const body = paragraphs.filter((paragraph) => paragraph.length >= 24).join("\n");
    // A publisher's dedicated body can contain a complete, short policy dispatch.
    const minimumLength = selector === "article" ? 160 : 65;
    if (body.length >= minimumLength) return { title, body: body.slice(0, MAX_ARTICLE_CHARS) };
  }
  return null;
}

async function fetchArticle(link, hosts) {
  let url = allowedUrl(link.url, hosts);
  const signal = AbortSignal.timeout(8_000);
  for (let redirects = 0; url && redirects <= 3; redirects += 1) {
    const response = await fetch(url, { signal, redirect: "manual", headers: { Accept: "text/html" } });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      url = allowedUrl(new URL(location, url), hosts);
      continue;
    }
    if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) {
      await response.body?.cancel();
      return null;
    }
    const article = extractArticle(await readHtml(response));
    return article && { ...article, source: link.source, url: url.href };
  }
  return null;
}

export async function readNewsArticle(links, hosts) {
  for (const link of links.slice(0, 2)) {
    try {
      const article = await fetchArticle(link, hosts);
      if (article) return article;
    } catch {
      // A timeout or invalid page leaves the headline available with a clear status.
    }
  }
  return null;
}
