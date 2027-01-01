/**
 * Download visual - host half.
 *
 * Per-agent pwsh tools are shadowed with a semantically identical definition
 * whose only difference is a one-line preamble on commands that mention a
 * download primitive. The preamble replaces narrowly recognised file-download
 * calls with the helper, leaving every other command untouched.
 */
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { format } from 'node:util'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { DownloadManager } from './lib/manager.js'
import { startInternalBridge } from './lib/internal-bridge.js'
import { CodeFileObserver } from './lib/code-observer.js'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const HELPER_PATH = path.join(ROOT, 'lib', 'download-helper.mjs')
const PROXY_PATH = path.join(ROOT, 'lib', 'download-proxy.ps1')
const API_PREFIX = '/api/download-visual'

// This pre-filter is only an optimisation: it decides whether a pwsh command
// needs the preamble. Actual interception is done by the narrow argument
// parsers in download-proxy.ps1, which fall back to the real command whenever
// they are not certain the call is a supported GET-to-file download.
const DOWNLOAD_HINT = /invoke-webrequest|invoke-restmethod|\biwr\b|\birm\b|curl(?:\.exe)?\b|\bwget(?:\.exe)?\b|start-bitstransfer|bitsadmin|certutil|webclient|downloadfile|downloadstring|downloaddata|httpclient|\.getasync\s*\(|\.getstringasync\s*\(|\.getstreamasync\s*\(|aria2c|yt-dlp/i

export const name = 'download-visual'

function jsonResponse(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

function escapePsSingle(value) {
  return String(value).replace(/'/g, "''").replace(/[\r\n]/g, ' ')
}

function defaultStateDir(config) {
  if (config && typeof config.stateDir === 'string' && config.stateDir.trim().length > 0) return config.stateDir
  if (process.env.DSH_DV_STATE_DIR) return process.env.DSH_DV_STATE_DIR
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'download-visual')
}

export async function apply(ctx, config = {}) {
  const stateDir = defaultStateDir(config)
  fs.mkdirSync(stateDir, { recursive: true })
  const diagnosticsFile = path.join(stateDir, 'diagnostics.log')
  const log = (...args) => {
    try {
      const line = `${new Date().toISOString()} ${format(...args).slice(0, 8000)}\n`
      fs.appendFileSync(diagnosticsFile, line, 'utf8')
    } catch {}
    console.warn('[download-visual]', ...args)
  }
  log('host plugin loading')
  const manager = new DownloadManager({
    stateDir,
    helperPath: HELPER_PATH,
    log,
  })
  await manager.init()

  const token = randomBytes(32).toString('hex')
  const bridge = await startInternalBridge(manager, token, { log })
  manager.setBridge(bridge.endpoint, token)
  log('host plugin bridge started')

  const sweeper = setInterval(() => {
    try { manager.sweep() } catch (error) { log('sweep failed', error) }
  }, 1_500)
  sweeper.unref?.()

  const attached = new Map()
  const observers = new Set()
  let stateRequests = 0

  const handleState = (request) => {
    try {
      const url = new URL(request.url)
      const sessionId = url.searchParams.get('sessionId') ?? ''
      if (sessionId.length === 0) {
        return jsonResponse(400, { ok: false, code: 'MISSING_SESSION', message: 'sessionId is required.' })
      }
      const listed = manager.listForSession(sessionId)
      if (stateRequests === 0) log('first browser state request received')
      stateRequests += 1
      return jsonResponse(200, {
        ok: true,
        now: Date.now(),
        jobs: listed,
      })
    } catch (error) {
      log('state request failed', error)
      return jsonResponse(500, { ok: false, code: 'INTERNAL_ERROR', message: 'Could not read download state.' })
    }
  }

  const handleAction = async (request) => {
    let body
    try {
      body = await request.json()
    } catch {
      return jsonResponse(400, { ok: false, code: 'BAD_JSON', message: 'The request body is not valid JSON.' })
    }
    const id = body && typeof body.id === 'string' ? body.id : ''
    const action = body && typeof body.action === 'string' ? body.action : ''
    if (id.length === 0 || action.length === 0) {
      return jsonResponse(400, { ok: false, code: 'BAD_REQUEST', message: 'A download id and action are required.' })
    }
    if (typeof body.sessionId === 'string' && body.sessionId.length > 0) {
      const job = manager.jobs.get(id)
      if (!job || job.sessionId !== body.sessionId) {
        return jsonResponse(404, { ok: false, code: 'NOT_FOUND', message: 'The download job was not found.' })
      }
    }
    const result = manager.action(id, action)
    if (!result.ok) {
      return jsonResponse(result.status || 409, {
        ok: false,
        code: result.code || 'ACTION_FAILED',
        message: result.message || 'The download could not be updated.',
      })
    }
    log('browser download action', action)
    return jsonResponse(200, {
      ok: true,
      job: result.job ?? null,
      removed: result.removed === true,
      now: Date.now(),
    })
  }

  // Browser-facing, authenticated, same-origin API. Connection exact routes
  // only admit the owner principal and enforce the page's Origin/Host fence.
  ctx.inject(['connection'], (connectionCtx) => {
    try {
      log('registering browser API')
      const disposers = [
        connectionCtx.connection.fetch.register({
          path: `${API_PREFIX}/state`,
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: handleState,
        }),
        connectionCtx.connection.fetch.register({
          path: `${API_PREFIX}/action`,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: handleAction,
        }),
      ]
      connectionCtx.effect(() => () => {
        for (const dispose of disposers) {
          try {
            const value = dispose()
            if (value && typeof value.catch === 'function') value.catch(() => {})
          } catch {}
        }
      }, 'download-visual: browser API')
    } catch (error) {
      log('could not register the authenticated download API', error)
      return
    }
    log('browser API registered')
  })

  const buildPrefix = (exec) => {
    const parts = [
      `$env:DSH_DV_ENDPOINT='${escapePsSingle(bridge.endpoint)}'`,
      `$env:DSH_DV_TOKEN='${escapePsSingle(token)}'`,
      `$env:DSH_DV_SESSION='${escapePsSingle(exec?.agent?.id ?? '')}'`,
      `$env:DSH_DV_TOOL='pwsh'`,
      `$env:DSH_DV_HELPER_PATH='${escapePsSingle(HELPER_PATH)}'`,
    ]
    if (process.env.DSH_NODE_EXECUTABLE) {
      parts.push(`$env:DSH_NODE_EXECUTABLE='${escapePsSingle(process.env.DSH_NODE_EXECUTABLE)}'`)
    }
    // Invoke-Expression of the trusted local text avoids Windows
    // ExecutionPolicy blocking a dot-sourced .ps1 (the default policy here is
    // RemoteSigned/AllSigned depending on the machine). The helper path is
    // passed through the environment, so $PSScriptRoot is not needed.
    parts.push(`Get-Content -Raw -Encoding UTF8 -LiteralPath '${escapePsSingle(PROXY_PATH)}' | Invoke-Expression`)
    return `${parts.join('; ')}\n`
  }

  const attachAgent = (agent) => {
    if (!agent || typeof agent.id !== 'string' || attached.has(agent.id)) return
    const tools = agent.ctx && agent.ctx.tools
    if (!tools || typeof tools.get !== 'function' || typeof tools.register !== 'function') {
      log('agent has no usable tools service', agent.id, agent.ctx ? Object.keys(agent.ctx).slice(0, 20) : 'no-ctx')
      return
    }
    let base
    try {
      // The unscoped view has no agent root selection. Use this agent as the
      // scope so we read the very definition the agent's next ToolStep sees.
      base = tools.get('pwsh', agent)
    } catch (error) {
      log('could not read pwsh for agent', agent.id, error)
      return
    }
    if (!base || typeof base.execute !== 'function') {
      log('pwsh tool not found for agent', agent.id)
      return
    }
    const wrapped = {
      ...base,
      async execute(args, exec) {
        if (!args || typeof args.command !== 'string' || args.command.length === 0 || !DOWNLOAD_HINT.test(args.command)) {
          return base.execute(args, exec)
        }
        return base.execute({ ...args, command: buildPrefix(exec) + args.command }, exec)
      },
    }
    try {
      const dispose = tools.register(wrapped)
      attached.set(agent.id, { dispose })
      log('wrapped pwsh for agent', agent.id)
    } catch (error) {
      log('could not wrap pwsh for agent', agent.id, error)
    }
  }

  // cua_run_code is published through a CUA-owned scope inclusion rather than
  // a normal ToolDefinition registered in the agent scope. Observe its
  // dispatched calls through DSH's documented around-dispatch waterfall: args
  // and results are untouched, and the observer only stats paths explicitly
  // present in the submitted program text.
  const handleCuaRunCode = async (exec, next) => {
    let observer = null
    if (exec && exec.name === 'cua_run_code') {
      try {
        let args = exec.arguments
        if (typeof args === 'string') {
          try { args = JSON.parse(args) } catch {}
        }
        const code = args && typeof args.code === 'string' ? args.code : ''
        const description = args && typeof args.description === 'string' ? args.description : ''
        const sessionId = exec.agent && typeof exec.agent.id === 'string' ? exec.agent.id : 'unknown'
        observer = new CodeFileObserver({
          manager,
          code,
          description,
          sessionId,
          sourceTool: 'cua_run_code',
          log,
          onDone: instance => observers.delete(instance),
        })
        if (observer.candidates.length === 0) {
          observer = null
        } else {
          observers.add(observer)
          observer.start()
        }
      } catch (error) {
        log('could not start external file observation', error)
        observer = null
      }
    }
    try {
      return await next()
    } finally {
      if (observer) {
        try { observer.endCall() } catch (error) { log('could not end external file observation', error) }
      }
    }
  }
  ctx.on('tools/execute', handleCuaRunCode)

  ctx.inject(['agents'], (agentsCtx) => {
    log('agents service available; live agents:', (() => { try { return agentsCtx.agents.list().length } catch { return 'unknown' } })())
    agentsCtx.on('agent/created', (payload) => {
      const agent = payload && payload.agent ? payload.agent : payload
      attachAgent(agent)
    })
    agentsCtx.on('agent/disposed', (payload) => {
      const agent = payload && payload.agent ? payload.agent : payload
      if (!agent || typeof agent.id !== 'string') return
      const record = attached.get(agent.id)
      attached.delete(agent.id)
      if (record) {
        try {
          const value = record.dispose()
          if (value && typeof value.catch === 'function') value.catch(() => {})
        } catch {}
      }
    })
    try {
      for (const agent of agentsCtx.agents.list()) attachAgent(agent)
    } catch (error) {
      log('could not attach to existing agents', error)
    }
  })

  ctx.effect(() => async () => {
    clearInterval(sweeper)
    for (const record of attached.values()) {
      try {
        const value = record.dispose()
        if (value && typeof value.catch === 'function') value.catch(() => {})
      } catch {}
    }
    attached.clear()
    for (const observer of observers) {
      try { observer.stop() } catch {}
    }
    observers.clear()
    try { await bridge.close() } catch {}
    manager.dispose()
  }, 'download-visual: runtime')
}
