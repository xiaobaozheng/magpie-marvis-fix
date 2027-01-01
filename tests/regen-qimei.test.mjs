import test, { after, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const DIR = mkdtempSync(join(tmpdir(), "marvis-risk-"))
process.env.MARVIS_USKEY_MODE = "offline"
process.env.MARVIS_COOLDOWN_FILE = join(DIR, "cooldown.json")
process.env.MARVIS_DIAGNOSTICS = "0"
process.env.MARVIS_LOG_SERVED = "0"
process.env.MARVIS_QIMEI36 = "a".repeat(36)

const { loaderHook } = await import("../src/hooks/loader.mjs")
const { riskCooldownRemainingMs, resetCooldownState } = await import("../src/marvis/cooldown.mjs")
const AUTH = {
  access: "offline-test",
  uid: "0".repeat(32),
  metadata: { openid: "1".repeat(32), guid: "3".repeat(32), loginType: "1" },
}
const URL = "https://example.test/v1/chat/completions"

beforeEach(() => resetCooldownState())
after(() => rmSync(DIR, { recursive: true, force: true }))

function risk() {
  return new Response(JSON.stringify({ code: 4100404, msg: "请求被风控拦截" }), {
    status: 403,
    headers: { "content-type": "application/json" },
  })
}

test("旧开关无法恢复自动换凭证或风控重试", async () => {
  let generated = 0
  let calls = 0
  const previous = globalThis.fetch
  globalThis.fetch = async () => {
    calls += 1
    return risk()
  }
  try {
    const input = { magpie: { option: () => true } }
    const loader = await loaderHook(input, {}, { generate: async () => { generated += 1 } })(async () => AUTH)
    const res = await loader.fetch(URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "deepseek-v4.1-flash-official",
        messages: [{ role: "user", content: "ping" }],
      }),
    })
    assert.equal(res.status, 403)
    assert.equal((await res.json()).error.code, "risk_blocked")
    assert.equal(calls, 1)
    assert.equal(generated, 0)
  } finally {
    globalThis.fetch = previous
  }
})

test("4100404 立即记录设备冷却，同一设备的后续请求不再出网", async () => {
  let calls = 0
  const previous = globalThis.fetch
  globalThis.fetch = async () => {
    calls += 1
    return risk()
  }
  try {
    const loader = await loaderHook({}, {})(async () => AUTH)
    const init = {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "deepseek-v4.1-flash-official",
        messages: [{ role: "user", content: "ping" }],
      }),
    }
    const first = await loader.fetch(URL, init)
    assert.equal((await first.json()).error.code, "risk_blocked")
    assert.ok(riskCooldownRemainingMs(AUTH.metadata.guid) > 0)
    const second = await loader.fetch(URL, init)
    assert.equal(second.status, 403)
    assert.equal((await second.json()).error.code, "risk_blocked")
    assert.equal(calls, 1)
  } finally {
    globalThis.fetch = previous
  }
})
