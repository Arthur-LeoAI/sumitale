"use strict";

const { appError } = require("./errors");

function parseFrame(frame) {
  let event = "message";
  const data = [];
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  }
  return { event, data: data.join("\n") };
}

async function* readFrames(response) {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop();
      for (const frame of frames) yield parseFrame(frame);
      if (done) {
        if (buffer.trim()) yield parseFrame(buffer);
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function chatDelta(payload) {
  const delta = payload.choices?.[0]?.delta?.content;
  if (typeof delta === "string") return delta;
  if (Array.isArray(delta)) return delta.map(part => part?.text || part?.content || "").join("");
  return "";
}

async function consumeTextStream(response, endpoint, onDelta, reportUsage) {
  let output = "";
  let finishReason = null;
  const complete = () => {
    if (!output.trim()) throw appError("AI_EMPTY_RESPONSE");
    return output;
  };
  for await (const { event, data } of readFrames(response)) {
    if (!data) continue;
    if (data === "[DONE]") {
      if (endpoint === "chat" && (finishReason === null || finishReason === "stop")) return complete();
      throw appError("AI_STREAM_INCOMPLETE");
    }
    const payload = JSON.parse(data);
    const type = payload.type || event;
    reportUsage(payload.response || payload);
    if (payload.error || payload.response?.error || type === "error" || type === "response.failed") {
      throw appError("AI_UPSTREAM_ERROR", { detail: "" });
    }
    if (type === "response.incomplete") throw appError("AI_STREAM_INCOMPLETE");
    if (endpoint === "responses" && type === "response.completed") {
      if (payload.response?.status && payload.response.status !== "completed") throw appError("AI_STREAM_INCOMPLETE");
      return complete();
    }
    if (endpoint === "chat") finishReason = payload.choices?.[0]?.finish_reason ?? finishReason;
    const delta = endpoint === "chat" ? chatDelta(payload) : type === "response.output_text.delta" && payload.delta;
    if (typeof delta === "string" && delta) {
      output += delta;
      onDelta(delta);
    }
  }
  throw appError("AI_STREAM_INCOMPLETE");
}

module.exports = { consumeTextStream };
