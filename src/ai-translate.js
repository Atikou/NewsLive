import { requestDeepSeekJson } from "./deepseek.js";

const MYMEMORY_MAX_TITLE_BYTES = 500;
const MYMEMORY_FREE_DAILY_CHARS = 5_000;

function withTimeout(timeoutMs) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    done: () => clearTimeout(timeoutId)
  };
}

function containsChinese(text) {
  return /[\u3400-\u9FFF]/.test(String(text || ""));
}

function shouldTranslateTitle(title, onlyNonChinese) {
  const text = String(title || "").trim();
  if (!text) return false;
  if (onlyNonChinese && containsChinese(text)) {
    return false;
  }
  return /[A-Za-z]/.test(text);
}

async function translateBatch(batch, config) {
  const prompt = [
    "Translate the following news titles into Simplified Chinese.",
    "Keep names, products and institutions accurate.",
    "Return ONLY valid JSON with this shape:",
    '{"translations":["..."]}',
    `The translations array must contain exactly ${batch.length} items in the same order.`,
    "",
    ...batch.map((item, index) => `${index + 1}. ${item.title}`)
  ].join("\n");

  const { data } = await requestDeepSeekJson(prompt, config, {
    system: "You translate news titles and always return valid JSON.",
    label: "翻译"
  });
  const translations = data && Array.isArray(data.translations) ? data.translations : null;
  if (!translations || translations.length !== batch.length) {
    throw new Error("翻译结果格式不正确");
  }
  return translations.map((value) => String(value || "").trim());
}

async function translateGoogleTitle(title, config) {
  const url = new URL("https://translate.googleapis.com/translate_a/single");
  url.search = new URLSearchParams({ client: "gtx", sl: "auto", tl: "zh-CN", dt: "t", q: title });
  const timeout = withTimeout(Math.max(config.requestTimeoutSeconds * 1000, 5_000));
  try {
    const response = await fetch(url, { signal: timeout.signal });
    if (!response.ok) {
      throw Object.assign(new Error(`Google 翻译接口请求失败 (${response.status})`), {
        status: response.status
      });
    }
    const payload = await response.json();
    const segments = payload?.[0];
    if (!Array.isArray(segments) || !segments.length ||
        !segments.every((segment) => Array.isArray(segment) && typeof segment[0] === "string")) {
      throw new Error("Google 翻译结果格式不正确");
    }
    const translated = segments.map((segment) => segment[0]).join("").trim();
    if (!translated) throw new Error("Google 翻译结果为空");
    return translated;
  } finally {
    timeout.done();
  }
}

async function translateMyMemoryTitle(title, config) {
  const url = new URL("https://api.mymemory.translated.net/get");
  url.search = new URLSearchParams({ q: title, langpair: "en|zh-CN" });
  const timeout = withTimeout(Math.max(config.requestTimeoutSeconds * 1000, 5_000));
  try {
    const response = await fetch(url, { signal: timeout.signal });
    const payload = response.ok ? await response.json() : null;
    const status = payload?.quotaFinished === true ? 429 : Number(payload?.responseStatus ?? response.status);
    if (status !== 200) {
      throw Object.assign(new Error(`MyMemory 翻译接口请求失败 (${status})`), { status });
    }
    const translated = payload?.responseData?.translatedText?.trim();
    if (!containsChinese(translated)) throw new Error("MyMemory 未返回中文译文");
    return translated;
  } finally {
    timeout.done();
  }
}

function translateFreeBatch(batch, config, availability, sourceLanguages) {
  let batchUsesMyMemory = false;
  return Promise.allSettled(batch.map(async ({ title, items }) => {
    const myMemoryChars = availability.myMemoryChars > 0 &&
      Buffer.byteLength(title, "utf8") <= MYMEMORY_MAX_TITLE_BYTES &&
      items.some((item) => /^en(?:-|$)/i.test(item.language || sourceLanguages.get(item.source) || ""))
      ? [...title].length : 0;
    const canUseMyMemory = () => myMemoryChars > 0 && myMemoryChars <= availability.myMemoryChars;
    const useMyMemory = canUseMyMemory() &&
      (!availability.google || (batch.length > 1 && !batchUsesMyMemory));
    if (!useMyMemory && !availability.google) return;
    if (useMyMemory) batchUsesMyMemory = true;

    async function request(viaMyMemory) {
      try {
        if (viaMyMemory) {
          availability.myMemoryChars -= myMemoryChars;
          return await translateMyMemoryTitle(title, config);
        }
        return await translateGoogleTitle(title, config);
      } catch (error) {
        if (error?.status === 429) {
          if (viaMyMemory) availability.myMemoryChars = 0;
          else availability.google = false;
        }
        throw error;
      }
    }

    try {
      return await request(useMyMemory);
    } catch (error) {
      // Retry only through the other provider when the first one is rate limited.
      if (error?.status === 429 && (useMyMemory ? availability.google : canUseMyMemory())) {
        return request(!useMyMemory);
      }
      throw error;
    }
  }));
}

export async function translateItemsWithAi(items, config, sourceLanguages = new Map()) {
  if (!config || !config.enabled) {
    return { items, translatedCount: 0, errorMessage: "" };
  }
  const provider = config.provider || "google";
  if (!["google", "deepseek"].includes(provider)) {
    return { items, translatedCount: 0, errorMessage: `不支持的标题翻译服务：${provider}` };
  }
  if (provider === "deepseek" && (!config.apiUrl || !config.model)) {
    return { items, translatedCount: 0, errorMessage: "AI 翻译已启用，但未配置 api_url 或 model" };
  }
  if (provider === "deepseek" && !config.apiKey) {
    return {
      items,
      translatedCount: 0,
      errorMessage: "AI 翻译已启用，但未配置 DEEPSEEK_API_KEY（或兼容的 ANTHROPIC_API_KEY）"
    };
  }

  const candidatesByTitle = new Map();
  for (const item of items) {
    if (String(item?.titleZh || "").trim() ||
        !shouldTranslateTitle(item?.title, config.onlyNonChinese)) continue;
    const title = item.title;
    if (!candidatesByTitle.has(title)) {
      candidatesByTitle.set(title, { title, items: [] });
    }
    candidatesByTitle.get(title).items.push(item);
  }
  const candidates = [...candidatesByTitle.values()].slice(0, config.maxItemsPerRun);

  if (!candidates.length) {
    return { items, translatedCount: 0, errorMessage: "" };
  }

  let translatedCount = 0;
  const batchErrors = [];
  const availability = { google: true, myMemoryChars: config.mymemoryEnabled ? MYMEMORY_FREE_DAILY_CHARS : 0 };
  for (let start = 0; start < candidates.length; start += config.batchSize) {
    const batch = candidates.slice(start, start + config.batchSize);
    try {
      const translated = provider === "google"
        ? await translateFreeBatch(batch, config, availability, sourceLanguages)
        : (await translateBatch(batch, config)).map((value) => ({ status: "fulfilled", value }));
      for (let i = 0; i < translated.length; i += 1) {
        if (translated[i].status === "rejected") {
          batchErrors.push(translated[i].reason?.message || "unknown");
          continue;
        }
        const titleZh = translated[i].value;
        if (!titleZh) continue;
        for (const item of batch[i].items) item.titleZh = titleZh;
        translatedCount += 1;
      }
    } catch (error) {
      batchErrors.push(error?.message || "unknown");
    }
    if (provider === "google" && !availability.google && !availability.myMemoryChars) break;
  }

  const errorMessage = batchErrors.length
    ? `标题翻译部分失败（${batchErrors.length} 次）：${batchErrors[0]}`
    : "";
  return { items, translatedCount, errorMessage };
}
