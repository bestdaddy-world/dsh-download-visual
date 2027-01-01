import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DownloadManager } from '../lib/manager.js'
import { startInternalBridge } from '../lib/internal-bridge.js'
import { startTestServer } from './support-server.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const HELPER = path.join(ROOT, 'lib', 'download-helper.mjs')
const PROXY = path.join(ROOT, 'lib', 'download-proxy.ps1')
const POWERSHELL = process.env.SystemRoot
  ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : ''

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(check, timeoutMs = 12_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await check()
    if (value) return value
    await sleep(60)
  }
  throw new Error('Timed out waiting for condition')
}

function quotePs(value) {
  return String(value).replace(/'/g, "''")
}

async function makeProxyHarness(name) {
  const dir = path.join(HERE, `.tmp-proxy-${process.pid}-${Date.now()}-${name}`)
  fs.mkdirSync(dir, { recursive: true })
  const manager = new DownloadManager({ stateDir: dir, helperPath: HELPER })
  await manager.init()
  const token = 'proxy-token-' + Math.random().toString(36).slice(2)
  const bridge = await startInternalBridge(manager, token)
  manager.setBridge(bridge.endpoint, token)

  async function runPowerShell(userCommand, timeoutMs = 20_000) {
    const logFile = path.join(dir, `pwsh-${Date.now()}-${Math.random().toString(16).slice(2)}.log`)
    const fd = fs.openSync(logFile, 'w')
    const env = {
      ...process.env,
      DSH_DV_ENDPOINT: bridge.endpoint,
      DSH_DV_TOKEN: token,
      DSH_DV_SESSION: 'test-session',
      DSH_DV_HELPER_PATH: HELPER,
    }
    const script = [
      `$ErrorActionPreference = 'Stop'`,
      `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)`,
      `$env:DSH_DV_HELPER_PATH = '${quotePs(HELPER)}'`,
      `Get-Content -Raw -Encoding UTF8 -LiteralPath '${quotePs(PROXY)}' | Invoke-Expression`,
      userCommand,
    ].join('\n')
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const child = spawn(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      cwd: dir,
      env,
      stdio: ['ignore', 'ignore', fd],
      windowsHide: true,
    })
    fs.closeSync(fd)
    const timer = setTimeout(() => { try { child.kill() } catch {} }, timeoutMs)
    const exit = await new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })))
    clearTimeout(timer)
    const output = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : ''
    return { ...exit, output }
  }

  return {
    dir,
    manager,
    bridge,
    runPowerShell,
    async dispose() {
      await bridge.close().catch(() => {})
      manager.dispose()
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
    },
  }
}

const windowsOnly = process.platform !== 'win32' || !fs.existsSync(POWERSHELL)

test('PowerShell Invoke-WebRequest is intercepted without changing the command', { skip: windowsOnly }, async () => {
  const server = await startTestServer()
  const h = await makeProxyHarness('iwr')
  try {
    const out = path.join(h.dir, 'iwr.bin')
    const command = `Invoke-WebRequest -Uri '${server.baseUrl}/file.bin' -OutFile '${quotePs(out)}' -UseBasicParsing -Headers @{ 'X-Preamble-Test' = 'iwr' }`
    const result = await h.runPowerShell(command)
    assert.equal(result.code, 0, result.output)
    const job = h.manager.listForSession('test-session')[0]
    assert.ok(job, `no job recorded; output: ${result.output}`)
    assert.equal(job.status, 'completed', job.error || result.output)
    assert.equal(job.bytes, server.files['/file.bin'].length)
    assert.deepEqual(fs.readFileSync(out), server.files['/file.bin'])
    const request = server.state.requests.find(item => item.path === '/file.bin')
    assert.equal(request.headers['x-preamble-test'], 'iwr')
  } finally {
    await h.dispose()
    await server.close()
  }
})

test('PowerShell curl.exe flags are intercepted and forwarded', { skip: windowsOnly }, async () => {
  const server = await startTestServer()
  const h = await makeProxyHarness('curl')
  try {
    const out = path.join(h.dir, 'curl.bin')
    const command = `curl.exe -L --fail -sS -o '${quotePs(out)}' -H 'X-Preamble-Test: curl' '${server.baseUrl}/redirect.bin'`
    const result = await h.runPowerShell(command)
    assert.equal(result.code, 0, result.output)
    const job = h.manager.listForSession('test-session')[0]
    assert.ok(job, `no job recorded; output: ${result.output}`)
    assert.equal(job.status, 'completed', job.error || result.output)
    assert.deepEqual(fs.readFileSync(out), server.files['/file.bin'])
    const request = server.state.requests.find(item => item.path === '/file.bin')
    assert.equal(request.headers['x-preamble-test'], 'curl')
  } finally {
    await h.dispose()
    await server.close()
  }
})

test('unsupported PowerShell download shapes fall through to the original command', { skip: windowsOnly }, async () => {
  const server = await startTestServer()
  const h = await makeProxyHarness('fallback')
  try {
    const out = path.join(h.dir, 'fallback.bin')
    // POST is intentionally outside the managed GET-to-file subset. The real
    // PowerShell cmdlet/curl must run, and no download job may be recorded.
    const command = `curl.exe -sS -X POST -o '${quotePs(out)}' '${server.baseUrl}/file.bin'`
    const result = await h.runPowerShell(command)
    assert.equal(result.code, 0, result.output)
    assert.equal(h.manager.listForSession('test-session').length, 0)
    assert.ok(fs.existsSync(out))
    assert.deepEqual(fs.readFileSync(out), server.files['/file.bin'])
  } finally {
    await h.dispose()
    await server.close()
  }
})

test('Start-BitsTransfer download shape is intercepted when the cmdlet exists', { skip: windowsOnly }, async () => {
  const server = await startTestServer()
  const h = await makeProxyHarness('bits')
  try {
    const out = path.join(h.dir, 'bits.bin')
    const command = `if (-not (Get-Command Start-BitsTransfer -ErrorAction SilentlyContinue)) { Write-Output 'BITS_UNAVAILABLE'; exit 0 }; Start-BitsTransfer -Source '${server.baseUrl}/file.bin' -Destination '${quotePs(out)}' -DisplayName 'download-visual test' -TransferType Download`
    const result = await h.runPowerShell(command, 30_000)
    if (result.output.includes('BITS_UNAVAILABLE')) return
    assert.equal(result.code, 0, result.output)
    const job = h.manager.listForSession('test-session')[0]
    assert.ok(job, `no job recorded; output: ${result.output}`)
    assert.equal(job.status, 'completed', job.error || result.output)
    assert.deepEqual(fs.readFileSync(out), server.files['/file.bin'])
  } finally {
    await h.dispose()
    await server.close()
  }
})
