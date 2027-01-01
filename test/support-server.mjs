import http from 'node:http'

function payload(size, seed) {
  const buffer = Buffer.alloc(size)
  let value = seed >>> 0
  for (let index = 0; index < size; index += 1) {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0
    buffer[index] = value >>> 24
  }
  return buffer
}

export async function startTestServer() {
  const files = {
    '/file.bin': payload(384 * 1024 + 77, 11),
    '/slow.bin': payload(1024 * 1024, 29),
    '/no-range.bin': payload(220 * 1024, 41),
    '/drop-once.bin': payload(512 * 1024, 53),
    '/etag.bin': payload(96 * 1024, 67),
  }
  const state = {
    requests: [],
    rangeHeaders: [],
    dropRequests: 0,
    retryRequests: 0,
    slowDelayMs: 28,
    slowChunkSize: 32 * 1024,
    closed: false,
  }

  const server = http.createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname
    state.requests.push({ path: pathname, range: request.headers.range || null, headers: request.headers })
    if (typeof request.headers.range === 'string') state.rangeHeaders.push({ path: pathname, range: request.headers.range })

    const send = (status, headers, body) => {
      response.writeHead(status, headers)
      if (body && body.length > 0) response.end(body)
      else response.end()
    }

    if (pathname === '/redirect.bin') {
      response.writeHead(302, { location: '/file.bin' })
      response.end()
      return
    }
    if (pathname === '/missing.bin') {
      send(404, { 'content-type': 'text/plain' }, Buffer.from('not here'))
      return
    }
    if (pathname === '/unauthorized.bin') {
      send(401, { 'content-type': 'text/plain', 'www-authenticate': 'Basic realm="test"' }, Buffer.from('no'))
      return
    }
    if (pathname === '/retry.bin') {
      state.retryRequests += 1
      if (state.retryRequests === 1) {
        send(503, { 'content-type': 'text/plain', 'retry-after': '0' }, Buffer.from('busy'))
        return
      }
      const body = files['/file.bin']
      send(200, { 'content-type': 'application/octet-stream', 'content-length': body.length, etag: '"retry"' }, body)
      return
    }
    if (pathname === '/etag.bin') {
      const body = files['/etag.bin']
      send(200, {
        'content-type': 'application/octet-stream',
        'content-length': body.length,
        'accept-ranges': 'bytes',
        etag: '"etag-v1"',
        'last-modified': 'Wed, 24 Dec 2025 00:00:00 GMT',
      }, body)
      return
    }
    if (pathname === '/drop-once.bin') {
      const body = files['/drop-once.bin']
      const range = request.headers.range
      if (!range) {
        state.dropRequests += 1
        response.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': body.length,
          'accept-ranges': 'bytes',
          etag: '"drop-once"',
        })
        const cut = Math.floor(body.length / 2)
        response.write(body.subarray(0, cut), () => {
          setTimeout(() => {
            try { request.socket.destroy() } catch {}
          }, 30)
        })
        return
      }
    }
    let body = files[pathname]
    if (!body) {
      send(404, { 'content-type': 'text/plain' }, Buffer.from('unknown'))
      return
    }
    const allowRange = pathname !== '/no-range.bin'
    const throttle = pathname === '/slow.bin' || pathname === '/no-range.bin'
    let start = 0
    let status = 200
    const headers = {
      'content-type': 'application/octet-stream',
      etag: `"${pathname.replace(/\W/g, '')}-v1"`,
      'last-modified': 'Wed, 24 Dec 2025 00:00:00 GMT',
    }
    if (allowRange) headers['accept-ranges'] = 'bytes'
    const range = request.headers.range
    if (allowRange && typeof range === 'string') {
      const match = /^bytes=(\d+)-$/.exec(range)
      if (match) {
        start = Number(match[1])
        if (start >= body.length) {
          send(416, { 'content-range': `bytes */${body.length}` }, Buffer.alloc(0))
          return
        }
        status = 206
        headers['content-range'] = `bytes ${start}-${body.length - 1}/${body.length}`
      }
    }
    const remaining = body.subarray(start)
    headers['content-length'] = remaining.length
    response.writeHead(status, headers)
    if (!throttle) {
      response.end(remaining)
      return
    }
    let cursor = 0
    let timer = null
    const pump = () => {
      if (state.closed || response.destroyed) return
      if (cursor >= remaining.length) {
        response.end()
        return
      }
      const next = Math.min(remaining.length, cursor + state.slowChunkSize)
      response.write(remaining.subarray(cursor, next))
      cursor = next
      timer = setTimeout(pump, state.slowDelayMs)
    }
    response.on('close', () => { if (timer) clearTimeout(timer) })
    pump()
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    files,
    state,
    async close() {
      state.closed = true
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(() => resolve()))
    },
  }
}
