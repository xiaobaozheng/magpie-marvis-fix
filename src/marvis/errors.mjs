const BUSINESS_ERRORS = {
  "4100403": "sign_in_expired",
  "4100404": "risk_blocked",
  "4100406": "request_rejected",
  "4130001": "model_unavailable",
  "4100402": "model_unavailable",
  "3000001": "quota_exhausted",
}
const MODEL = /model.*not (found|exist|allowed|available)|no such model|不支持.*模型|模型.*(不存在|未开通|不可用)|无效模型\s*id/i

function collectCodes(value, depth = 0, found = []) {
  if (!value || typeof value !== "object" || depth > 3) return found
  for (const key of ["code", "errcode", "errCode"]) {
    const code = value[key]
    if (typeof code === "number" || (typeof code === "string" && /^-?\d+$/.test(code))) found.push(String(code))
  }
  for (const child of [value.error, value.data, value.response]) {
    if (child && typeof child === "object") collectCodes(child, depth + 1, found)
  }
  return found
}

/** 原始业务码优先于 HTTP 文字，正文只在解析不出结构化错误码时补充判断。 */
export function extractUpstreamCodes(text) {
  try {
    return [...new Set(collectCodes(JSON.parse(text)))]
  } catch {
    return []
  }
}

function retryAfterMs(headers, now = Date.now()) {
  const value = headers?.get?.("retry-after")
  if (!value) return 0
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, Math.ceil(seconds * 1000))
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - now) : 0
}

export function classifyUpstreamError(status, text, headers) {
  const codes = extractUpstreamCodes(text)
  // 外层 code 常是 HTTP 状态，实际业务码在 error / data / response 中。
  const businessCode = codes.find((code) => BUSINESS_ERRORS[code])
  const specificCode = businessCode ?? codes.find((code) => code !== String(status) && code !== "0")
  const textCode = specificCode ? undefined : /\b(410040[2346]|4130001|3000001)\b/.exec(text)?.[1]
  const upstreamCode = specificCode ?? textCode ?? codes[0] ?? null
  const waitMs = retryAfterMs(headers)
  const result = (kind, code = kind) => ({ kind, code, status, codes, upstreamCode, waitMs })

  if (BUSINESS_ERRORS[upstreamCode]) return result(BUSINESS_ERRORS[upstreamCode])
  if (status === 401) return result("sign_in_expired")
  if (status === 402) return result("quota_exhausted")
  if (status === 404) return result("model_unavailable")
  if (status === 429) return result("rate_limited")
  if (!specificCode) {
    if (/登录态过期|未登录/.test(text)) return result("sign_in_expired")
    if (/风控拦截/.test(text)) return result("risk_blocked")
    if (MODEL.test(text)) return result("model_unavailable")
    if (/token\s*不足|额度不足/i.test(text)) return result("quota_exhausted")
  }
  if (status === 403) return result("request_rejected")
  if ([408, 502, 503, 504].includes(status)) return result("transient", "upstream_unavailable")
  if (status >= 500) return result("upstream_error")
  if (status >= 400) return result("invalid_request")
  return result("unknown", "upstream_error")
}

export function isAbort(error, signal) {
  return signal?.aborted || error?.name === "AbortError" || error?.name === "TimeoutError"
}
