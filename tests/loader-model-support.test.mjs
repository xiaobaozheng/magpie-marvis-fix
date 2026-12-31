import test, { after, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

process.env.MARVIS_USKEY_MODE = "offline"
process.env.MARVIS_QIMEI36 = "a".repeat(36)
process.env.MARVIS_COOLDOWN_FILE = join(mkdtempSync(join(tmpdir(), "marvis-loader-")), "cooldown.json")
process.env.MARVIS_DIAGNOSTICS = "0"
process.env.MARVIS_LOG_SERVED = "0"
delete process.env.MARVIS_REQ_MAX_CONCURRENT
delete process.env.MARVIS_REQ_MAX_STARTS
delete process.env.MARVIS_REQ_WINDOW_MS
delete process.env.MARVIS_REQ_WAIT_MS

const { loaderHook } = await import("../src/hooks/loader.mjs")
const { resetCooldownState } = await import("../src/marvis/cooldown.mjs")
const root = process.env.MARVIS_COOLDOWN_FILE.slice(0, -"cooldown.json".length)
const AUTH = {
  access: "offline-test",
  uid: "0".repeat(32),
  metadata: { openid: "1".repeat(32), guid: "2".repeat(32), loginType: "1" },
}
const URL = "https://example.test/v1/chat/completions"

beforeEach(() => {
  resetCooldownState()
})
after(() => {
  rmSync(root, { recursive: true, force: true })
})

async function makeLoader(switches = {}) {
  const input = {
    magpie: {
      option: (_provider, key) => (key in switches ? switches[key] : undefined),
    },
  }
  return loaderHook(input, {})(async () => AUTH)
}

function initFor(extra = {}, signal) {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "deepseek-v4.1-flash-official",
      stream: false,
      messages: [{ role: "user", content: "ping" }],
      ...extra,
    }),
    signal,
  }
}

function mock(response) {
  const calls = []
  const previous = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: JSON.parse(init.body) })
    return typeof response === "function" ? response(calls.length, init) : response.clone()
  }
  return { calls, restore: () => { globalThis.fetch = previous } }
}

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })

test("Chat 参数归一覆盖角色、token、reasoning、stream_options 与两种工具形状", async () => {
  const s = mock(json({ choices: [{ message: { role: "assistant", content: "ok" } }] }))
  try {
    const res = await (await makeLoader()).fetch(URL, initFor({
      model: "auto",
      messages: [{ role: "developer", content: "rules" }, { role: "user", content: "ping" }],
      max_completion_tokens: 81,
      reasoningEffort: "high",
      stream_options: { include_usage: true },
      tools: [
        { type: "function", function: { name: "missing", description: null } },
        { type: "function", function: { name: "empty", parameters: {} } },
        { type: "function", function: { name: "nested", parameters: { properties: { x: { type: "string" } } } } },
        { type: "function", name: "flat", description: null, parameters: { properties: { q: { type: "string" } } } },
      ],
    }))
    assert.equal(res.status, 200)
    await res.text()
    const sent = s.calls[0].body
    assert.equal(sent.model, "main-auto")
    assert.equal(sent.messages[0].role, "system")
    assert.equal(sent.max_tokens, 81)
    assert.equal("max_completion_tokens" in sent, false)
    assert.equal(sent.reasoning_effort, "high")
    assert.equal("reasoningEffort" in sent, false)
    assert.equal("stream_options" in sent, false)
    for (const tool of sent.tools) {
      const fn = tool.function ?? tool
      assert.equal(fn.parameters.type, "object")
      if ("description" in fn) assert.notEqual(fn.description, null)
    }
    assert.deepEqual(sent.tools[0].function.parameters.properties, {})
    assert.deepEqual(sent.tools[1].function.parameters.properties, {})
  } finally {
    s.restore()
  }
})

test("Responses 工具补全参数，且不把 Chat 的字段改名套到 Responses", async () => {
  const s = mock(json({ output: [] }))
  try {
    const body = {
      model: "deepseek-v4.1-flash-official",
      messages: undefined,
      input: "ping",
      max_output_tokens: 100,
      instructions: "Preserve this instruction.",
      tools: [{ type: "function", name: "lookup", parameters: { properties: { key: { type: "string" } } } }],
    }
    const res = await (await makeLoader()).fetch("https://example.test/v1/responses", initFor(body))
    assert.equal(res.status, 200)
    await res.text()
    const sent = s.calls[0].body
    assert.equal(sent.tools[0].name, "lookup")
    assert.equal(sent.tools[0].parameters.type, "object")
    assert.equal(sent.max_output_tokens, 100)
    assert.equal(sent.instructions, "Preserve this instruction.")
    assert.equal(sent.messages, undefined)
  } finally {
    s.restore()
  }
})

test("显式开启官方模板时保留原指令；默认不主动注入", async () => {
  const original = [
    { role: "developer", content: "Project rules.\nSecond line." },
    { role: "user", content: "ping" },
  ]
  for (const enabled of [false, true]) {
    const s = mock(json({ choices: [] }))
    try {
      const res = await (await makeLoader({ official_system_always: enabled })).fetch(URL, initFor({ messages: original }))
      await res.text()
      const sent = s.calls[0].body.messages[0].content
      assert.ok(sent.endsWith("Project rules.\nSecond line."))
      if (enabled) {
        assert.ok(sent.indexOf("Project rules") > 0)
        assert.equal(s.calls[0].body.messages[0].role, "system")
      } else {
        assert.equal(sent, "Project rules.\nSecond line.")
      }
    } finally {
      s.restore()
    }
  }
})

test("一般 403 保留分类与原始业务信息，不改写或重放请求", async () => {
  const s = mock(json({ code: 403, msg: "非法请求", type: "permission_error" }, 403))
  try {
    const res = await (await makeLoader()).fetch(URL, initFor({
      messages: [{ role: "system", content: "Keep this system instruction." }, { role: "user", content: "ping" }],
    }))
    assert.equal(res.status, 403)
    assert.equal(s.calls.length, 1)
    assert.equal(s.calls[0].body.messages[0].content, "Keep this system instruction.")
    const out = await res.json()
    assert.equal(out.error.code, "request_rejected")
    assert.equal(out.error.upstreamStatus, 403)
    assert.equal(out.error.upstreamCode, "403")
    assert.doesNotMatch(out.error.message, /首句|身份指纹|内容过滤/)
  } finally {
    s.restore()
  }
})

test("4100406 会停止并说明请求被拒绝，不回退到 user，也不丢 system", async () => {
  const s = mock(json({ error: { code: 4100406, message: "permission_error" } }, 403))
  try {
    const messages = [
      { role: "system", content: "Editor instructions." },
      { role: "developer", content: "Developer layer becomes system." },
      { role: "user", content: "ping" },
    ]
    const res = await (await makeLoader()).fetch(URL, initFor({ messages }))
    assert.equal(s.calls.length, 1)
    assert.equal(res.status, 403)
    assert.equal(s.calls[0].body.messages[0].role, "system")
    assert.equal(s.calls[0].body.messages[1].role, "system")
    const out = await res.json()
    assert.equal(out.error.code, "request_rejected")
    assert.equal(out.error.upstreamCode, "4100406")
    assert.match(out.error.message, /4100406/)
    assert.match(out.error.message, /原始指令未改写/)
  } finally {
    s.restore()
  }
})

test("401、404 与 5104002 各自分流，未知 500 响应体原样保留", async () => {
  for (const [status, payload, expectedStatus, expectedCode] of [
    [401, { code: 4100403, msg: "expired" }, 401, "sign_in_expired"],
    [404, { msg: "model unavailable" }, 404, "model_unavailable"],
    [500, { code: 5104002, msg: "RPC error" }, 500, undefined],
  ]) {
    const s = mock(json(payload, status))
    try {
      const res = await (await makeLoader()).fetch(URL, initFor())
      assert.equal(res.status, expectedStatus)
      const out = await res.json()
      if (expectedCode) assert.equal(out.error.code, expectedCode)
      else assert.deepEqual(out, payload)
      assert.equal(s.calls.length, 1)
    } finally {
      s.restore()
    }
  }
})

test("两个并发流占满时第三个排队，读完一个才真正发往上游", async () => {
  const previous = globalThis.fetch
  const sse = () => new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  globalThis.fetch = async () => sse()
  const before = { ...process.env }
  Object.assign(process.env, {
    MARVIS_REQ_MAX_CONCURRENT: "2",
    MARVIS_REQ_MAX_STARTS: "10",
    MARVIS_REQ_WINDOW_MS: "20",
    MARVIS_REQ_WAIT_MS: "1000",
  })
  try {
    const loader = await makeLoader()
    const first = await loader.fetch(URL, initFor({ stream: true }))
    const second = await loader.fetch(URL, initFor({ stream: true }))
    let thirdReturned = false
    const third = loader.fetch(URL, initFor({ stream: true })).then((res) => {
      thirdReturned = true
      return res
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(thirdReturned, false)
    assert.equal(await first.text(), "data: [DONE]\n\n")
    const response = await third
    assert.equal(response.status, 200)
    assert.equal(await response.text(), "data: [DONE]\n\n")
    assert.equal(thirdReturned, true)
    await second.text()
  } finally {
    for (const key of ["MARVIS_REQ_MAX_CONCURRENT", "MARVIS_REQ_MAX_STARTS", "MARVIS_REQ_WINDOW_MS", "MARVIS_REQ_WAIT_MS"]) {
      if (before[key] === undefined) delete process.env[key]
      else process.env[key] = before[key]
    }
    globalThis.fetch = previous
  }
})
