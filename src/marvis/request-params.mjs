function own(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key)
}

/**
 * 归一 Chat Completions 的兼容参数。
 * Responses 与 Messages 有各自的 token 和工具字段，不套用 Chat 的改名规则。
 */
export function normalizeRequestParams(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body
  let out = body

  if (Array.isArray(out.messages) && out.messages.some((message) => message?.role === "developer")) {
    out = {
      ...out,
      messages: out.messages.map((message) =>
        message && typeof message === "object" && message.role === "developer"
          ? { ...message, role: "system" }
          : message,
      ),
    }
  }

  if (own(out, "max_completion_tokens")) {
    out = { ...out }
    if (out.max_tokens == null && out.max_completion_tokens != null) {
      out.max_tokens = out.max_completion_tokens
    }
    delete out.max_completion_tokens
  }

  if (own(out, "reasoningEffort")) {
    out = { ...out }
    if (out.reasoning_effort == null && out.reasoningEffort != null) {
      out.reasoning_effort = out.reasoningEffort
    }
    delete out.reasoningEffort
  }

  if (own(out, "stream_options")) {
    out = { ...out }
    delete out.stream_options
  }

  return out
}
