import test from "node:test"
import assert from "node:assert/strict"

import { staticModels } from "../src/context.mjs"
import { mergeModels } from "../src/hooks/config.mjs"

test("旧 fix 0.4.2 的八项无 id 数组按历史顺序迁移，第三项仍是 main-auto", () => {
  const defaults = staticModels()
  const oldArray = Array.from({ length: 8 }, (_, index) => ({
    limit: { context: 12345 + index },
  }))
  const merged = mergeModels(defaults, oldArray)
  assert.equal(merged.auto.apiId, "main-auto")
  assert.equal(merged.auto.limit.context, 12347)
  assert.equal(merged["deepseek-v4-flash-volcengine"].limit.context, 12348)
  assert.equal(merged["deepseek-v4.1-flash-router"].limit.context, defaults["deepseek-v4.1-flash-router"].limit.context)
  assert.equal(Object.keys(merged).length, 15)
})

test("旧 pigman18 0.4.8 的十一项数组保留原 main-auto 位置，不误套新目录", () => {
  const defaults = staticModels()
  const oldArray = Array.from({ length: 11 }, () => ({}))
  oldArray[5] = { limit: { context: 22222 } }
  const merged = mergeModels(defaults, oldArray)
  assert.equal(merged.auto.limit.context, 22222)
  assert.equal(merged["deepseek-v4-flash-official"].limit.context, defaults["deepseek-v4-flash-official"].limit.context)
})

test("迁移后再合并一次保持模型数量、ID 与覆盖值", () => {
  const defaults = staticModels()
  const legacy = Array.from({ length: 8 }, () => ({}))
  legacy[2] = { limit: { context: 33333 } }
  const once = mergeModels(defaults, legacy)
  const twice = mergeModels(defaults, once)
  assert.equal(Object.keys(twice).length, 15)
  assert.equal(twice.auto.apiId, "main-auto")
  assert.equal(twice.auto.limit.context, 33333)
  assert.deepEqual(Object.keys(twice), Object.keys(once))
  assert.deepEqual(twice, once)
})

test("缺少 apiId 的 auto 别名只保留一个条目，不产生 main-auto 副本", () => {
  const defaults = staticModels()
  const merged = mergeModels(defaults, { auto: { name: "mine", limit: { context: 44444 } } })
  assert.equal(merged.auto.name, "mine")
  assert.equal(merged.auto.apiId, "main-auto")
  assert.equal(merged.auto.limit.context, 44444)
  assert.equal(merged["main-auto"], undefined)
  assert.equal(Object.keys(merged).length, 15)
})

test("旧数组里的数字 id 按历史位置解释，不套用当前模型目录", () => {
  const defaults = staticModels()
  const oldArray = Array.from({ length: 8 }, (_, index) => ({ id: String(index) }))
  oldArray[2].limit = { context: 55555 }
  const merged = mergeModels(defaults, oldArray)
  assert.equal(merged.auto.limit.context, 55555)
  assert.equal(merged.auto.apiId, "main-auto")
})

test("未知长度数组仍能凭明确 apiId 保留自定义模型", () => {
  const defaults = staticModels()
  const merged = mergeModels(defaults, [{ apiId: "my-model", name: "我的模型" }])
  assert.equal(merged["my-model"].apiId, "my-model")
  assert.equal(merged["my-model"].name, "我的模型")
})

test("未知长度且没有名称的旧数组会提示用户，不静默猜测", () => {
  const defaults = staticModels()
  const warnings = []
  const originalWarn = console.warn
  console.warn = (line) => warnings.push(String(line))
  try {
    const merged = mergeModels(defaults, [{ limit: { context: 1234 } }])
    assert.equal(Object.hasOwn(merged, "auto"), true)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /旧模型数组长度为 1.*无法安全迁移/)
  } finally {
    console.warn = originalWarn
  }
})
