// Marvis Chat Completions 接受的函数定义数量有限。分发协议参照 magpie-marvis 0.5.10。
const MAX_CHAT_TOOLS = 2

function parseJson(value) {
  if (typeof value !== "string") return value
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

function wrapHistory(message, dispatcher) {
  if (message?.role !== "assistant" || !Array.isArray(message.tool_calls)) return message
  const calls = message.tool_calls.map((call) => {
    const fn = call?.function
    if (!fn?.name || fn.name === dispatcher) return call
    const args = parseJson(fn.arguments ?? "{}")
    if (args === undefined) return call
    const payload = JSON.stringify({ name: fn.name, arguments: args })
    return { ...call, function: { ...fn, name: dispatcher, arguments: payload } }
  })
  return { ...message, tool_calls: calls }
}

/** 仅转换完整的 Chat 函数列表。混合工具和未知选择规则交给原协议处理。 */
export function prepareChatTools(body) {
  const { tools, tool_choice: choice } = body
  if (!Array.isArray(tools) || tools.length <= MAX_CHAT_TOOLS) return null
  if (!tools.every((tool) => tool?.type === "function" && typeof tool.function?.name === "string" && tool.function.name)) {
    return null
  }
  const catalog = tools.map((tool) => tool.function)
  const names = new Set(catalog.map((fn) => fn.name))
  if (names.size !== tools.length) return null
  const forced = choice?.type === "function" ? choice.function?.name : null
  if (choice && typeof choice === "object" && !names.has(forced)) return null
  let dispatcher = "marvis_call_tool"
  while (names.has(dispatcher)) dispatcher += "_"

  const exposed = forced ? catalog.filter((fn) => fn.name === forced) : catalog
  const allowed = exposed.map((fn) => fn.name)
  const fn = {
    name: dispatcher,
    description: "Select a tool by its exact name and provide arguments matching its JSON schema.\n" + JSON.stringify(exposed),
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", enum: allowed },
        arguments: { type: "object", description: "Arguments for the selected tool" },
      },
      required: ["name", "arguments"],
    },
  }
  const request = { ...body, tools: [{ type: "function", function: fn }] }
  if (forced) request.tool_choice = { type: "function", function: { name: dispatcher } }
  if (Array.isArray(body.messages)) request.messages = body.messages.map((message) => wrapHistory(message, dispatcher))
  return { request, mapping: { dispatcher, allowed: new Set(allowed) } }
}

function restoreCall(call, mapping) {
  const fn = call?.function
  if (fn?.name !== mapping.dispatcher) return call
  const payload = parseJson(fn.arguments)
  if (!mapping.allowed.has(payload?.name)) return call
  // 兼容模型把原参数平铺在 name 同级的返回格式。
  const { name, arguments: args, ...flat } = payload
  const text = typeof args === "string" ? args : JSON.stringify(args ?? flat)
  return { ...call, function: { ...fn, name, arguments: text } }
}

function restoreJson(text, mapping) {
  const body = parseJson(text)
  if (!Array.isArray(body?.choices)) return text
  let changed = false
  for (const choice of body.choices) {
    const message = choice?.message
    if (!Array.isArray(message?.tool_calls)) continue
    message.tool_calls = message.tool_calls.map((call) => restoreCall(call, mapping))
    changed = true
  }
  return changed ? JSON.stringify(body) : text
}

function appendDeltas(calls, deltas) {
  for (const [position, delta] of deltas.entries()) {
    const index = delta.index ?? position
    const previous = calls.get(index)
    const fn = {
      ...previous?.function,
      ...delta.function,
      name: (previous?.function.name ?? "") + (delta.function?.name ?? ""),
      arguments: (previous?.function.arguments ?? "") + (delta.function?.arguments ?? ""),
    }
    calls.set(index, {
      ...previous,
      ...delta,
      index,
      id: delta.id || previous?.id,
      type: delta.type || previous?.type || "function",
      function: fn,
    })
  }
}

// 只暂存需要拼接的函数名与参数。正文、推理和心跳逐事件转交客户端。
function createEventRewriter(mapping) {
  const pending = new Map()

  function flush(index) {
    const entry = pending.get(index)
    if (!entry) return ""
    pending.delete(index)
    const calls = [...entry.calls.values()].sort((a, b) => a.index - b.index)
    const delta = { tool_calls: calls.map((call) => restoreCall(call, mapping)) }
    const chunk = { ...entry.meta, choices: [{ index, delta, finish_reason: null }] }
    return "data: " + JSON.stringify(chunk) + "\n\n"
  }

  function flushAll() {
    return [...pending.keys()].map(flush).join("")
  }

  function rewrite(event) {
    const lines = event.split(/\r\n|\n|\r/)
    const data = lines
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n")
    if (data.trim() === "[DONE]") return flushAll() + event
    const frame = parseJson(data)
    if (!Array.isArray(frame?.choices)) return event
    if (!frame.choices.length && frame.usage) return flushAll() + event

    let prefix = ""
    let changed = false
    for (const [position, choice] of frame.choices.entries()) {
      const index = choice?.index ?? position
      const deltas = choice?.delta?.tool_calls
      if (Array.isArray(deltas) && deltas.length && deltas.every((delta) => delta && typeof delta === "object")) {
        if (!pending.has(index)) {
          const { choices, usage, ...meta } = frame
          pending.set(index, { meta, calls: new Map() })
        }
        appendDeltas(pending.get(index).calls, deltas)
        delete choice.delta.tool_calls
        changed = true
      }
      if (choice?.finish_reason != null) prefix += flush(index)
    }
    if (!changed) return prefix + event
    const other = lines.filter((line) => !line.startsWith("data:"))
    const empty = frame.choices.every((choice) =>
      choice?.delta && !Object.keys(choice.delta).length && choice.finish_reason == null,
    )
    if (!empty || frame.usage) other.push("data: " + JSON.stringify(frame))
    return prefix + other.join("\n")
  }

  return { rewrite, flushAll }
}

/** 在生命周期包装器内转换正文，使读取错误、取消和背压仍由同一 reader 管理。 */
export function restoreToolStream(body, mapping, isSse) {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  const events = isSse ? createEventRewriter(mapping) : null
  let buffer = ""
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true })
      if (!events) return
      const parts = buffer.split(/(\r\n\r\n|\n\n|\r\r)/)
      buffer = parts.pop()
      for (let i = 0; i < parts.length; i += 2) {
        const event = events.rewrite(parts[i])
        if (event) controller.enqueue(encoder.encode(event + parts[i + 1]))
      }
    },
    flush(controller) {
      buffer += decoder.decode()
      if (events && buffer) {
        const last = events.rewrite(buffer)
        if (last) controller.enqueue(encoder.encode(last + "\n\n"))
      }
      const tail = events ? events.flushAll() : restoreJson(buffer, mapping)
      if (tail) controller.enqueue(encoder.encode(tail))
    },
  }))
}
