import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DownloadManager } from '../lib/manager.js'
import { startInternalBridge } from '../lib/internal-bridge.js'
import { startTestServer } from './support-server.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const HELPER = path.join(HERE, '..', 'lib', 'download-helper.mjs')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(check, timeoutMs = 12_000, intervalMs = 50) {
  const started = Date.now()
  let last
  while (Date.now() - started < timeoutMs) {
    last = await check()
    if (last) return last
    await sleep(intervalMs)
  }
  throw new Error(`Timed out waiting for condition; last value: ${String(last)}`)
}

async function makeHarness(server, stateDirName = 'one') {
  const stateDir = path.join(os.tmpdir(), `dsh-dv-test-${process.pid}-${Date.now()}-${stateDirName}`)
  fs.mkdirSync(stateDir, { recursive: true })
  const manager = new DownloadManager({ stateDir, helperPath: HELPER })
  await manager.init()
  const token = 'test-token-' + Math.random().toString(36).slice(2)
  const bridge = await startInternalBridge(manager, token)
  manager.setBridge(bridge.endpoint, token)
  let lastStderr = ''
  function run(url, out, options = {}) {
    const payload = {
      url,
      out,
      headers: {},
      maxRedirects: 10,
      insecure: false,
      failHttpError: true,
      timeoutMs: 10_000,
      maxRetries: 3,
      createDirs: false,
      sourceTool: 'pwsh',
      ...options,
    }
    const logPath = path.join(stateDir, `helper-${Date.now()}-${Math.random().toString(16).slice(2)}.log`)
    const logFd = fs.openSync(logPath, 'w')
    const child = spawn(process.execPath, [HELPER, '--options-b64', Buffer.from(JSON.stringify(payload)).toString('base64')], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        DSH_DV_ENDPOINT: bridge.endpoint,
        DSH_DV_TOKEN: token,
        DSH_DV_SESSION: 'test-session',
      },
      // Piped stdio is blocked inside the DSH Windows workspace sandbox. A
      // regular file descriptor lets this test run under that same sandbox.
      stdio: ['ignore', 'ignore', logFd],
    })
    fs.closeSync(logFd)
    const done = new Promise(resolve => child.once('exit', (code, signal) => {
      try { lastStderr = fs.readFileSync(logPath, 'utf8').slice(-4000) } catch {}
      resolve({ code, signal })
    }))
    return { child, done, get stderr() { return lastStderr } }
  }
  return {
    manager, bridge, stateDir, run,
    async dispose() {
      await bridge.close().catch(() => {})
      manager.dispose()
      try { fs.rmSync(stateDir, { recursive: true, force: true }) } catch {}
    },
  }
}

test('downloads through the helper and records live progress', async () => {
  const server = await startTestServer()
  const h = await makeHarness(server, 'happy')
  try {
    const out = path.join(h.stateDir, 'out', 'file.bin')
    fs.mkdirSync(path.dirname(out), { recursive: true })
    const run = h.run(`${server.baseUrl}/file.bin`, out, { headers: { 'X-Download-Test': 'yes' } })
    const exit = await run.done
    assert.equal(exit.code, 0, run.stderr)
    const jobs = h.manager.listForSession('test-session')
    assert.equal(jobs.length, 1)
    assert.equal(jobs[0].status, 'completed')
    assert.equal(jobs[0].bytes, server.files['/file.bin'].length)
    assert.equal(jobs[0].percent, 100)
    assert.equal(jobs[0].contentType, 'application/octet-stream')
    assert.deepEqual(fs.readFileSync(out), server.files['/file.bin'])
    assert.equal(fs.existsSync(out + '.dsh-dv.part'), false)
    assert.equal(fs.existsSync(out + '.dsh-dv.part.json'), false)
    const request = server.state.requests.find(item => item.path === '/file.bin')
    assert.equal(request.headers['x-download-test'], 'yes')
  } finally {
    await h.dispose()
    await server.close()
  }
})

test('uses Range after a dropped connection and completes the resumed file', async () => {
  const server = await startTestServer()
  const h = await makeHarness(server, 'retry')
  try {
    const out = path.join(h.stateDir, 'drop-once.bin')
    const run = h.run(`${server.baseUrl}/drop-once.bin`, out, { maxRetries: 3 })
    const exit = await run.done
    assert.equal(exit.code, 0, run.stderr)
    const job = h.manager.listForSession('test-session')[0]
    assert.equal(job.status, 'completed')
    assert.ok(job.retries >= 1)
    assert.ok(server.state.rangeHeaders.some(item => item.path === '/drop-once.bin'))
    assert.deepEqual(fs.readFileSync(out), server.files['/drop-once.bin'])
  } finally {
    await h.dispose()
    await server.close()
  }
})

test('pauses, resumes and completes a throttled download', async () => {
  const server = await startTestServer()
  const h = await makeHarness(server, 'pause')
  try {
    const out = path.join(h.stateDir, 'slow.bin')
    const run = h.run(`${server.baseUrl}/slow.bin`, out, { maxRetries: 2 })
    const job = await waitFor(() => {
      const current = h.manager.listForSession('test-session')[0]
      return current && current.bytes > 96 * 1024 && current.status === 'downloading' ? current : null
    })
    const paused = h.manager.action(job.id, 'pause')
    assert.equal(paused.ok, true)
    assert.equal(paused.job.status, 'paused')
    await waitFor(() => h.manager.listForSession('test-session')[0].status === 'paused')
    // Let the helper observe the control change at its next poll boundary.
    await sleep(450)
    const bytesAfterPause = h.manager.listForSession('test-session')[0].bytes
    await sleep(500)
    const bytesStillPaused = h.manager.listForSession('test-session')[0].bytes
    assert.ok(bytesStillPaused - bytesAfterPause < 40 * 1024, `paused download kept moving: ${bytesAfterPause} -> ${bytesStillPaused}`)
    const resumed = h.manager.action(job.id, 'resume')
    assert.equal(resumed.ok, true)
    const exit = await run.done
    assert.equal(exit.code, 0, run.stderr)
    const done = h.manager.listForSession('test-session')[0]
    assert.equal(done.status, 'completed')
    assert.deepEqual(fs.readFileSync(out), server.files['/slow.bin'])
  } finally {
    await h.dispose()
    await server.close()
  }
})

test('reports HTTP failures without leaving a final file', async () => {
  const server = await startTestServer()
  const h = await makeHarness(server, 'fail')
  try {
    const out = path.join(h.stateDir, 'missing.bin')
    const run = h.run(`${server.baseUrl}/missing.bin`, out, { maxRetries: 0 })
    const exit = await run.done
    assert.notEqual(exit.code, 0)
    const job = h.manager.listForSession('test-session')[0]
    assert.equal(job.status, 'failed')
    assert.equal(job.errorCode, 'HTTP_404')
    assert.equal(fs.existsSync(out), false)
    assert.ok(run.stderr.includes('404'))
    assert.equal(job.canDismiss, true)
    const dismissed = h.manager.action(job.id, 'dismiss')
    assert.equal(dismissed.ok, true)
    assert.equal(h.manager.listForSession('test-session').length, 0)
  } finally {
    await h.dispose()
    await server.close()
  }
})

test('retries transient server failures', async () => {
  const server = await startTestServer()
  const h = await makeHarness(server, 'retry503')
  try {
    const out = path.join(h.stateDir, 'retry.bin')
    const run = h.run(`${server.baseUrl}/retry.bin`, out, { maxRetries: 3 })
    const exit = await run.done
    assert.equal(exit.code, 0, run.stderr)
    const job = h.manager.listForSession('test-session')[0]
    assert.equal(job.status, 'completed')
    assert.equal(job.retries, 1)
    assert.deepEqual(fs.readFileSync(out), server.files['/file.bin'])
  } finally {
    await h.dispose()
    await server.close()
  }
})

test('restart marks an unfinished job interrupted and retry resumes from the partial file', async () => {
  const server = await startTestServer()
  const h = await makeHarness(server, 'resume-after-restart')
  try {
    const out = path.join(h.stateDir, 'slow.bin')
    const run = h.run(`${server.baseUrl}/slow.bin`, out, { maxRetries: 2 })
    await waitFor(() => {
      const current = h.manager.listForSession('test-session')[0]
      return current && current.bytes > 100 * 1024
    })
    run.child.kill()
    await run.done.catch(() => {})
    h.manager.dispose()
    await h.bridge.close()

    const manager2 = new DownloadManager({ stateDir: h.stateDir, helperPath: HELPER })
    await manager2.init()
    const before = manager2.listForSession('test-session')[0]
    assert.equal(before.status, 'interrupted')
    assert.equal(before.canDismiss, true)
    assert.ok(before.bytes > 0)
    const token2 = 'test-token-' + Math.random().toString(36).slice(2)
    const bridge2 = await startInternalBridge(manager2, token2)
    manager2.setBridge(bridge2.endpoint, token2)
    const retry = manager2.action(before.id, 'retry')
    assert.equal(retry.ok, true, retry.message)
    const after = await waitFor(() => {
      const current = manager2.listForSession('test-session')[0]
      const live = manager2.isLive(current)
      return current.status === 'completed' || (!live && current.status === 'failed') ? current : null
    }, 15_000)
    assert.equal(after.status, 'completed', after.error || 'resume did not complete')
    assert.ok(after.retries >= 0)
    assert.deepEqual(fs.readFileSync(out), server.files['/slow.bin'])
    await bridge2.close()
    manager2.dispose()
  } finally {
    await h.dispose()
    await server.close()
  }
})

test('a server that ignores Range restarts cleanly instead of corrupting the file', async () => {
  const server = await startTestServer()
  const h = await makeHarness(server, 'norange')
  try {
    const out = path.join(h.stateDir, 'no-range.bin')
    const run = h.run(`${server.baseUrl}/no-range.bin`, out, { maxRetries: 1 })
    // Pause/resume during the live process is enough to exercise the
    // server-ignores-Range branch when the connection is dropped: trigger a
    // redirect-free plain download and let the helper see Range from a retry.
    await waitFor(() => {
      const current = h.manager.listForSession('test-session')[0]
      return current && current.bytes > 30 * 1024
    })
    const job = h.manager.listForSession('test-session')[0]
    h.manager.action(job.id, 'pause')
    await sleep(250)
    h.manager.action(job.id, 'resume')
    const exit = await run.done
    assert.equal(exit.code, 0, run.stderr)
    const done = h.manager.listForSession('test-session')[0]
    assert.equal(done.status, 'completed')
    assert.deepEqual(fs.readFileSync(out), server.files['/no-range.bin'])
  } finally {
    await h.dispose()
    await server.close()
  }
})

test('authorization headers are never persisted and need a rerun after restart', async () => {
  const server = await startTestServer()
  const h = await makeHarness(server, 'secrets')
  try {
    const out = path.join(h.stateDir, 'slow-auth.bin')
    const run = h.run(`${server.baseUrl}/slow.bin`, out, {
      maxRetries: 1,
      headers: { Authorization: 'Bearer local-test-secret', 'X-Public': 'kept-out-too' },
    })
    const job = await waitFor(() => {
      const current = h.manager.listForSession('test-session')[0]
      return current && current.bytes > 60 * 1024 ? current : null
    })
    assert.equal(job.hasSensitiveHeaders, true)
    const rawJob = h.manager.jobs.get(job.id)
    assert.deepEqual(rawJob.safeHeaders, {})
    const persisted = fs.readFileSync(path.join(h.stateDir, 'jobs.json'), 'utf8')
    assert.equal(persisted.includes('local-test-secret'), false)
    const cancel = h.manager.action(job.id, 'cancel')
    assert.equal(cancel.ok, true)
    const exit = await run.done
    assert.equal(exit.code, 2, run.stderr)
    await waitFor(() => h.manager.listForSession('test-session')[0].status === 'cancelled')
    h.manager.dispose()
    await h.bridge.close()

    const manager2 = new DownloadManager({ stateDir: h.stateDir, helperPath: HELPER })
    await manager2.init()
    const reloaded = manager2.listForSession('test-session')[0]
    assert.equal(reloaded.status, 'cancelled')
    assert.equal(reloaded.hasSensitiveHeaders, true)
    assert.equal(reloaded.resumeNeedsCredentials, true)
    assert.equal(reloaded.canRetry, false)
    manager2.dispose()
  } finally {
    await h.dispose()
    await server.close()
  }
})
