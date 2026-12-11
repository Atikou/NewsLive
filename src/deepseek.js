function extractJsonObject(text) {
  const content = String(text || "").trim();
  if (!content) {
    return null;
  }
  try {
    return JSON.parse(content);
  } catch {
    // Try to recover from model outputs with extra text.
  }
  const match = content.match(/\{[\s\S]*\}/);
  if (!match) {
    return null;
  }
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

function resolveRequestUrl(apiUrl, apiFormat) {
  const raw = String(apiUrl || "").trim();
  if (!raw) {
    return "";
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return raw;
  }

  const path = parsed.pathname.replace(/\/+$/, "") || "/";
  if (apiFormat === "anthropic") {
    if (path === "/") {
      parsed.pathname = "/v1/messages";
    } else if (path === "/anthropic") {
      parsed.pathname = "/anthropic/v1/messages";
    }
  } else if (path === "/") {
    parsed.pathname = "/chat/completions";
  } else if (path === "/v1") {
    parsed.pathname = "/v1/chat/completions";
  }
  return parsed.toString();
}

function buildOpenAiRequest(prompt, config, system, maxTokens) {
  const body = {
    model: config.model,
    max_tokens: maxTokens,
    temperature: 0,
    stream: false,
    response_format: { type: "json_object" },
    messages: [
      {
        role: "system",
        content: system
      },
      {
        role: "user",
        content: prompt
      }
    ]
  };
  if (config.thinkingMode) {
    body.thinking = { type: config.thinkingMode };
  }

  return {
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.apiKey}`,
      ...config.headers
    },
    body
  };
}

function buildAnthropicRequest(prompt, config, system, maxTokens) {
  const body = {
    model: config.model,
    max_tokens: maxTokens,
    temperature: 0,
    ...(system ? { system } : {}),
    messages: [
      {
        role: "user",
        content: prompt
      }
    ]
  };
  if (config.thinkingMode) {
    body.thinking = { type: config.thinkingMode };
  }

  return {
    headers: {
      "Content-Type": "application/json",
      "x-api-key": config.apiKey,
      "anthropic-version": config.anthropicVersion,
      ...config.headers
    },
    body
  };
}

function extractModelText(payload) {
  const openAiContent = payload?.choices?.[0]?.message?.content;
  if (typeof openAiContent === "string") {
    return openAiContent.trim();
  }

  return (payload?.content || [])
    .filter((part) => part && part.type === "text")
    .map((part) => part.text || "")
    .join("\n")
    .trim();
}

export async function requestDeepSeekJson(prompt, config, {
  system, maxTokens = 1200, label = "DeepSeek"
}) {
  const apiFormat = config.apiFormat === "anthropic" ? "anthropic" : "openai";
  const request = apiFormat === "anthropic"
    ? buildAnthropicRequest(prompt, config, system, maxTokens)
    : buildOpenAiRequest(prompt, config, system, maxTokens);
  const response = await fetch(resolveRequestUrl(config.apiUrl, apiFormat), {
    method: "POST",
    headers: request.headers,
    body: JSON.stringify(request.body),
    signal: AbortSignal.timeout(Math.max(config.requestTimeoutSeconds * 1000, 5_000))
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${label}接口请求失败 (${response.status})`);
  }
  const payload = await response.json();
  return { data: extractJsonObject(extractModelText(payload)), usage: payload.usage };
}
