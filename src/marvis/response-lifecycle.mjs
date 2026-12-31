function fallbackSignalError(signal) {
  return signal.reason ?? new DOMException("The operation was aborted", "AbortError")
}

/**
 * 保留 JSON / SSE 的真实类型，并把设备并发名额持有到正文结束。
 * 上游用 text/plain 承载 SSE 时，仅对请求 stream:true 的响应修正类型。
 */
export function wrapResponse(res, { release, signal, requestId, requestedStream = false }) {
  const headers = new Headers(res.headers)
  const type = (headers.get("content-type") ?? "").split(";", 1)[0].trim().toLowerCase()
  if (requestedStream && (!type || type === "text/plain")) {
    headers.set("content-type", "text/event-stream; charset=utf-8")
  }
  if (requestId) headers.set("x-marvis-request-id", requestId)
  if (!res.body) {
    release()
    return new Response(null, { status: res.status, statusText: res.statusText, headers })
  }

  const reader = res.body.getReader()
  let finished = false
  let controller
  const finish = () => {
    if (finished) return
    finished = true
    signal?.removeEventListener("abort", onAbort)
    release()
  }
  const onAbort = () => {
    const reason = fallbackSignalError(signal)
    try {
      controller?.error(reason)
    } catch {}
    reader.cancel(reason).catch(() => {})
    finish()
  }
  signal?.addEventListener("abort", onAbort, { once: true })

  const body = new ReadableStream({
    async pull(streamController) {
      controller = streamController
      if (signal?.aborted) {
        const reason = fallbackSignalError(signal)
        try {
          await reader.cancel(reason)
        } catch {}
        finish()
        streamController.error(reason)
        return
      }
      try {
        const { done, value } = await reader.read()
        if (finished) return
        if (done) {
          finish()
          streamController.close()
        } else {
          streamController.enqueue(value)
        }
      } catch (error) {
        if (finished) return
        finish()
        streamController.error(error)
      }
    },
    async cancel(reason) {
      finish()
      try {
        await reader.cancel(reason)
      } catch {}
    },
  })
  try {
    return new Response(body, { status: res.status, statusText: res.statusText, headers })
  } catch (error) {
    reader.cancel(error).catch(() => {})
    finish()
    throw error
  }
}
