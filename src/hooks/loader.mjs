import { randomUUID } from "node:crypto"

import {
  BASE_V1,
  DEFAULT_MODEL,
  DISPLAY_BY_SLOT,
  IMAGE_SLOT,
  PROVIDER,
  canonicalModelId,
  isUnavailableModel,
} from "../context.mjs"
import { llmHeaders, newResponseId } from "../marvis/protocol.mjs"
import { prependOfficialSystem } from "../marvis/system-prefix.mjs"
import { parseServedMeta, hasServedMeta, formatServedMeta } from "../marvis/served.mjs"
import { modelRouteEnabled, routeModel } from "../marvis/model-route.mjs"
import { riskCooldownRemainingMs, recordRiskBlock, clearRiskCooldown } from "../marvis/cooldown.mjs"
import { normalizeTools } from "../marvis/tool-schema.mjs"
import { prepareChatTools } from "../marvis/tool-dispatch.mjs"
import { normalizeRequestParams } from "../marvis/request-params.mjs"
import { InvalidImageError, normalizeMessages } from "../marvis/images.mjs"
import { ImageError, generateImages } from "../marvis/image.mjs"
import { createRequestGate } from "../marvis/request-gate.mjs"
import { classifyUpstreamError, isAbort } from "../marvis/errors.mjs"
import { wrapResponse } from "../marvis/response-lifecycle.mjs"
import { transientDelayMs, transientRetries, waitForAbortableDelay } from "../marvis/retry-policy.mjs"

class HeaderUnavailable extends Error {}
class DeviceCoolingDown extends Error {
  constructor(remainingMs) {
    super("设备处于风控冷却中")
    this.remainingMs = remainingMs
  }
}

function errorResponse(status, code, message, headers = {}, details = {}) {
  return new Response(JSON.stringify({ error: { type: "upstream_error", code, message, ...details } }), {
    status,
    headers: { "content-type": "application/json", ...headers },
  })
}

function responseHeader(headers, name) {
  return new Headers(headers).get(name)
}

function rawUpstreamResponse(response, text, requestHeaders) {
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  if (requestHeaders) for (const [name, value] of Object.entries(requestHeaders)) headers.set(name, value)
  return new Response(text || null, { status: response.status, statusText: response.statusText, headers })
}

function hasModelId(value) {
  return value != null && String(value) !== ""
}

function modelUnavailableResponse(id, headers) {
  const example = DISPLAY_BY_SLOT[DEFAULT_MODEL] ?? DEFAULT_MODEL
  return errorResponse(
    404,
    "model_unavailable",
    `模型「${String(id).slice(0, 120)}」已被标记为持续不可用，本次请求没有发往上游。` +
      `请重新选择一个真实模型条目，例如 ${example}。`,
    headers,
  )
}

function protocolOf(url) {
  if (/\/responses\b/.test(url)) return "responses"
  if (/\/messages\b/.test(url)) return "messages"
  return "chat"
}

function diagnostic(event) {
  if (String(process.env.MARVIS_DIAGNOSTICS ?? "").trim() === "0") return
  try {
    console.warn(`[marvis-diag] ${JSON.stringify(event)}`)
  } catch {}
}

function failureResponse(info, text, response, requestId) {
  const headers = { "x-marvis-request-id": requestId }
  const retryAfter = responseHeader(response.headers, "retry-after")
  if (retryAfter) headers["retry-after"] = retryAfter
  const details = {
    upstreamStatus: info.status,
    ...(info.upstreamCode ? { upstreamCode: info.upstreamCode } : {}),
  }
  if (info.kind === "sign_in_expired") {
    return errorResponse(401, "sign_in_expired", "Marvis 登录态已过期，请重新登录。", {
      ...headers,
      "X-Magpie-Sign-In": "expired",
    }, details)
  }
  if (info.kind === "model_unavailable") {
    return errorResponse(404, "model_unavailable", `该模型在当前账号不可用：${text.slice(0, 300)}`, headers, details)
  }
  if (info.kind === "quota_exhausted") {
    return errorResponse(429, "quota_exhausted", `Marvis 账号额度不足：${text.slice(0, 200)}`, headers, details)
  }
  if (info.kind === "rate_limited") {
    return errorResponse(429, "rate_limited", "请求过于频繁，请按 Retry-After 等待后重试。", headers, details)
  }
  if (info.kind === "request_rejected") {
    const reason = info.upstreamCode === "4100406" ? "上游以 4100406 拒绝了该请求，原始指令未改写。" : "上游拒绝了该请求。"
    return errorResponse(403, "request_rejected", `${reason}${text ? ` 原始返回：${text.slice(0, 200)}` : ""}`, headers, details)
  }
  return rawUpstreamResponse(response, text, { "x-marvis-request-id": requestId })
}

async function handleImageRequest(creds, init, url, beforeRequest) {
  if (/\/images\/edits\b/.test(url)) {
    throw new ImageError(400, "unsupported_operation", "文生图暂不支持编辑（images/edits），请用 images/generations。")
  }
  let json
  try {
    json = JSON.parse(init?.body)
  } catch {}
  if (!json || typeof json !== "object") throw new ImageError(400, "invalid_request", "图像生成请求体不是 JSON")
  const images = await generateImages(creds, {
    prompt: json.prompt, size: json.size, n: json.n, signal: init?.signal, beforeRequest,
  })
  return { created: Math.floor(Date.now() / 1000), data: images.map((image) => ({ b64_json: image.base64 })) }
}

function credsOf(auth) {
  const meta = auth?.metadata ?? {}
  return {
    openid: String(meta.openid ?? auth?.uid ?? ""),
    accessToken: String(auth?.access ?? auth?.key ?? ""),
    guid: String(meta.guid ?? ""),
    loginType: String(meta.loginType ?? "1"),
  }
}

export function loaderHook(input, options = {}) {
  const requestGate = createRequestGate()
  return async (getAuth) => {
    const initial = credsOf(await getAuth())
    if (!initial.accessToken || !initial.openid) return {}

    return {
      baseURL: BASE_V1,
      apiKey: "placeholder",
      fetch: async (target, init) => {
        const officialSystemAlways =
          input?.magpie?.option?.(PROVIDER, "official_system_always") === true
        const url = typeof target === "string" ? target : target instanceof URL ? target.href : target.url
        const isImageRequest = /\/images\/(?:generations|edits)\b/.test(url)
        if (!isImageRequest && !/\/(?:chat\/completions|messages|responses)\b(?!\/)/.test(url)) {
          return fetch(target, init)
        }

        const requestId = randomUUID()
        const requestHeaders = { "x-marvis-request-id": requestId }
        if (target instanceof Request) {
          const request = new Request(target, init)
          request.signal.throwIfAborted()
          init = {
            ...init,
            method: request.method,
            headers: request.headers,
            signal: request.signal,
            body: request.body ? await request.text() : undefined,
          }
        }
        const signal = init?.signal
        signal?.throwIfAborted()
        let creds
        try {
          creds = credsOf(await getAuth())
        } catch {
          creds = { openid: "", accessToken: "", guid: "", loginType: "" }
        }
        if (!creds.openid || !creds.accessToken || !creds.guid) {
          return errorResponse(401, "sign_in_expired", "没有可用的 Marvis 登录态，请重新登录一次。", {
            ...requestHeaders,
            "X-Magpie-Sign-In": "expired",
          })
        }

        const riskBlockedResponse = (details) => {
          const { remainingMs } = recordRiskBlock(creds.guid, "")
          const seconds = Math.max(1, Math.ceil(remainingMs / 1000))
          return errorResponse(
            403, "risk_blocked", "上游风控拦截，请等待设备冷却结束。",
            { ...requestHeaders, "retry-after": String(seconds) }, details,
          )
        }
        const checkCooldown = () => {
          signal?.throwIfAborted()
          const remainingMs = riskCooldownRemainingMs(creds.guid, "")
          if (remainingMs > 0) throw new DeviceCoolingDown(remainingMs)
        }
        const acquire = async (slotHeld = false) => {
          checkCooldown()
          const release = await requestGate.acquire(creds.guid, { signal, slotHeld })
          try {
            checkCooldown()
            return release
          } catch (error) {
            release?.()
            throw error
          }
        }
        const gateFailure = (error) => {
          if (isAbort(error, signal)) throw signal?.reason ?? error
          if (error instanceof DeviceCoolingDown) {
            const seconds = Math.max(1, Math.ceil(error.remainingMs / 1000))
            return errorResponse(
              403, "risk_blocked",
              `设备处于 4100404 风控冷却中，还剩约 ${Math.ceil(seconds / 60)} 分钟。冷却期内所有账号都不会请求上游。`,
              { ...requestHeaders, "retry-after": String(seconds) },
            )
          }
          if (error?.code === "request_busy") {
            return errorResponse(429, "request_busy", "同一设备的请求排队超时，请稍后重试。", {
              ...requestHeaders, "retry-after": "1",
            })
          }
          throw error
        }

        if (isImageRequest) {
          const started = Date.now()
          let release
          const beforeRequest = async () => {
            const slot = await acquire(Boolean(release))
            if (slot) release = slot
          }
          try {
            const result = await handleImageRequest(creds, init, url, beforeRequest)
            clearRiskCooldown(creds.guid, "", started)
            return Response.json(result, { headers: requestHeaders })
          } catch (error) {
            if (isAbort(error, signal)) throw signal?.reason ?? error
            if (error instanceof DeviceCoolingDown || error?.code === "request_busy") return gateFailure(error)
            if (!(error instanceof ImageError)) {
              return errorResponse(502, "image_failed", "文生图失败：" + error.message, requestHeaders)
            }
            if (error.code === "risk_blocked") return riskBlockedResponse(error.details)
            return errorResponse(error.status, error.code, error.message, {
              ...requestHeaders,
              ...(error.signIn ? { "X-Magpie-Sign-In": error.signIn } : {}),
              ...(error.retryAfter ? { "retry-after": error.retryAfter } : {}),
            }, error.details)
          } finally {
            release?.()
          }
        }

        const protocol = protocolOf(url)
        let body = init?.body
        let requestJson = null
        let requestedStream = false
        let toolMapping = null
        if (typeof body === "string") {
          let parsed = null
          try {
            parsed = JSON.parse(body)
          } catch {}
          if (parsed && typeof parsed === "object") {
            let json = protocol === "chat" ? normalizeRequestParams(parsed) : parsed
            const canonical = canonicalModelId(json.model)
            if (canonical === IMAGE_SLOT) {
              return errorResponse(404, "model_unavailable", `${IMAGE_SLOT} 是图像生成模型，请在 Magpie 的图像生成里选择它。`, requestHeaders)
            }
            if (canonical !== json.model) json = { ...json, model: canonical }
            if (hasModelId(json.model) && isUnavailableModel(json.model)) return modelUnavailableResponse(json.model, requestHeaders)
            const tools = normalizeTools(json.tools)
            if (tools !== json.tools) json = { ...json, tools }
            const dispatch = protocol === "chat" ? prepareChatTools(json) : null
            if (dispatch) {
              json = dispatch.request
              toolMapping = dispatch.mapping
            }
            const fetchImage = (imageUrl, options) => fetch(imageUrl, {
              ...options,
              signal: signal ? AbortSignal.any([signal, options.signal]) : options.signal,
            })
            try {
              checkCooldown()
              const messages = await normalizeMessages(json.messages, fetchImage)
              if (messages !== json.messages) json = { ...json, messages }
              const input = await normalizeMessages(json.input, fetchImage)
              if (input !== json.input) json = { ...json, input }
            } catch (error) {
              signal?.throwIfAborted()
              if (error instanceof DeviceCoolingDown) return gateFailure(error)
              if (error instanceof InvalidImageError) {
                return errorResponse(400, "invalid_image", `图片输入无效：${error.message}`, requestHeaders)
              }
              throw error
            }
            if (officialSystemAlways) json = prependOfficialSystem(json)
            requestJson = json
            requestedStream = json.stream === true
            if (json !== parsed) body = JSON.stringify(json)
          }
        }

        const callUpstream = async (payload) => {
          let headers
          try {
            const payloadModel = requestJson?.model || DEFAULT_MODEL
            const payloadMessages = Array.isArray(requestJson?.messages) ? requestJson.messages : []
            let responseId = ""
            let routeMeta = null
            if (modelRouteEnabled() && payloadModel === "main-auto") {
              responseId = newResponseId()
              routeMeta = await routeModel(creds, {
                model: payloadModel,
                messages: payloadMessages,
                agentTag: process.env.MARVIS_AGENT_TAG || "main",
                responseId,
              })
            }
            headers = await llmHeaders(creds, {
              model: payloadModel,
              ...(responseId ? { responseId } : {}),
              ...(routeMeta?.modelLevel ? { modelLevel: routeMeta.modelLevel } : {}),
              ...(routeMeta?.experimentId ? { experimentId: routeMeta.experimentId } : {}),
            })
          } catch (error) {
            throw new HeaderUnavailable(error?.message ?? String(error))
          }
          const ours = new Set(Object.keys(headers).map((key) => key.toLowerCase()))
          const merged = {}
          const incoming = init?.headers
          if (incoming && typeof incoming.forEach === "function" && !Array.isArray(incoming)) {
            incoming.forEach((value, key) => {
              if (!ours.has(String(key).toLowerCase())) merged[key] = value
            })
          } else if (Array.isArray(incoming)) {
            for (const [key, value] of incoming) {
              if (!ours.has(String(key).toLowerCase())) merged[key] = value
            }
          } else {
            for (const [key, value] of Object.entries(incoming ?? {})) {
              if (!ours.has(String(key).toLowerCase())) merged[key] = value
            }
          }
          Object.assign(merged, headers)
          if (payload !== init?.body) {
            for (const key of Object.keys(merged)) {
              if (["content-length", "content-encoding"].includes(key.toLowerCase())) delete merged[key]
            }
          }
          checkCooldown()
          return fetch(url, { ...init, body: payload, headers: merged })
        }

        const maxAttempts = 1 + transientRetries()
        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          const queueStarted = Date.now()
          let release
          try {
            release = await acquire()
          } catch (error) {
            return gateFailure(error)
          }
          const queuedMs = Date.now() - queueStarted

          let response
          const started = Date.now()
          try {
            response = await callUpstream(body)
          } catch (error) {
            release()
            if (error instanceof DeviceCoolingDown) return gateFailure(error)
            if (isAbort(error, signal)) throw signal?.reason ?? error
            const headerFailure = error instanceof HeaderUnavailable
            diagnostic({
              requestId, attempt, protocol, model: requestJson?.model ?? null,
              queuedMs, durationMs: Date.now() - started, kind: headerFailure ? "header_unavailable" : "network_error",
            })
            if (!headerFailure && attempt < maxAttempts) {
              await waitForAbortableDelay(transientDelayMs(attempt, null), signal)
              continue
            }
            return errorResponse(
              503,
              headerFailure ? "header_unavailable" : "upstream_unreachable",
              `${headerFailure ? "请求头构造失败" : "连不上 Marvis 网关"}：${error?.message ?? error}`,
              { "x-marvis-request-id": requestId },
            )
          }

          const meta = parseServedMeta(response.headers)
          if (hasServedMeta(meta) && process.env.MARVIS_LOG_SERVED !== "0") {
            console.warn(`[marvis-served] requestId=${requestId} ${formatServedMeta(meta)}`)
          }
          const event = {
            requestId, attempt, protocol, model: requestJson?.model ?? null,
            actualModel: meta.actualModel || null, routedModel: meta.routedModel || null,
            queuedMs, status: response.status,
          }
          if (response.ok) {
            clearRiskCooldown(creds.guid, "", started)
            diagnostic({
              ...event, durationMs: Date.now() - started, kind: "success",
            })
            try {
              return wrapResponse(response, { release, signal, requestId, requestedStream, toolMapping })
            } catch (error) {
              release()
              throw error
            }
          }

          let text = ""
          try {
            text = await response.text()
          } catch (error) {
            release()
            if (isAbort(error, signal)) throw signal?.reason ?? error
            return errorResponse(502, "upstream_read_failed", `读取上游错误响应失败：${error?.message ?? error}`, {
              "x-marvis-request-id": requestId,
            })
          }
          release()
          const info = classifyUpstreamError(response.status, text, response.headers)
          diagnostic({
            ...event, durationMs: Date.now() - started, kind: info.kind, upstreamCode: info.upstreamCode,
          })
          if (info.kind === "risk_blocked") {
            return riskBlockedResponse({ upstreamStatus: info.status, upstreamCode: info.upstreamCode })
          }
          if (info.kind === "transient" && attempt < maxAttempts) {
            const delay = transientDelayMs(attempt, info)
            if (delay !== null) {
              await waitForAbortableDelay(delay, signal)
              continue
            }
          }
          return failureResponse(info, text, response, requestId)
        }
        return errorResponse(503, "upstream_unavailable", "上游暂时不可用，有限重试已结束。", {
          "x-marvis-request-id": requestId,
        })
      },
    }
  }
}

export { DEFAULT_MODEL, credsOf }
