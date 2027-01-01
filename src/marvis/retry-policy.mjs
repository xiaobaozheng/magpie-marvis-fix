export function transientRetries(env = process.env) {
  const parsed = Number(env.MARVIS_TRANSIENT_RETRIES)
  return Number.isFinite(parsed) ? Math.max(0, Math.min(3, Math.floor(parsed))) : 1
}

export function transientDelayMs(attempt, classification, env = process.env) {
  const fallback = 250 * 2 ** Math.max(0, attempt - 1)
  const max = Number(env.MARVIS_MAX_RETRY_WAIT_MS)
  const cap = Number.isFinite(max) && max >= 0 ? max : 5_000
  // 等待预算不足时把原始响应交还宿主，不能截短服务端要求的等待时间。
  if (classification?.kind === "transient" && classification.waitMs > 0) {
    return classification.waitMs > cap ? null : classification.waitMs
  }
  return Math.min(cap, fallback)
}

export function waitForAbortableDelay(delay, signal) {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError"))
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError"))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, Math.max(0, delay))
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}
