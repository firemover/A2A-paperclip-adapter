"use strict";

function safeJsonParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function asString(value) {
  return typeof value === "string" ? value : "";
}

function parseStdoutLine(line, ts) {
  const trimmed = asString(line).trim();
  if (!trimmed) return [];

  const eventMatch = trimmed.match(/^\[a2a:event\]\s+type=([^\s]+)\s+data=(.*)$/s);
  if (eventMatch) {
    const eventType = eventMatch[1];
    const data = safeJsonParse(eventMatch[2]) || {};

    if (eventType === "artifact" || eventType === "message") {
      const text = asString(data.delta) || asString(data.text);
      if (!text) return [];
      return [{ kind: "assistant", ts, text, delta: eventType === "artifact" && Boolean(data.append) }];
    }

    if (eventType === "tool_call") {
      return [{
        kind: "tool_call",
        ts,
        name: asString(data.name) || "paperclip.action",
        input: data.input ?? {},
        toolUseId: asString(data.toolUseId) || undefined,
      }];
    }

    if (eventType === "tool_result") {
      return [{
        kind: "tool_result",
        ts,
        toolUseId: asString(data.toolUseId) || "action",
        toolName: asString(data.toolName) || "paperclip.action",
        content: asString(data.content),
        isError: Boolean(data.isError),
      }];
    }

    if (eventType === "thinking") {
      const text = asString(data.text);
      return text ? [{ kind: "thinking", ts, text }] : [];
    }

    if (eventType === "status") {
      const state = asString(data.state) || "unknown";
      const detail = asString(data.text);
      if (state === "failed" || state === "rejected" || state === "canceled") {
        return [{ kind: "stderr", ts, text: detail ? `A2A task ${state}: ${detail}` : `A2A task ${state}` }];
      }
      return [{ kind: "system", ts, text: detail ? `A2A status (${state}): ${detail}` : `A2A status: ${state}` }];
    }

    if (eventType === "error") {
      return [{ kind: "stderr", ts, text: asString(data.message) || "A2A error" }];
    }

    return [{ kind: "system", ts, text: `A2A event: ${eventType}` }];
  }

  if (trimmed.startsWith("[a2a]")) {
    return [{ kind: "system", ts, text: trimmed.replace(/^\[a2a\]\s*/, "") }];
  }

  return [{ kind: "stdout", ts, text: trimmed }];
}

module.exports = { parseStdoutLine };
