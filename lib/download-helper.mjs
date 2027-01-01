#!/usr/bin/env node
/**
 * Sandbox-friendly HTTP(S) file downloader launched by the PowerShell proxy.
 *
 * The helper writes the destination from inside the same pwsh process, so the
 * original shell sandbox still applies. Progress and pause/resume/cancel
 * commands travel over a token-protected loopback bridge to the DSH Host.
 * Partial bytes and resumability metadata live next to the destination.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import zlib from 'node:zlib'
import { URL } from 'node:url'

const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_MAX_RETRIES = 4
const DEFAULT_MAX_REDIRECTS = 10
const PROGRESS_INTERVAL_MS = 180
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) DshDownloadVisual/1.0'
const PART_SUFFIX = '.dsh-dv.part'
const META_SUFFIX = '.dsh-dv.part.json'

class NonRetryableError extends Error {
  constructor(message, code = 'DOWNLOAD_FAILED') {
    super(message)
    this.name = 'NonRetryableError'
    this.code = code
    this.nonRetryable = true
  }
}

class RetryableError extends Error {
  constructor(message, code = 'NETWORK_ERROR') {
    super(message)
    this.name = 'RetryableError'
    this.code = code
    this.retryAfterMs = 0
  }
}

class CancelledError extends Error {
  constructor() {
    super('Download cancelled.')
    this.name = 'CancelledError'
  }
}

class HttpStatusError extends RetryableError {
  constructor(status, statusMessage, retryAfterMs = 0) {
    const cleanMessage = String(statusMessage || '').replace(/[\r\n]+/g, ' ').trim()
    super(`The server responded with HTTP ${status}${cleanMessage ? ` ${cleanMessage}` : ''}.`, `HTTP_${status}`)
    this.name = 'HttpStatusError'
    this.status = status
    this.retryAfterMs = retryAfterMs
    if (status < 500 && status !== 408 && status !== 425 && status !== 429) this.nonRetryable = true
  }
}

function writeErr(message) {
  try { fs.writeSync(2, `download-visual: ${message}\n`) } catch {}
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function parseRetryAfter(value) {
  if (typeof value !== 'string' || value.length === 0) return 0
  const numeric = Number(value)
  if (Number.isFinite(numeric) && numeric >= 0) return Math.min(numeric * 1000, 60_000)
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? Math.max(0, Math.min(timestamp - Date.now(), 60_000)) : 0
}

function parseContentLength(headers) {
  const raw = headers?.['content-length']
  if (typeof raw !== 'string') return null
  const first = raw.split(',', 1)[0].trim()
  if (!/^\d+$/.test(first)) return null
  const number = Number(first)
  return Number.isSafeInteger(number) && number >= 0 ? number : null
}

function parseContentRange(value) {
  if (typeof value !== 'string') return null
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(value.trim())
  if (!match) return null
  const start = Number(match[1])
  const end = Number(match[2])
  const total = match[3] === '*' ? null : Number(match[3])
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) return null
  if (total !== null && (!Number.isSafeInteger(total) || total <= end)) return null
  return { start, end, total }
}

function readMeta(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

async function writeMeta(file, value) {
  // Metadata is an optimization: losing it never blocks the actual download.
  try {
    await fsp.writeFile(file, JSON.stringify(value), 'utf8')
    return
  } catch {}
  try {
    await fsp.writeFile(file, JSON.stringify(value), 'utf8')
  } catch {}
}

function cleanHeaders(input) {
  const result = {}
  if (!input || typeof input !== 'object' || Array.isArray(input)) return result
  for (const [key, raw] of Object.entries(input)) {
    const name = String(key).trim()
    if (!name || /[\r\n]/.test(name) || raw === null || raw === undefined) continue
    const value = String(raw)
    if (/[\r\n]/.test(value)) continue
    result[name] = value
  }
  return result
}

function headerValue(headers, name) {
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value
  }
  return undefined
}

function removeHeader(headers, name) {
  const target = name.toLowerCase()
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === target) delete headers[key]
  }
}

function setHeader(headers, name, value) {
  removeHeader(headers, name)
  headers[name] = value
}

function parseCookieHeader(value) {
  const pairs = new Map()
  if (typeof value !== 'string') return pairs
  for (const item of value.split(';')) {
    const index = item.indexOf('=')
    if (index > 0) pairs.set(item.slice(0, index).trim(), item.slice(index + 1).trim())
  }
  return pairs
}

function cookieHeaderFrom(jar) {
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
}

function buildRequestHeaders(headers, offset, etag, lastModified, jar) {
  const result = {}
  for (const [key, value] of Object.entries(headers)) {
    if (['accept-encoding', 'range', 'if-range'].includes(key.toLowerCase())) continue
    result[key] = value
  }
  if (headerValue(result, 'user-agent') === undefined) result['User-Agent'] = USER_AGENT
  if (headerValue(result, 'accept') === undefined) result.Accept = '*/*'
  result['Accept-Encoding'] = 'identity'
  if (offset > 0) {
    result.Range = `bytes=${offset}-`
    const validator = etag || lastModified
    if (typeof validator === 'string' && validator.length > 0) result['If-Range'] = validator
  }
  const cookies = parseCookieHeader(headerValue(result, 'cookie'))
  for (const [name, value] of jar.entries()) cookies.set(name, value)
  removeHeader(result, 'cookie')
  if (cookies.size > 0) result.Cookie = cookieHeaderFrom(cookies)
  return result
}

function decodeBody(response, encoding) {
  const normalized = encoding.trim().toLowerCase()
  if (normalized === 'gzip' || normalized === 'x-gzip') return response.pipe(zlib.createGunzip())
  if (normalized === 'deflate') return response.pipe(zlib.createInflate())
  if (normalized === 'br' && typeof zlib.createBrotliDecompress === 'function') return response.pipe(zlib.createBrotliDecompress())
  throw new NonRetryableError(`The server used an unsupported content encoding (${normalized}).`, 'UNSUPPORTED_ENCODING')
}

/**
 * Perform one GET, following redirects manually so Range, If-Range, cookie
 * forwarding and cross-origin auth stripping stay explicit and testable.
 */
async function requestFollowing(startUrl, options) {
  let current = new URL(startUrl)
  let redirectsLeft = Math.max(0, Number(options.maxRedirects) || 0)
  const workingHeaders = { ...options.headers }
  const jar = new Map()

  for (;;) {
    const requestHeaders = buildRequestHeaders(workingHeaders, options.offset, options.etag, options.lastModified, jar)
    const response = await new Promise((resolve, reject) => {
      const transport = current.protocol === 'https:' ? https : http
      const requestOptions = {
        method: 'GET',
        headers: requestHeaders,
        signal: options.signal,
      }
      if (current.protocol === 'https:' && options.insecure) requestOptions.rejectUnauthorized = false
      const request = transport.request(current, requestOptions, resolve)
      if (options.timeoutMs > 0) {
        request.setTimeout(options.timeoutMs, () => {
          request.destroy(Object.assign(new Error('The connection timed out.'), { code: 'ETIMEDOUT' }))
        })
      }
      request.once('error', reject)
      request.end()
    })

    const status = response.statusCode ?? 0
    const location = response.headers.location
    const setCookies = response.headers['set-cookie']
    if (Array.isArray(setCookies)) {
      for (const cookie of setCookies) {
        const first = String(cookie).split(';', 1)[0]
        const index = first.indexOf('=')
        if (index > 0) jar.set(first.slice(0, index).trim(), first.slice(index + 1).trim())
      }
    }

    if ([301, 302, 303, 307, 308].includes(status) && typeof location === 'string' && redirectsLeft > 0) {
      let next
      try {
        next = new URL(location, current)
      } catch {
        response.destroy()
        throw new NonRetryableError('The server returned an invalid redirect location.', 'INVALID_REDIRECT')
      }
      response.resume()
      response.destroy()
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        throw new NonRetryableError('The server redirected to an unsupported protocol.', 'UNSUPPORTED_REDIRECT')
      }
      if (next.origin !== current.origin) {
        removeHeader(workingHeaders, 'authorization')
        removeHeader(workingHeaders, 'cookie')
        removeHeader(workingHeaders, 'proxy-authorization')
        jar.clear()
      }
      current = next
      redirectsLeft -= 1
      continue
    }

    if (options.timeoutMs > 0 && typeof response.setTimeout === 'function') {
      response.setTimeout(options.timeoutMs, () => {
        response.destroy(Object.assign(new Error('The transfer timed out.'), { code: 'ETIMEDOUT' }))
      })
    }
    return { response, status, headers: response.headers, finalUrl: current.href }
  }
}

class HostClient {
  constructor(endpoint, token) {
    if (!endpoint || !token) throw new Error('The download control bridge is not available.')
    this.base = new URL(endpoint)
    this.token = token
    this.agent = new http.Agent({ keepAlive: true })
  }

  post(pathname, body, { signal } = {}) {
    return new Promise((resolve, reject) => {
      const payload = Buffer.from(JSON.stringify(body), 'utf8')
      const request = http.request({
        hostname: this.base.hostname,
        port: this.base.port,
        path: pathname,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': payload.length,
          authorization: `Bearer ${this.token}`,
        },
        agent: this.agent,
        signal,
      }, response => {
        const chunks = []
        let size = 0
        response.on('data', chunk => {
          size += chunk.length
          if (size > 4 * 1024 * 1024) {
            request.destroy(new Error('The download host returned an oversized response.'))
            return
          }
          chunks.push(chunk)
        })
        response.on('end', () => {
          let parsed
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          } catch {
            reject(new Error(`The download host returned an unreadable response (HTTP ${response.statusCode}).`))
            return
          }
          if ((response.statusCode ?? 500) >= 400 || parsed.ok === false) {
            const error = new Error(parsed.message || parsed.error || `The download host returned HTTP ${response.statusCode}.`)
            error.status = response.statusCode ?? 500
            error.code = parsed.code
            error.fatal = parsed.fatal === true
            reject(error)
            return
          }
          resolve(parsed)
        })
      })
      request.once('error', reject)
      request.end(payload)
    })
  }

  close() {
    try { this.agent.destroy() } catch {}
  }
}

class RevisionTracker {
  constructor() {
    this.cancelled = false
    this.reason = null
    this.control = 'running'
    this.controller = new AbortController()
  }

  stop(reason) {
    if (this.cancelled) return
    this.cancelled = true
    this.reason = reason
    this.control = 'cancelled'
    try { this.controller.abort() } catch {}
  }
}

function decodeOptions() {
  const index = process.argv.indexOf('--options-b64')
  if (index < 0 || typeof process.argv[index + 1] !== 'string') {
    throw new NonRetryableError('The helper did not receive download options.', 'BAD_OPTIONS')
  }
  let parsed
  try {
    parsed = JSON.parse(Buffer.from(process.argv[index + 1], 'base64').toString('utf8'))
  } catch {
    throw new NonRetryableError('The helper options were not valid JSON.', 'BAD_OPTIONS')
  }
  if (!parsed || typeof parsed !== 'object') throw new NonRetryableError('The helper options were empty.', 'BAD_OPTIONS')
  return parsed
}

function normalizeOptions(raw) {
  let url
  try {
    url = new URL(String(raw.url ?? ''))
  } catch {
    throw new NonRetryableError('The download URL is not valid.', 'INVALID_URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new NonRetryableError('Only HTTP and HTTPS downloads are supported.', 'INVALID_URL')
  }
  if (typeof raw.out !== 'string' || raw.out.trim().length === 0) {
    throw new NonRetryableError('The download destination is missing.', 'BAD_DESTINATION')
  }
  return {
    url,
    destPath: path.resolve(raw.out),
    headers: cleanHeaders(raw.headers),
    insecure: raw.insecure === true,
    maxRedirects: Number.isFinite(Number(raw.maxRedirects))
      ? Math.max(0, Math.min(100, Math.trunc(Number(raw.maxRedirects))))
      : DEFAULT_MAX_REDIRECTS,
    failHttpError: raw.failHttpError !== false,
    timeoutMs: Number.isFinite(Number(raw.timeoutMs))
      ? Math.max(0, Math.min(24 * 60 * 60 * 1000, Math.trunc(Number(raw.timeoutMs))))
      : DEFAULT_TIMEOUT_MS,
    maxRetries: Number.isFinite(Number(raw.maxRetries))
      ? Math.max(0, Math.min(20, Math.trunc(Number(raw.maxRetries))))
      : DEFAULT_MAX_RETRIES,
    createDirs: raw.createDirs === true,
    sourceTool: typeof raw.sourceTool === 'string' ? raw.sourceTool.slice(0, 40) : 'pwsh',
  }
}

function retryDelayFor(attempt, retryAfterMs = 0) {
  const exponential = Math.min(10_000, 800 * (2 ** Math.max(0, attempt - 1)))
  return Math.max(exponential, Math.min(60_000, retryAfterMs || 0))
}

function describeError(error) {
  if (error instanceof HttpStatusError) return error.message
  if (error instanceof NonRetryableError || error instanceof RetryableError) return error.message
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
  const message = error instanceof Error ? error.message : String(error)
  if (code === 'ENOSPC') return 'There is not enough disk space to continue the download.'
  if (code === 'EACCES' || code === 'EPERM') return 'Permission was denied while writing the download.'
  if (code === 'ENOENT') return 'The download destination directory does not exist or is not writable.'
  if (code === 'EROFS') return 'The download destination is on a read-only filesystem.'
  if (code === 'EISDIR') return 'The download destination is a directory.'
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'The download host could not be resolved.'
  if (code === 'ECONNREFUSED') return 'The download host refused the connection.'
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'UND_ERR_SOCKET') return 'The connection was closed before the download finished.'
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT') return 'The download connection timed out.'
  if (code === 'CERT_HAS_EXPIRED' || code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'SELF_SIGNED_CERT_IN_CHAIN' || code === 'ERR_TLS_CERT_ALTNAME_INVALID') {
    return 'The server certificate could not be verified. Use -k / -SkipCertificateCheck only if you trust this host.'
  }
  return message || 'The download failed.'
}

function errorCodeFor(error) {
  if (error instanceof HttpStatusError) return error.code
  if (error instanceof NonRetryableError || error instanceof RetryableError) return error.code
  if (error && typeof error === 'object' && typeof error.code === 'string') return error.code
  return 'DOWNLOAD_FAILED'
}

function isRetryable(error) {
  if (error instanceof NonRetryableError) return false
  if (error instanceof HttpStatusError) return !error.nonRetryable
  if (error instanceof RetryableError) return true
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
  if (['ENOSPC', 'EACCES', 'EPERM', 'EROFS', 'ENOENT', 'EISDIR', 'ENAMETOOLONG', 'EINVAL', 'ENOTDIR'].includes(code)) return false
  if (/cert|ssl|tls/i.test(code)) return false
  if (error && typeof error === 'object' && 'nonRetryable' in error && error.nonRetryable === true) return false
  return true
}

async function writeAll(handle, buffer, position) {
  let written = 0
  while (written < buffer.length) {
    const result = await handle.write(buffer, written, buffer.length - written, position + written)
    if (!result.bytesWritten || result.bytesWritten <= 0) throw new NonRetryableError('The destination file stopped accepting data.', 'WRITE_FAILED')
    written += result.bytesWritten
  }
}

async function replaceWithPart(partPath, destPath) {
  try {
    await fsp.rename(partPath, destPath)
  } catch (error) {
    const code = error && typeof error === 'object' ? error.code : ''
    // Windows refuses MoveFileEx while another process holds the destination.
    // Removing a stale destination is only worthwhile for the explicit
    // overwrite case, which is what both IWR -OutFile and curl -o do.
    if (code === 'EPERM' || code === 'EEXIST') {
      try {
        await fsp.rm(destPath, { force: true })
        await fsp.rename(partPath, destPath)
        return
      } catch (second) {
        throw new NonRetryableError(`Could not replace the destination file: ${second.message}`, 'RENAME_FAILED')
      }
    }
    throw new NonRetryableError(`Could not move the completed download into place: ${error.message}`, 'RENAME_FAILED')
  }
}

async function main() {
  const options = normalizeOptions(decodeOptions())
  const destPath = options.destPath
  const partPath = `${destPath}${PART_SUFFIX}`
  const metaPath = `${destPath}${META_SUFFIX}`
  const parent = path.dirname(destPath)

  try {
    if (fs.statSync(destPath).isDirectory()) {
      throw new NonRetryableError('The download destination is a directory.', 'EISDIR')
    }
  } catch (error) {
    if (error instanceof NonRetryableError) throw error
    if (error && error.code !== 'ENOENT') {
      // Let the actual write surface the platform's error with context.
    }
  }

  let meta = readMeta(metaPath)
  if (typeof meta.url === 'string' && meta.url !== options.url.href) {
    await fsp.rm(partPath, { force: true }).catch(() => {})
    await fsp.rm(metaPath, { force: true }).catch(() => {})
    meta = {}
  }
  let offset = 0
  try { offset = (await fsp.stat(partPath)).size } catch {}
  let total = Number.isFinite(Number(meta.total)) && Number(meta.total) >= 0 ? Number(meta.total) : null
  let etag = typeof meta.etag === 'string' ? meta.etag : null
  let lastModified = typeof meta.lastModified === 'string' ? meta.lastModified : null
  let contentType = typeof meta.contentType === 'string' ? meta.contentType : null
  let resumable = typeof meta.resumable === 'boolean' ? meta.resumable : null

  const host = new HostClient(process.env.DSH_DV_ENDPOINT, process.env.DSH_DV_TOKEN)
  let jobId
  let attempt
  let revision
  let pollTimer
  let pollStopped = false
  let pollBusy = false
  let consecutivePollFailures = 0
  let lastReportAt = 0
  const runtime = {
    bytes: offset,
    total,
    resumable,
    contentType,
    retries: 0,
    phase: 'downloading',
    lastError: null,
  }

  try {
    const started = await host.post('/v1/start', {
      sessionId: process.env.DSH_DV_SESSION || process.env.DSH_SESSION_ID || '',
      tool: options.sourceTool,
      url: options.url.href,
      name: path.basename(destPath) || 'download',
      destination: destPath,
      bytes: offset,
      total,
      resumable,
      headers: options.headers,
      options: {
        insecure: options.insecure,
        maxRedirects: options.maxRedirects,
        failHttpError: options.failHttpError,
        timeoutMs: options.timeoutMs,
        maxRetries: options.maxRetries,
        createDirs: options.createDirs,
      },
    }, { signal: AbortSignal.timeout(8_000) })
    jobId = started.jobId
    attempt = started.attempt
    revision = new RevisionTracker()

    const report = async (extra = {}, force = false) => {
      const now = Date.now()
      if (!force && now - lastReportAt < PROGRESS_INTERVAL_MS) return
      lastReportAt = now
      try {
        await host.post('/v1/progress', {
          jobId,
          attempt,
          bytes: runtime.bytes,
          total: runtime.total,
          phase: extra.phase ?? runtime.phase,
          error: extra.error ?? runtime.lastError,
          code: extra.code,
          retries: extra.retries ?? runtime.retries,
          resumable: runtime.resumable,
          contentType: runtime.contentType,
        }, { signal: AbortSignal.timeout(4_000) })
      } catch {}
    }

    const pollOnce = async () => {
      if (pollStopped || pollBusy) return
      pollBusy = true
      try {
        const reply = await host.post('/v1/control', { jobId, attempt }, { signal: AbortSignal.timeout(5_000) })
        consecutivePollFailures = 0
        if (reply.fatal) {
          revision.stop('job-closed')
        } else if (reply.control === 'paused') {
          revision.control = 'paused'
        } else if (reply.control === 'cancelled') {
          revision.stop('user-cancelled')
        } else {
          revision.control = 'running'
        }
      } catch (error) {
        if (error && typeof error === 'object' && error.status >= 400 && error.status < 500) {
          revision.stop('job-closed')
        } else {
          consecutivePollFailures += 1
          if (consecutivePollFailures >= 8) revision.stop('host-lost')
        }
      } finally {
        pollBusy = false
      }
    }

    const schedulePoll = () => {
      if (pollStopped) return
      pollTimer = setTimeout(async () => {
        await pollOnce()
        schedulePoll()
      }, 200)
      pollTimer.unref?.()
    }
    await pollOnce()
    schedulePoll()

    const sleepInterruptible = async (ms) => {
      let remaining = ms
      while (remaining > 0) {
        if (revision.cancelled) throw new CancelledError()
        if (revision.control === 'paused') {
          await sleep(100)
          continue
        }
        const slice = Math.min(remaining, 100)
        await sleep(slice)
        remaining -= slice
      }
      if (revision.cancelled) throw new CancelledError()
    }

    let complete = false
    let finalError = null
    let finalCode = null
    let finalTotal = total

    while (!complete) {
      if (revision.cancelled) break
      // Honour a pause requested before this attempt starts.
      while (revision.control === 'paused' && !revision.cancelled) await sleep(100)
      if (revision.cancelled) break

      let response = null
      let body = null
      let handle = null
      let writeOffset = offset
      let writeMode = offset > 0 ? 'r+' : 'w'
      let attemptTotal = total
      let attemptEtag = etag
      let attemptLastModified = lastModified
      let attemptContentType = contentType
      let attemptResumable = resumable
      let encoded = false
      let openedPath = null

      try {
        runtime.phase = 'downloading'
        runtime.lastError = null
        runtime.bytes = offset
        const result = await requestFollowing(options.url, {
          headers: options.headers,
          offset,
          etag,
          lastModified,
          maxRedirects: options.maxRedirects,
          insecure: options.insecure,
          timeoutMs: options.timeoutMs,
          signal: revision.controller.signal,
        })
        response = result.response
        const status = result.status
        const responseHeaders = result.headers

        if (status === 416) {
          response.resume()
          response.destroy()
          if (total !== null && offset === total && offset > 0) {
            await fsp.rm(metaPath, { force: true }).catch(() => {})
            await replaceWithPart(partPath, destPath)
            runtime.bytes = offset
            runtime.total = total
            complete = true
            runtime.phase = 'completed'
            break
          }
          if (offset > 0) {
            await fsp.rm(partPath, { force: true }).catch(() => {})
            await fsp.rm(metaPath, { force: true }).catch(() => {})
            offset = 0
            total = null
            runtime.bytes = 0
            runtime.total = null
            etag = null
            lastModified = null
            throw new RetryableError('The server rejected the resume range; restarting from the beginning.', 'RANGE_REJECTED')
          }
          throw new HttpStatusError(status, response.statusMessage)
        }

        const encoding = String(responseHeaders['content-encoding'] || '').trim().toLowerCase()
        encoded = encoding.length > 0 && encoding !== 'identity'
        if (encoded) {
          if (offset > 0) {
            offset = 0
            writeOffset = 0
            writeMode = 'w'
            runtime.bytes = 0
            total = null
          }
          attemptTotal = null
          attemptResumable = false
        } else if (status === 206) {
          const contentRange = parseContentRange(responseHeaders['content-range'])
          if (!contentRange || contentRange.start !== offset) {
            throw new NonRetryableError('The server returned an invalid partial-content range.', 'BAD_RANGE')
          }
          attemptTotal = contentRange.total !== null ? contentRange.total : attemptTotal
          writeOffset = offset
          writeMode = offset > 0 ? 'r+' : 'w'
          const accepts = String(responseHeaders['accept-ranges'] || '').toLowerCase()
          attemptResumable = contentRange.total !== null || accepts.includes('bytes') ? true : attemptResumable
        } else if (status >= 200 && status < 300) {
          if (offset > 0) {
            // The server ignored Range and is sending the full representation.
            offset = 0
            writeOffset = 0
            writeMode = 'w'
            runtime.bytes = 0
            attemptTotal = null
            attemptEtag = null
            attemptLastModified = null
          }
          attemptTotal = parseContentLength(responseHeaders)
          const accepts = String(responseHeaders['accept-ranges'] || '').toLowerCase()
          attemptResumable = accepts.includes('bytes')
        } else if (status >= 400) {
          if (options.failHttpError) {
            response.resume()
            response.destroy()
            throw new HttpStatusError(status, response.statusMessage, parseRetryAfter(responseHeaders['retry-after']))
          }
          // curl without --fail saves error bodies; keep that behaviour.
          offset = 0
          writeOffset = 0
          writeMode = 'w'
          runtime.bytes = 0
          attemptTotal = parseContentLength(responseHeaders)
          attemptResumable = false
        } else {
          // A redirect body when redirects are disabled, or an uncommon 1xx/3xx.
          offset = 0
          writeOffset = 0
          writeMode = 'w'
          runtime.bytes = 0
          attemptTotal = parseContentLength(responseHeaders)
          attemptResumable = false
        }

        if (typeof responseHeaders.etag === 'string') attemptEtag = responseHeaders.etag
        if (typeof responseHeaders['last-modified'] === 'string') attemptLastModified = responseHeaders['last-modified']
        if (typeof responseHeaders['content-type'] === 'string') attemptContentType = responseHeaders['content-type']

        if (encoded) body = decodeBody(response, encoding)
        else body = response

        if (options.createDirs) await fsp.mkdir(parent, { recursive: true })
        if (!options.createDirs) {
          // Verify the directory exists without creating it for exact parity
          // with IWR/curl. Open gives the final authoritative answer anyway.
        }
        handle = await fsp.open(partPath, writeMode)
        openedPath = partPath
        // Make sure a 206 we asked for really starts where we think it does.
        if (writeMode === 'r+') {
          try {
            const stat = await handle.stat()
            if (stat.size < writeOffset) throw new NonRetryableError('The partial file is shorter than recorded.', 'PARTIAL_FILE_CHANGED')
          } catch (error) {
            if (error instanceof NonRetryableError) throw error
          }
        }

        total = attemptTotal
        etag = attemptEtag
        lastModified = attemptLastModified
        contentType = attemptContentType
        resumable = attemptResumable
        runtime.total = total
        runtime.resumable = resumable
        runtime.contentType = contentType
        runtime.bytes = writeOffset

        await writeMeta(metaPath, {
          url: options.url.href,
          finalUrl: result.finalUrl,
          etag,
          lastModified,
          total,
          contentType,
          resumable,
          updatedAt: Date.now(),
        })
        await report({ phase: 'downloading' }, true)

        let pausedReported = false
        for await (const chunk of body) {
          if (revision.cancelled) throw new CancelledError()
          if (revision.control === 'paused') {
            if (!pausedReported) {
              pausedReported = true
              await report({ phase: 'paused' }, true)
            }
            while (revision.control === 'paused' && !revision.cancelled) await sleep(100)
            if (revision.cancelled) throw new CancelledError()
            pausedReported = false
            await report({ phase: 'downloading' }, true)
          }
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          if (buffer.length === 0) continue
          await writeAll(handle, buffer, writeOffset)
          writeOffset += buffer.length
          offset = writeOffset
          runtime.bytes = offset
          await report({ phase: 'downloading' })
        }

        if (handle) {
          await handle.close()
          handle = null
        }
        if (total !== null && offset < total) {
          throw new RetryableError('The connection closed before all bytes were received.', 'INCOMPLETE')
        }
        if (total !== null && offset > total) {
          throw new NonRetryableError('The server sent more data than the advertised length.', 'OVERSIZED')
        }
        await fsp.rm(metaPath, { force: true }).catch(() => {})
        await replaceWithPart(partPath, destPath)
        runtime.phase = 'completed'
        runtime.bytes = offset
        runtime.total = total
        finalTotal = total
        complete = true
      } catch (error) {
        if (revision.cancelled) {
          // Cancellation wins over any I/O error caused by aborting the request.
          break
        }
        if (handle) {
          try { await handle.close() } catch {}
          handle = null
        }
        try { if (body && typeof body.destroy === 'function') body.destroy() } catch {}
        try { if (response && !response.destroyed) response.destroy() } catch {}
        // The file on disk is authoritative after an interrupted write.
        try { offset = (await fsp.stat(partPath)).size } catch { offset = 0 }
        runtime.bytes = offset
        if (!isRetryable(error) || runtime.retries >= options.maxRetries) {
          finalError = describeError(error)
          finalCode = errorCodeFor(error)
          finalTotal = runtime.total
          break
        }
        runtime.retries += 1
        runtime.phase = 'retrying'
        runtime.lastError = describeError(error)
        await report({
          phase: 'retrying',
          error: runtime.lastError,
          code: errorCodeFor(error),
          retries: runtime.retries,
        }, true)
        await sleepInterruptible(retryDelayFor(runtime.retries, error.retryAfterMs || 0))
        await report({ phase: 'downloading' }, true)
      } finally {
        try { if (handle) await handle.close() } catch {}
        try { if (response && !response.destroyed) response.destroy() } catch {}
      }
    }

    pollStopped = true
    if (pollTimer) clearTimeout(pollTimer)

    if (complete) {
      try {
        await host.post('/v1/finish', {
          jobId, attempt, status: 'completed', bytes: offset, total: finalTotal,
        }, { signal: AbortSignal.timeout(5_000) })
      } catch {}
      host.close()
      return 0
    }

    if (revision.cancelled) {
      if (revision.reason === 'host-lost' || revision.reason === 'job-closed') {
        writeErr(revision.reason === 'host-lost'
          ? 'The DSH Host stopped answering; the partial file was kept for a later resume.'
          : 'This download was superseded or closed. The partial file was kept.')
        host.close()
        return 1
      }
      await report({ phase: 'paused' }, true).catch(() => {})
      try {
        await host.post('/v1/finish', {
          jobId, attempt, status: 'cancelled', bytes: runtime.bytes, total: runtime.total,
        }, { signal: AbortSignal.timeout(5_000) })
      } catch {}
      writeErr('Download cancelled by the user; the partial file was kept for later resume.')
      host.close()
      return 2
    }

    if (finalError) writeErr(finalError)
    await report({ phase: 'retrying' }, true).catch(() => {})
    try {
      await host.post('/v1/finish', {
        jobId,
        attempt,
        status: 'failed',
        bytes: runtime.bytes,
        total: runtime.total,
        error: finalError || 'The download failed.',
        code: finalCode || 'DOWNLOAD_FAILED',
      }, { signal: AbortSignal.timeout(5_000) })
    } catch {}
    host.close()
    return 1
  } catch (error) {
    pollStopped = true
    if (pollTimer) clearTimeout(pollTimer)
    if (jobId && attempt && revision) {
      const code = errorCodeFor(error)
      const isCancel = error instanceof CancelledError || revision.cancelled
      if (!isCancel) writeErr(describeError(error))
      try {
        await host.post('/v1/finish', {
          jobId,
          attempt,
          status: isCancel ? 'cancelled' : 'failed',
          bytes: runtime.bytes,
          total: runtime.total,
          error: isCancel ? null : describeError(error),
          code: isCancel ? 'CANCELLED' : code,
        }, { signal: AbortSignal.timeout(5_000) })
      } catch {}
      host.close()
      return isCancel ? 2 : 1
    }
    host.close()
    writeErr(describeError(error))
    return 1
  }
}

let exitCode = 1
try {
  exitCode = await main()
} catch (error) {
  writeErr(describeError(error))
  exitCode = 1
}
process.exit(exitCode)
