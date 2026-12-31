import test, { after, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const DIR = mkdtempSync(join(tmpdir(), "marvis-reliability-"))
process.env.MARVIS_USKEY_MODE = "offline"
process.env.MARVIS_QIMEI36 = "a".repeat(36)
process.env.MARVIS_COOLDOWN_FILE = join(DIR, "cooldown.json")
process.env.MARVIS_DIAGNOSTICS = "0"
process.env.MARVIS_LOG_SERVED = "0"
process.env.MARVIS_MAX_RETRY_WAIT_MS = "0"
delete process.env.MARVIS_REQ_MAX_CONCURRENT
delete process.env.MARVIS_REQ_MAX_STARTS
delete process.env.MARVIS_REQ_WINDOW_MS
delete process.env.MARVIS_REQ_WAIT_MS

const { loaderHook } = await import("../src/hooks/loader.mjs")
const { createRequestGate } = await import("../src/marvis/request-gate.mjs")
const { resetCooldownState } = await import("../src/marvis/cooldown.mjs")
const AUTH = {
  access: "secret-access-token",
  uid: "0".repeat(32),
  metadata: { openid: "1".repeat(32), guid: "4".repeat(32), loginType: "1" },
}
const URL = "https://example.test/v1/chat/completions"
const IMAGE_URL = "https://example.test/v1/images/generations"
const imageInit = { method: "POST", body: JSON.stringify({ prompt: "a tree" }) }

beforeEach(() => resetCooldownState())
after(() => rmSync(DIR, { recursive: true, force: true }))

async function loader() {
  return loaderHook({}, {})(async () => AUTH)
}

function init({ stream = false, prompt = "prompt canary", signal } = {}) {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "deepseek-v4.1-flash-official",
      stream,
      messages: [{ role: "user", content: prompt }],
    }),
    signal,
  }
}

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })

function withFetch(handler) {
  const previous = globalThis.fetch
  let calls = 0
  globalThis.fetch = async (url, options) => {
    calls += 1
    return handler(calls, options)
  }
  return { calls: () => calls, restore: () => { globalThis.fetch = previous } }
}

test("保留 JSON 类型，只把请求 stream:true 的 text/plain SSE 修正为事件流", async () => {
  const previous = globalThis.fetch
  try {
    globalThis.fetch = async (_url, options) => {
      const stream = JSON.parse(options.body).stream
      return new Response(stream ? "data: [DONE]\n\n" : '{"choices":[]}', {
        headers: { "content-type": "text/plain" },
      })
    }
    let res = await (await loader()).fetch(URL, init())
    assert.equal(res.headers.get("content-type"), "text/plain")
    assert.equal(await res.text(), '{"choices":[]}')
    res = await (await loader()).fetch(URL, init({ stream: true }))
    assert.equal(res.headers.get("content-type"), "text/event-stream; charset=utf-8")
    assert.equal(await res.text(), "data: [DONE]\n\n")

    globalThis.fetch = async () => json({ choices: [] })
    res = await (await loader()).fetch(URL, init())
    assert.equal(res.headers.get("content-type"), "application/json")
    assert.match(res.headers.get("x-marvis-request-id"), /^[0-9a-f-]{36}$/)
    assert.deepEqual(await res.json(), { choices: [] })
  } finally {
    globalThis.fetch = previous
  }
})

test("用户取消进行中的 fetch 直接抛 AbortError，不包装成 503", async () => {
  const previous = globalThis.fetch
  const controller = new AbortController()
  let started
  const ready = new Promise((resolve) => { started = resolve })
  globalThis.fetch = async (_url, options) => {
    started()
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true })
    })
  }
  try {
    const pending = (await loader()).fetch(URL, init({ signal: controller.signal }))
    await ready
    controller.abort(new DOMException("user stop", "AbortError"))
    await assert.rejects(pending, (error) => error.name === "AbortError" && error.message === "user stop")
  } finally {
    globalThis.fetch = previous
  }
})

test("临时 502 被有限重试，第二次 429 保留最终状态与 Retry-After", async () => {
  const s = withFetch((n) =>
    n === 1
      ? json({ code: 502, msg: "gateway" }, 502, { "retry-after": "0" })
      : json({ error: { code: 429, message: "slow down" } }, 429, { "retry-after": "19" }),
  )
  try {
    const res = await (await loader()).fetch(URL, init())
    assert.equal(s.calls(), 2)
    assert.equal(res.status, 429)
    assert.equal(res.headers.get("retry-after"), "19")
    const out = await res.json()
    assert.equal(out.error.code, "rate_limited")
    assert.equal(out.error.upstreamStatus, 429)
    assert.equal(out.error.upstreamCode, "429")
  } finally {
    s.restore()
  }
})

test("连接抖动重试后返回成功；连续 503 最多重试一次并保留原响应", async () => {
  let s = withFetch((n) => {
    if (n === 1) throw new TypeError("socket closed")
    return json({ choices: [] })
  })
  try {
    const res = await (await loader()).fetch(URL, init())
    assert.equal(res.status, 200)
    assert.equal(s.calls(), 2)
    await res.text()
  } finally {
    s.restore()
  }

  const raw = { code: 503, msg: "maintenance" }
  s = withFetch(() => json(raw, 503))
  try {
    const res = await (await loader()).fetch(URL, init())
    assert.equal(s.calls(), 2)
    assert.equal(res.status, 503)
    assert.deepEqual(await res.json(), raw)
  } finally {
    s.restore()
  }
})

test("排队请求被取消时不占用名额，也不增加上游调用", async () => {
  const previous = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  }
  Object.assign(process.env, {
    MARVIS_REQ_MAX_CONCURRENT: "2",
    MARVIS_REQ_MAX_STARTS: "10",
    MARVIS_REQ_WINDOW_MS: "20",
    MARVIS_REQ_WAIT_MS: "1000",
  })
  try {
    const client = await loader()
    const first = await client.fetch(URL, init({ stream: true }))
    const second = await client.fetch(URL, init({ stream: true }))
    const controller = new AbortController()
    const third = client.fetch(URL, init({ stream: true, signal: controller.signal }))
    const rejected = assert.rejects(third, (error) => error.name === "AbortError")
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(calls, 2)
    controller.abort(new DOMException("leave queue", "AbortError"))
    await rejected
    assert.equal(calls, 2)
    await first.text()
    await second.text()
  } finally {
    for (const key of ["MARVIS_REQ_MAX_CONCURRENT", "MARVIS_REQ_MAX_STARTS", "MARVIS_REQ_WINDOW_MS", "MARVIS_REQ_WAIT_MS"]) delete process.env[key]
    globalThis.fetch = previous
  }
})

test("直接取消返回的 Response body 会释放并发名额", async () => {
  const previous = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  }
  Object.assign(process.env, {
    MARVIS_REQ_MAX_CONCURRENT: "2",
    MARVIS_REQ_MAX_STARTS: "10",
    MARVIS_REQ_WINDOW_MS: "20",
    MARVIS_REQ_WAIT_MS: "1000",
  })
  try {
    const client = await loader()
    const first = await client.fetch(URL, init({ stream: true }))
    const second = await client.fetch(URL, init({ stream: true }))
    const third = client.fetch(URL, init({ stream: true }))
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(calls, 2)
    await first.body.cancel("consumer stopped")
    const response = await third
    assert.equal(calls, 3)
    await response.text()
    await second.text()
  } finally {
    for (const key of ["MARVIS_REQ_MAX_CONCURRENT", "MARVIS_REQ_MAX_STARTS", "MARVIS_REQ_WINDOW_MS", "MARVIS_REQ_WAIT_MS"]) delete process.env[key]
    globalThis.fetch = previous
  }
})

test("读取流期间取消 signal 会中止正文、抛 AbortError 并释放并发名额", async () => {
  const previous = globalThis.fetch
  let calls = 0
  let upstreamCancelled = false
  globalThis.fetch = async () => {
    calls += 1
    if (calls > 1) return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("data: first\n\n"))
        },
        cancel() {
          upstreamCancelled = true
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    )
  }
  Object.assign(process.env, {
    MARVIS_REQ_MAX_CONCURRENT: "1",
    MARVIS_REQ_MAX_STARTS: "10",
    MARVIS_REQ_WINDOW_MS: "20",
    MARVIS_REQ_WAIT_MS: "1000",
  })
  try {
    const client = await loader()
    const abort = new AbortController()
    const first = await client.fetch(URL, init({ stream: true, signal: abort.signal }))
    const reader = first.body.getReader()
    const chunk = await reader.read()
    assert.equal(chunk.done, false)
    const second = client.fetch(URL, init({ stream: true }))
    assert.equal(calls, 1)
    abort.abort(new DOMException("stop reading", "AbortError"))
    await assert.rejects(reader.read(), (error) => error.name === "AbortError" && error.message === "stop reading")
    const response = await second
    assert.equal(upstreamCancelled, true)
    assert.equal(calls, 2)
    await response.text()
  } finally {
    for (const key of ["MARVIS_REQ_MAX_CONCURRENT", "MARVIS_REQ_MAX_STARTS", "MARVIS_REQ_WINDOW_MS", "MARVIS_REQ_WAIT_MS"]) delete process.env[key]
    globalThis.fetch = previous
  }
})

test("Request 入口与 URL + init 共用请求归一、流式响应和取消逻辑", async (t) => {
  let sent
  const s = withFetch((_call, options) => {
    sent = options
    return new Response("data: [DONE]\n\n")
  })
  t.after(s.restore)
  const client = await loader()
  const controller = new AbortController()
  const request = new Request(URL, init({ stream: true, signal: controller.signal }))
  const response = await client.fetch(request)
  assert.equal(sent.method, "POST")
  assert.equal(JSON.parse(sent.body).stream, true)
  assert.match(response.headers.get("content-type"), /event-stream/)
  controller.abort()
  await assert.rejects(response.text(), { name: "AbortError" })
  assert.equal(s.calls(), 1)
})

test("宿主取消下载中的图片输入时，终止下载且不提交对话", async (t) => {
  const controller = new AbortController()
  let downloadSignal
  const s = withFetch((_call, options) => {
    downloadSignal = options.signal
    controller.abort()
    throw controller.signal.reason
  })
  t.after(s.restore)
  const options = init({ signal: controller.signal })
  const body = JSON.parse(options.body)
  body.messages[0].content = [{ type: "image_url", image_url: { url: "https://93.184.216.34/a.png" } }]
  options.body = JSON.stringify(body)
  const client = await loader()
  await assert.rejects(client.fetch(URL, options), { name: "AbortError" })
  assert.equal(downloadSignal.aborted, true)
  assert.equal(s.calls(), 1)
})

test("生图后续操作受发起窗口限制，并发名额已满时也能完成并释放给对话", async () => {
  const gate = createRequestGate({ maxConcurrent: 1, maxStarts: 1, windowMs: 30, waitMs: 2000 })
  const release = await gate.acquire("device")
  const waiting = gate.acquire("device")
  const firstStart = gate.stats("device").starts[0]
  await gate.acquire("device", { slotHeld: true })
  const active = gate.stats("device")
  assert.equal(active.active, 1)
  assert.equal(active.starts.length, 1)
  assert.ok(active.starts[0] >= firstStart + 30)
  release()
  const done = await waiting
  done()
  assert.equal(gate.stats("device").active, 0)
})

test("并发请求迟到的成功响应不能清掉新冷却，冷却中的请求直接返回", async (t) => {
  const started = Promise.withResolvers()
  const pending = Promise.withResolvers()
  const s = withFetch((call) => {
    if (call === 1) {
      started.resolve()
      return pending.promise
    }
    return json({ code: 4100404 }, 403)
  })
  t.after(s.restore)
  const client = await loader()
  const slow = client.fetch(URL, init())
  await started.promise
  const blocked = await client.fetch(URL, init())
  assert.equal(blocked.status, 403)
  pending.resolve(json({ choices: [] }))
  await (await slow).json()
  const next = await client.fetch(IMAGE_URL, imageInit)
  assert.equal((await next.json()).error.code, "risk_blocked")
  assert.ok(next.headers.get("x-marvis-request-id"))
  assert.equal(s.calls(), 2)
})

test("生图排队期间另一请求触发 4100404，取得名额后仍停止提交", async (t) => {
  process.env.MARVIS_REQ_MAX_CONCURRENT = "1"
  t.after(() => { delete process.env.MARVIS_REQ_MAX_CONCURRENT })
  const started = Promise.withResolvers()
  const pending = Promise.withResolvers()
  const s = withFetch(() => {
    started.resolve()
    return pending.promise
  })
  t.after(s.restore)
  const client = await loader()
  const first = client.fetch(URL, init())
  await started.promise
  const queued = client.fetch(IMAGE_URL, imageInit)
  await new Promise((resolve) => setImmediate(resolve))
  pending.resolve(json({ code: 4100404 }, 403))
  assert.equal((await first).status, 403)
  const response = await queued
  assert.equal(s.calls(), 1)
  assert.equal(response.status, 403)
  assert.ok(Number(response.headers.get("retry-after")) > 0)
  assert.ok(response.headers.get("x-marvis-request-id"))
})

test("生图提交的 429 保留等待时间与业务码，4100404 返回设备冷却时长", async (t) => {
  const s = withFetch((call) => call === 1
    ? json({ error: { code: 429 } }, 429, { "retry-after": "29" })
    : json({ code: 4100404 }, 403))
  t.after(s.restore)
  const client = await loader()
  const limited = await client.fetch(IMAGE_URL, imageInit)
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get("retry-after"), "29")
  assert.ok(limited.headers.get("x-marvis-request-id"))
  const { error } = await limited.json()
  assert.equal(error.code, "rate_limited")
  assert.equal(error.upstreamCode, "429")
  const blocked = await client.fetch(IMAGE_URL, imageInit)
  assert.equal(blocked.status, 403)
  assert.equal(blocked.headers.get("retry-after"), "600")
  assert.equal((await blocked.json()).error.upstreamCode, "4100404")
  assert.equal(s.calls(), 2)
})

test("重试收到嵌套的 401，保留登录失效标记与业务码", async (t) => {
  const s = withFetch((call) => call === 1
    ? json({}, 502)
    : json({ code: 401, error: { errCode: 4100403 } }, 401))
  t.after(s.restore)
  const response = await (await loader()).fetch(URL, init())
  assert.equal(response.status, 401)
  assert.equal(response.headers.get("x-magpie-sign-in"), "expired")
  assert.equal((await response.json()).error.upstreamCode, "4100403")
  assert.equal(s.calls(), 2)
})

test("临时错误的 Retry-After 超过等待上限时原样返回，不提前重试", async (t) => {
  const s = withFetch(() => json({ code: 503 }, 503, { "retry-after": "60" }))
  t.after(s.restore)
  const response = await (await loader()).fetch(URL, init())
  assert.equal(s.calls(), 1)
  assert.equal(response.status, 503)
  assert.equal(response.headers.get("retry-after"), "60")
  assert.deepEqual(await response.json(), { code: 503 })
})

test("结构化拒绝码优先于错误说明中的其他数字，不误记设备冷却", async (t) => {
  const s = withFetch(() => json({ code: 403, error: { code: 4100406, msg: "see also 4100404" } }, 403))
  t.after(s.restore)
  for (const [url, options] of [[URL, init()], [IMAGE_URL, imageInit]]) {
    const response = await (await loader()).fetch(url, options)
    const { error } = await response.json()
    assert.equal(error.code, "request_rejected")
    assert.equal(error.upstreamCode, "4100406")
  }
  assert.equal(s.calls(), 2)
})

test("重复触发 4100404 时 Retry-After 反映升级后的完整冷却时长", async () => {
  const s = withFetch(() => json({ code: 4100404, msg: "风控拦截" }, 403))
  const originalNow = Date.now
  const started = originalNow()
  try {
    Date.now = () => started
    const first = await (await loader()).fetch(URL, init())
    await first.text()
    assert.equal(first.status, 403)
    assert.equal(first.headers.get("retry-after"), "600")

    Date.now = () => started + 10 * 60_000 + 1
    const second = await (await loader()).fetch(URL, init())
    await second.text()
    assert.equal(second.status, 403)
    assert.equal(second.headers.get("retry-after"), "1200")
    assert.equal(s.calls(), 2)
  } finally {
    Date.now = originalNow
    s.restore()
  }
})

test("诊断记录有请求关联与分类，不包含提示词、密码或设备标识", async () => {
  const s = withFetch(() => json({ code: 4100406, msg: "permission_error" }, 403, {
    "marvis-actual-model": "actual-slot", "marvis-routed-model": "routed-slot",
  }))
  const warnings = []
  const originalWarn = console.warn
  console.warn = (line) => warnings.push(String(line))
  const old = process.env.MARVIS_DIAGNOSTICS
  process.env.MARVIS_DIAGNOSTICS = "1"
  try {
    const res = await (await loader()).fetch(URL, init({ prompt: "prompt canary" }))
    const out = await res.json()
    const log = warnings.join("\n")
    const requestId = res.headers.get("x-marvis-request-id")
    assert.equal(out.error.upstreamCode, "4100406")
    assert.ok(requestId)
    assert.match(log, new RegExp(requestId))
    assert.match(log, /"kind":"request_rejected"/)
    assert.match(log, /"actualModel":"actual-slot"/)
    assert.match(log, /"routedModel":"routed-slot"/)
    assert.doesNotMatch(log, /prompt canary|secret-access-token|4{32}/)
  } finally {
    console.warn = originalWarn
    if (old === undefined) delete process.env.MARVIS_DIAGNOSTICS
    else process.env.MARVIS_DIAGNOSTICS = old
    s.restore()
  }
})
