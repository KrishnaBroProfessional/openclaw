import http from "node:http";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const PORT = Number.parseInt(process.env.PORT || "4000", 10);
const HOST = process.env.HOST || "0.0.0.0";
const UPSTREAM_URL =
  process.env.WAIP_COMPLETION_URL ||
  "https://api.waip.wiprocms.com/v1.1/skills/completion/query";
const DEFAULT_MODEL = process.env.WAIP_DEFAULT_MODEL || "gpt-4";
const DEFAULT_RETRIEVAL_CHAIN = process.env.WAIP_RETRIEVAL_CHAIN || "custom";
const DEFAULT_EMB_TYPE = process.env.WAIP_EMB_TYPE || "openai";
const DEFAULT_TOP_K = parseInteger(process.env.WAIP_TOP_K, 5);
const DEFAULT_RETURN_SOURCES = parseBoolean(process.env.WAIP_RETURN_SOURCES, false);
const REQUEST_TIMEOUT_MS = parseInteger(process.env.WAIP_TIMEOUT_MS, 120000);
const FORCE_CURL_UPSTREAM = parseBoolean(process.env.WAIP_USE_CURL, false);

const advertisedModels = (process.env.WAIP_MODELS || DEFAULT_MODEL)
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);

const server = http.createServer(async (req, res) => {
  try {
    addDefaultHeaders(res);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    if ((req.method === "GET" || req.method === "HEAD") && (url.pathname === "/" || url.pathname === "/health")) {
      if (req.method === "HEAD") {
        res.writeHead(200);
        res.end();
        return;
      }

      sendJson(res, 200, {
        ok: true,
        service: "waip-openai-adapter",
        upstream: UPSTREAM_URL,
        models: advertisedModels,
      });
      return;
    }

    if ((req.method === "GET" || req.method === "HEAD") && url.pathname === "/v1/models") {
      if (req.method === "HEAD") {
        res.writeHead(200);
        res.end();
        return;
      }

      sendJson(res, 200, {
        object: "list",
        data: advertisedModels.map((modelId) => ({
          id: modelId,
          object: "model",
          created: 0,
          owned_by: "waip",
        })),
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
      const rawBody = await readRequestBody(req);
      const payload = parseJsonBody(rawBody);
      if (!payload || typeof payload !== "object") {
        sendOpenAiError(res, 400, "Request body must be valid JSON.");
        return;
      }

      const authHeader = resolveAuthorizationHeader(req.headers.authorization);
      if (!authHeader) {
        sendOpenAiError(res, 401, "Missing Authorization bearer token.", "authentication_error");
        return;
      }

      const requestModel = normalizeString(payload.model) || DEFAULT_MODEL;
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      const stream = payload.stream === true;
      const upstreamPayload = buildWaipPayload(payload, messages, requestModel);
      const upstreamResponse = await fetchUpstream({
        authHeader,
        payload: upstreamPayload,
        stream,
      });

      if (!upstreamResponse.ok) {
        const bodyText = await safeReadText(upstreamResponse);
        sendOpenAiError(
          res,
          upstreamResponse.status,
          bodyText || `Upstream request failed with status ${upstreamResponse.status}.`,
          "upstream_error",
        );
        return;
      }

      if (stream) {
        await handleStreamingResponse({ res, upstreamResponse, model: requestModel });
        return;
      }

      const completionText = await readCompletionText(upstreamResponse);
      sendJson(res, 200, buildChatCompletionResponse({ model: requestModel, content: completionText }));
      return;
    }

    sendOpenAiError(res, 404, `Unsupported path: ${req.method || "GET"} ${url.pathname}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[waip-openai-adapter] ${message}`);
    sendOpenAiError(res, 500, message, "server_error");
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[waip-openai-adapter] listening on http://${HOST}:${PORT}`);
  console.log(`[waip-openai-adapter] forwarding to ${UPSTREAM_URL}`);
});

function parseInteger(rawValue, fallbackValue) {
  const parsed = Number.parseInt(rawValue || "", 10);
  return Number.isFinite(parsed) ? parsed : fallbackValue;
}

function parseBoolean(rawValue, fallbackValue) {
  if (rawValue == null || rawValue === "") {
    return fallbackValue;
  }

  const normalized = String(rawValue).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  return fallbackValue;
}

function addDefaultHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS, HEAD");
}

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function sendOpenAiError(res, statusCode, message, type = "invalid_request_error") {
  sendJson(res, statusCode, {
    error: {
      message,
      type,
    },
  });
}

function parseJsonBody(rawBody) {
  try {
    return JSON.parse(rawBody);
  } catch {
    return null;
  }
}

async function readRequestBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function resolveAuthorizationHeader(incomingAuthHeader) {
  const trimmed = normalizeString(incomingAuthHeader);
  if (trimmed) {
    return trimmed;
  }

  const fallbackKey = normalizeString(process.env.WAIP_API_KEY);
  if (!fallbackKey) {
    return "";
  }

  return `Bearer ${fallbackKey}`;
}

function normalizeString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function buildWaipPayload(openAiPayload, messages, modelName) {
  return {
    messages: messages.map(convertMessageForWaip),
    skill_parameters: {
      model_name: modelName,
      retrieval_chain: DEFAULT_RETRIEVAL_CHAIN,
      max_output_tokens: resolveMaxOutputTokens(openAiPayload),
      temperature: normalizeNumber(openAiPayload.temperature, 0),
      top_p: normalizeNumber(openAiPayload.top_p, 1),
      frequency_penalty: normalizeNumber(openAiPayload.frequency_penalty, 0),
      presence_penalty: normalizeNumber(openAiPayload.presence_penalty, 0),
      emb_type: DEFAULT_EMB_TYPE,
      top_k: DEFAULT_TOP_K,
      return_sources: DEFAULT_RETURN_SOURCES,
    },
  };
}

function resolveMaxOutputTokens(payload) {
  return normalizeNumber(
    payload.max_tokens ?? payload.max_completion_tokens ?? payload.max_output_tokens,
    256,
  );
}

function normalizeNumber(value, fallbackValue) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallbackValue;
}

function convertMessageForWaip(message) {
  const role = normalizeWaipRole(message?.role);
  const content = messageContentToText(message?.content);
  return { role, content };
}

function normalizeWaipRole(rawRole) {
  const role = normalizeString(rawRole).toLowerCase();
  if (role === "assistant" || role === "system" || role === "user") {
    return role;
  }
  if (role === "developer") {
    return "system";
  }
  return "assistant";
}

function messageContentToText(content) {
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }
        if (part && typeof part.text === "string") {
          return part.text;
        }
        if (part && part.type === "input_text" && typeof part.text === "string") {
          return part.text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }

  if (content && typeof content === "object") {
    if (typeof content.text === "string") {
      return content.text;
    }
    return JSON.stringify(content);
  }

  return "";
}

async function fetchUpstream({ authHeader, payload, stream }) {
  if (FORCE_CURL_UPSTREAM) {
    return await fetchUpstreamWithCurl({ authHeader, payload, stream });
  }

  const controller = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    return await fetch(UPSTREAM_URL, {
      method: "POST",
      signal: controller,
      headers: {
        "Content-Type": "application/json",
        Accept: stream ? "text/event-stream, application/json" : "application/json",
        Authorization: authHeader,
      },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    if (!shouldFallbackToCurl(error)) {
      throw error;
    }

    console.warn("[waip-openai-adapter] fetch failed, retrying with curl fallback");
    return await fetchUpstreamWithCurl({ authHeader, payload, stream });
  }
}

function shouldFallbackToCurl(error) {
  const code = error?.cause?.code || "";
  if (
    [
      "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      "SELF_SIGNED_CERT_IN_CHAIN",
      "DEPTH_ZERO_SELF_SIGNED_CERT",
    ].includes(code)
  ) {
    return true;
  }

  const message = error instanceof Error ? error.message : String(error || "");
  return /certificate|tls|ssl/i.test(message);
}

async function fetchUpstreamWithCurl({ authHeader, payload, stream }) {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "waip-adapter-"));
  const bodyPath = path.join(tempDir, "body.json");
  const headersPath = path.join(tempDir, "headers.txt");
  const configPath = path.join(tempDir, "curl.conf");
  const bodyJson = JSON.stringify(payload);
  const acceptHeader = stream ? "text/event-stream, application/json" : "application/json";
  const maxTimeSeconds = Math.max(1, Math.ceil(REQUEST_TIMEOUT_MS / 1000));

  try {
    await writeFile(bodyPath, bodyJson, { encoding: "utf8", mode: 0o600 });
    await writeFile(
      configPath,
      [
        `url = "${escapeCurlConfigValue(UPSTREAM_URL)}"`,
        'request = "POST"',
        'header = "Content-Type: application/json"',
        `header = "Accept: ${escapeCurlConfigValue(acceptHeader)}"`,
        `header = "Authorization: ${escapeCurlConfigValue(authHeader)}"`,
        `data-binary = "@${escapeCurlConfigValue(bodyPath)}"`,
        `dump-header = "${escapeCurlConfigValue(headersPath)}"`,
        `max-time = "${maxTimeSeconds}"`,
      ].join("\n"),
      { encoding: "utf8", mode: 0o600 },
    );

    const { exitCode, stdout, stderr } = await runCommand("curl", [
      "--silent",
      "--show-error",
      "--config",
      configPath,
      "--write-out",
      "\n__HTTP_STATUS__:%{http_code}",
    ]);

    const { bodyText, status } = extractCurlResult(stdout);
    if (exitCode !== 0) {
      throw new Error(stderr || `curl exited with code ${exitCode}`);
    }

    const headers = await parseCurlHeaders(headersPath);
    return createBufferedResponse({
      status,
      headers,
      bodyText,
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function escapeCurlConfigValue(value) {
  return String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

function extractCurlResult(stdout) {
  const marker = "\n__HTTP_STATUS__:";
  const markerIndex = stdout.lastIndexOf(marker);
  if (markerIndex === -1) {
    return { bodyText: stdout, status: 0 };
  }

  const bodyText = stdout.slice(0, markerIndex);
  const rawStatus = stdout.slice(markerIndex + marker.length).trim();
  const status = Number.parseInt(rawStatus, 10);
  return {
    bodyText,
    status: Number.isFinite(status) ? status : 0,
  };
}

async function parseCurlHeaders(headersPath) {
  const rawHeaders = await readFile(headersPath, "utf8").catch(() => "");
  const headers = new Headers();
  const blocks = rawHeaders
    .split(/\r?\n\r?\n/)
    .map((value) => value.trim())
    .filter(Boolean);

  const latestBlock = blocks.at(-1) || "";
  const lines = latestBlock.split(/\r?\n/).slice(1);
  for (const line of lines) {
    const separatorIndex = line.indexOf(":");
    if (separatorIndex === -1) {
      continue;
    }

    const name = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim();
    if (name) {
      headers.set(name, value);
    }
  }

  return headers;
}

function createBufferedResponse({ status, headers, bodyText }) {
  const contentType = headers.get("content-type") || "";
  if (contentType.includes("text/event-stream") && looksLikeJsonLines(bodyText)) {
    headers.set("content-type", "application/x-ndjson; charset=utf-8");
  }

  return {
    ok: status >= 200 && status < 300,
    status,
    headers,
    async text() {
      return bodyText;
    },
    body: createTextStream(bodyText),
  };
}

function createTextStream(bodyText) {
  return new ReadableStream({
    start(controller) {
      if (bodyText) {
        controller.enqueue(new TextEncoder().encode(bodyText));
      }
      controller.close();
    },
  });
}

async function runCommand(command, args) {
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (exitCode) => {
      resolve({
        exitCode: exitCode ?? 0,
        stdout,
        stderr,
      });
    });
  });
}

async function handleStreamingResponse({ res, upstreamResponse, model }) {
  const completionId = `chatcmpl-${randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const contentType = upstreamResponse.headers.get("content-type") || "";

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
  });

  writeSseChunk(res, buildChatCompletionChunk({
    id: completionId,
    created,
    model,
    delta: { role: "assistant" },
  }));

  if (contentType.includes("text/event-stream")) {
    const state = { aggregate: "" };
    await readSseEvents(upstreamResponse.body, (event) => {
      if (event.data === "[DONE]") {
        return;
      }

      const parsed = parseJsonBody(event.data);
      const currentText = parsed ? extractText(parsed) : event.data;
      const deltaText = diffStreamText(currentText, state);
      if (!deltaText) {
        return;
      }

      writeSseChunk(res, buildChatCompletionChunk({
        id: completionId,
        created,
        model,
        delta: { content: deltaText },
      }));
    });
  } else {
    const completionText = await readCompletionText(upstreamResponse);
    if (completionText) {
      writeSseChunk(res, buildChatCompletionChunk({
        id: completionId,
        created,
        model,
        delta: { content: completionText },
      }));
    }
  }

  writeSseChunk(res, buildChatCompletionChunk({
    id: completionId,
    created,
    model,
    delta: {},
    finishReason: "stop",
  }));
  res.write("data: [DONE]\n\n");
  res.end();
}

function buildChatCompletionChunk({ id, created, model, delta, finishReason = null }) {
  return {
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [
      {
        index: 0,
        delta,
        finish_reason: finishReason,
      },
    ],
  };
}

function buildChatCompletionResponse({ model, content }) {
  return {
    id: `chatcmpl-${randomUUID()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content,
        },
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
    },
  };
}

function writeSseChunk(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

async function readCompletionText(upstreamResponse) {
  const contentType = upstreamResponse.headers.get("content-type") || "";
  if (contentType.includes("text/event-stream")) {
    let aggregate = "";
    await readSseEvents(upstreamResponse.body, (event) => {
      if (event.data === "[DONE]") {
        return;
      }

      const parsed = parseJsonBody(event.data);
      const currentText = parsed ? extractText(parsed) : event.data;
      if (!currentText) {
        return;
      }

      if (currentText.startsWith(aggregate)) {
        aggregate = currentText;
      } else {
        aggregate += currentText;
      }
    });
    return aggregate || "";
  }

  const rawBody = await safeReadText(upstreamResponse);
  const parsed = parseJsonBody(rawBody);
  if (parsed == null) {
    const jsonLinesText = extractTextFromJsonLines(rawBody);
    return jsonLinesText || rawBody || "";
  }

  const extracted = extractText(parsed);
  return extracted || JSON.stringify(parsed);
}

async function safeReadText(response) {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

async function readSseEvents(stream, onEvent) {
  if (!stream) {
    return;
  }

  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });

    while (true) {
      const separatorMatch = buffer.match(/\r?\n\r?\n/);
      if (!separatorMatch || separatorMatch.index == null) {
        break;
      }

      const eventText = buffer.slice(0, separatorMatch.index);
      buffer = buffer.slice(separatorMatch.index + separatorMatch[0].length);
      const event = parseSseEvent(eventText);
      if (event) {
        onEvent(event);
      }
    }
  }

  buffer += decoder.decode();
  const trailingEvent = parseSseEvent(buffer);
  if (trailingEvent) {
    onEvent(trailingEvent);
  }
}

function parseSseEvent(rawEvent) {
  const trimmed = rawEvent.trim();
  if (!trimmed) {
    return null;
  }

  const lines = trimmed.split(/\r?\n/);
  let eventName = "message";
  const dataLines = [];

  for (const line of lines) {
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
      continue;
    }
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) {
    return null;
  }

  return {
    event: eventName,
    data: dataLines.join("\n"),
  };
}

function diffStreamText(currentText, state) {
  if (!currentText) {
    return "";
  }

  if (state.aggregate && currentText.startsWith(state.aggregate)) {
    const delta = currentText.slice(state.aggregate.length);
    state.aggregate = currentText;
    return delta;
  }

  state.aggregate += currentText;
  return currentText;
}

function extractText(value) {
  if (value == null) {
    return "";
  }

  if (typeof value === "string") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map(extractText).filter(Boolean).join("");
  }

  if (typeof value !== "object") {
    return "";
  }

  if (typeof value.content === "string") {
    return value.content;
  }

  if (Array.isArray(value.content)) {
    return value.content
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }
        if (part && typeof part.text === "string") {
          return part.text;
        }
        if (part && typeof part.content === "string") {
          return part.content;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }

  for (const key of ["text", "output_text", "answer", "response", "generated_text"]) {
    if (typeof value[key] === "string") {
      return value[key];
    }
  }

  for (const key of ["delta", "message", "data", "result", "output"]) {
    if (value[key]) {
      const nested = extractText(value[key]);
      if (nested) {
        return nested;
      }
    }
  }

  if (Array.isArray(value.choices)) {
    for (const choice of value.choices) {
      const nested = extractText(choice?.delta ?? choice?.message ?? choice?.text ?? choice);
      if (nested) {
        return nested;
      }
    }
  }

  return "";
}

function extractTextFromJsonLines(rawBody) {
  const lines = String(rawBody || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return "";
  }

  const state = { aggregate: "" };
  let aggregate = "";

  for (const line of lines) {
    const parsed = parseJsonBody(line);
    if (!parsed) {
      continue;
    }

    const currentText = extractText(parsed);
    const delta = diffStreamText(currentText, state);
    if (delta) {
      aggregate += delta;
    }
  }

  return aggregate;
}

function looksLikeJsonLines(bodyText) {
  const trimmed = String(bodyText || "").trim();
  if (!trimmed || trimmed.startsWith("data:")) {
    return false;
  }

  return trimmed.split(/\r?\n/).some((line) => line.trim().startsWith("{"));
}