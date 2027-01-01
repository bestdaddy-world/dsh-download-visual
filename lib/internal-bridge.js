/**
 * Private loopback HTTP bridge used by download helper processes.
 *
 * Only local helper processes know the random bearer token and ephemeral
 * loopback port. Browser traffic uses the authenticated DSH Connection routes
 * instead; these two channels never overlap.
 */
import http from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { ManagerError } from './manager.js'

const MAX_BODY_BYTES = 4 * 1024 * 1024

function writeJson(response, status, value) {
  if (response.headersSent || response.destroyed) return
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  response.end(body)
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new ManagerError('BODY_TOO_LARGE', 'The request body is too large.', 413))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (size === 0) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new ManagerError('BAD_JSON', 'The request body is not valid JSON.', 400))
      }
    })
    request.on('error', reject)
  })
}

function authorized(request, token) {
  const value = request.headers.authorization
  if (typeof value !== 'string') return false
  const expected = `Bearer ${token}`
  const givenBuffer = Buffer.from(value, 'utf8')
  const expectedBuffer = Buffer.from(expected, 'utf8')
  return givenBuffer.length === expectedBuffer.length && timingSafeEqual(givenBuffer, expectedBuffer)
}

export async function startInternalBridge(manager, token, { host = '127.0.0.1', log = () => {} } = {}) {
  const server = http.createServer(async (request, response) => {
    try {
      if (request.method !== 'POST') {
        writeJson(response, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: 'POST required.' })
        return
      }
      if (!authorized(request, token)) {
        writeJson(response, 401, { ok: false, code: 'UNAUTHORIZED', message: 'Helper authentication failed.' })
        return
      }
      const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
      const body = await readJson(request)
      if (pathname === '/v1/start') {
        const value = manager.recordStart(body)
        writeJson(response, 200, { ok: true, ...value })
        return
      }
      if (pathname === '/v1/control') {
        const value = manager.recordControl(String(body.jobId ?? ''), body.attempt)
        writeJson(response, value.ok ? 200 : (value.fatal ? 409 : 400), value)
        return
      }
      if (pathname === '/v1/progress') {
        manager.recordProgress(body)
        writeJson(response, 200, { ok: true })
        return
      }
      if (pathname === '/v1/finish') {
        const value = manager.recordFinish(body)
        writeJson(response, 200, { ok: true, ...value })
        return
      }
      writeJson(response, 404, { ok: false, code: 'NOT_FOUND', message: 'Unknown helper endpoint.' })
    } catch (error) {
      if (error instanceof ManagerError) {
        writeJson(response, error.status, { ok: false, code: error.code, message: error.message })
        return
      }
      log('internal bridge request failed', error)
      writeJson(response, 500, { ok: false, code: 'INTERNAL_ERROR', message: 'The download host failed to handle the request.' })
    }
  })
  server.on('clientError', (error, socket) => {
    log('internal bridge client error', error)
    try { socket.destroy() } catch {}
  })
  await new Promise((resolve, reject) => {
    const onError = error => reject(error)
    server.once('error', onError)
    server.listen(0, host, () => {
      server.off('error', onError)
      resolve()
    })
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  const endpoint = `http://${host}:${port}`
  return {
    endpoint,
    port,
    async close() {
      server.closeAllConnections?.()
      await new Promise(resolve => {
        server.close(() => resolve())
        setTimeout(resolve, 800).unref?.()
      })
    },
  }
}
