const DEFAULT_MAX_CONCURRENT = 2
const DEFAULT_WINDOW_MS = 5_000
const DEFAULT_MAX_STARTS = 2
const DEFAULT_WAIT_MS = 10_000

function positiveEnv(name, fallback, env) {
  const value = Number(env[name])
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback
}

export function gateConfig(env = process.env) {
  return {
    maxConcurrent: positiveEnv("MARVIS_REQ_MAX_CONCURRENT", DEFAULT_MAX_CONCURRENT, env),
    windowMs: positiveEnv("MARVIS_REQ_WINDOW_MS", DEFAULT_WINDOW_MS, env),
    maxStarts: positiveEnv("MARVIS_REQ_MAX_STARTS", DEFAULT_MAX_STARTS, env),
    waitMs: positiveEnv("MARVIS_REQ_WAIT_MS", DEFAULT_WAIT_MS, env),
  }
}

function abortReason(signal) {
  return signal.reason ?? new DOMException("The operation was aborted", "AbortError")
}

function busyError() {
  const error = new Error("请求闸门等待超时")
  error.code = "request_busy"
  return error
}

/**
 * 同一设备的排队闸门。一次 acquire 是一条真实上游尝试；流结束或被取消才 release。
 * 并发名额限制正在传输的响应，发起窗口限制短时间内创建的尝试数。
 */
export function createRequestGate(config = gateConfig()) {
  const devices = new Map()

  function stateOf(key) {
    let state = devices.get(key)
    if (!state) {
      state = { active: 0, starts: [], waiters: [], wakeTimer: null }
      devices.set(key, state)
    }
    return state
  }

  function prune(state, now = Date.now()) {
    while (state.starts.length && state.starts[0] <= now - config.windowMs) state.starts.shift()
  }

  function clearWake(state) {
    if (state.wakeTimer) clearTimeout(state.wakeTimer)
    state.wakeTimer = null
  }

  function release(key) {
    const state = stateOf(key)
    let released = false
    return () => {
      if (released) return
      released = true
      state.active = Math.max(0, state.active - 1)
      pump(key)
    }
  }

  // 生图任务从提交到下载一直持有并发名额，后续请求只需等待发起窗口。
  function reserve(state, key, slotHeld) {
    state.starts.push(Date.now())
    if (slotHeld) return
    state.active += 1
    return release(key)
  }

  function settle(state, key, waiter) {
    if (waiter.done) return
    waiter.done = true
    clearTimeout(waiter.timer)
    waiter.signal?.removeEventListener("abort", waiter.onAbort)
    const index = state.waiters.indexOf(waiter)
    if (index >= 0) state.waiters.splice(index, 1)
    waiter.resolve(reserve(state, key, waiter.slotHeld))
  }

  function pump(key, now = Date.now()) {
    const state = stateOf(key)
    prune(state, now)
    while (state.waiters.length && state.starts.length < config.maxStarts) {
      const next = state.active < config.maxConcurrent ? state.waiters[0] : state.waiters.find((w) => w.slotHeld)
      if (!next) break
      settle(state, key, next)
    }
    clearWake(state)
    if (!state.waiters.length) {
      if (!state.active && !state.starts.length) devices.delete(key)
      return
    }
    if (state.starts.length >= config.maxStarts) {
      const due = Math.max(1, state.starts[0] + config.windowMs - now + 1)
      state.wakeTimer = setTimeout(() => {
        state.wakeTimer = null
        pump(key)
      }, due)
      state.wakeTimer.unref?.()
    }
  }

  async function acquire(key, { signal, slotHeld = false } = {}) {
    if (signal?.aborted) throw abortReason(signal)
    const state = stateOf(key)
    prune(state)
    if (!state.waiters.length && (slotHeld || state.active < config.maxConcurrent) && state.starts.length < config.maxStarts) {
      return reserve(state, key, slotHeld)
    }

    return new Promise((resolve, reject) => {
      const waiter = { resolve, done: false, signal, slotHeld, timer: null, onAbort: null }
      const remove = () => {
        waiter.done = true
        clearTimeout(waiter.timer)
        signal?.removeEventListener("abort", waiter.onAbort)
        const index = state.waiters.indexOf(waiter)
        if (index >= 0) state.waiters.splice(index, 1)
        clearWake(state)
        pump(key)
      }
      waiter.timer = setTimeout(() => {
        if (waiter.done) return
        remove()
        reject(busyError())
      }, config.waitMs)
      waiter.onAbort = () => {
        if (waiter.done) return
        const reason = abortReason(signal)
        remove()
        reject(reason)
      }
      signal?.addEventListener("abort", waiter.onAbort, { once: true })
      state.waiters.push(waiter)
      pump(key)
    })
  }

  return { acquire, stats: (key) => ({ active: stateOf(key).active, starts: [...stateOf(key).starts] }) }
}
