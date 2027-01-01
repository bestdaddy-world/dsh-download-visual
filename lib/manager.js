/**
 * Durable state and lifecycle owner for Download visual.
 *
 * The manager is deliberately independent of Cordis: the host plugin wires it
 * to the Web API, while the helper process talks to it through the private
 * loopback bridge. Keeping the job machine in one place makes resume,
 * stale-runner recovery and UI actions use exactly the same code path.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';

const TERMINAL = new Set(['completed', 'failed', 'cancelled'])
const ACTIVE_LIKE = new Set(['downloading', 'retrying', 'paused', 'cancelling'])
const MAX_TERMINAL_RECORDS = 300
const LIVE_WINDOW_MS = 6_500
const RESUME_SPAWN_WINDOW_MS = 20_000
const OBSERVED_REOPEN_MS = 30 * 60_000
const SENSITIVE_HEADER = /authorization|cookie|token|secret|password|api[-_]?key|credential/i

export class ManagerError extends Error {
  constructor(code, message, status = 409) {
    super(message)
    this.name = 'ManagerError'
    this.code = code
    this.status = status
  }
}

function finiteCount(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : fallback
}

function nullableCount(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

function normalizedPath(value) {
  const resolved = path.resolve(String(value))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function cleanHeaders(input) {
  const result = {}
  if (!input || typeof input !== 'object' || Array.isArray(input)) return result
  for (const [rawName, rawValue] of Object.entries(input)) {
    const name = String(rawName).trim()
    if (name.length === 0 || /[\r\n]/.test(name)) continue
    if (rawValue === null || rawValue === undefined) continue
    // PowerShell may hand us scalar numbers/booleans for header values.
    const value = String(rawValue)
    if (/[\r\n]/.test(value)) continue
    result[name] = value
  }
  return result
}

function safeTransferOptions(input) {
  const source = input && typeof input === 'object' ? input : {}
  return {
    insecure: source.insecure === true,
    maxRedirects: Number.isInteger(source.maxRedirects) && source.maxRedirects >= 0
      ? Math.min(source.maxRedirects, 100)
      : 10,
    failHttpError: source.failHttpError !== false,
    timeoutMs: finiteCount(source.timeoutMs, 60_000),
    maxRetries: Number.isInteger(source.maxRetries) && source.maxRetries >= 0
      ? Math.min(source.maxRetries, 20)
      : 4,
    createDirs: source.createDirs === true,
  }
}

function validateHttpUrl(raw) {
  let parsed
  try {
    parsed = new URL(String(raw))
  } catch {
    throw new ManagerError('INVALID_URL', 'The download URL is not valid.', 400)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ManagerError('INVALID_URL', 'Only HTTP and HTTPS downloads are supported.', 400)
  }
  return parsed.href
}

function atomicJsonWrite(file, value) {
  const directory = path.dirname(file)
  fs.mkdirSync(directory, { recursive: true })
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), 'utf8')
  try {
    fs.renameSync(temporary, file)
  } catch (error) {
    // Windows can refuse replacing a file that another scanner briefly holds
    // open. Retrying through the temp name preserves the previous complete
    // snapshot until the replacement succeeds.
    try {
      fs.rmSync(file, { force: true })
      fs.renameSync(temporary, file)
    } catch {
      try { fs.rmSync(temporary, { force: true }) } catch {}
      throw error
    }
  }
}

export class DownloadManager {
  constructor({ stateDir, helperPath, log = () => {}, env = process.env } = {}) {
    if (!stateDir) throw new Error('DownloadManager requires stateDir')
    this.stateDir = stateDir
    this.jobsFile = path.join(stateDir, 'jobs.json')
    this.helperPath = helperPath
    this.log = log
    this.env = env
    this.jobs = new Map()
    this.children = new Map()
    this.endpoint = undefined
    this.token = undefined
    this.saveTimer = undefined
    this.disposed = false
  }

  async init() {
    fs.mkdirSync(this.stateDir, { recursive: true })
    this.load()
  }

  setBridge(endpoint, token) {
    this.endpoint = endpoint
    this.token = token
  }

  load() {
    let raw
    try {
      raw = fs.readFileSync(this.jobsFile, 'utf8')
    } catch (error) {
      if (error && error.code !== 'ENOENT') this.log('read jobs', error)
      return
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      this.log('jobs.json is unreadable; starting with an empty in-memory index', error)
      try {
        fs.renameSync(this.jobsFile, `${this.jobsFile}.corrupt-${Date.now()}`)
      } catch {}
      return
    }
    if (!parsed || !Array.isArray(parsed.jobs)) return
    for (const candidate of parsed.jobs) {
      if (!candidate || typeof candidate !== 'object' || typeof candidate.id !== 'string') continue
      const observed = candidate.observed === true
      if (typeof candidate.destPath !== 'string') continue
      if (!observed && typeof candidate.url !== 'string') continue
      const job = {
        id: candidate.id,
        sessionId: typeof candidate.sessionId === 'string' ? candidate.sessionId : '',
        name: typeof candidate.name === 'string' ? candidate.name : path.basename(candidate.destPath),
        destPath: candidate.destPath,
        url: typeof candidate.url === 'string' ? candidate.url : '',
        status: typeof candidate.status === 'string' ? candidate.status : 'interrupted',
        control: 'running',
        bytes: finiteCount(candidate.bytes, 0),
        total: nullableCount(candidate.total),
        speed: 0,
        etaSeconds: null,
        contentType: typeof candidate.contentType === 'string' ? candidate.contentType : null,
        startedAt: finiteCount(candidate.startedAt, Date.now()),
        updatedAt: finiteCount(candidate.updatedAt, Date.now()),
        completedAt: nullableCount(candidate.completedAt),
        error: typeof candidate.error === 'string' ? candidate.error : null,
        errorCode: typeof candidate.errorCode === 'string' ? candidate.errorCode : null,
        retries: finiteCount(candidate.retries, 0),
        resumable: typeof candidate.resumable === 'boolean' ? candidate.resumable : null,
        sourceTool: typeof candidate.sourceTool === 'string' ? candidate.sourceTool : 'pwsh',
        observed,
        hasSensitiveHeaders: candidate.hasSensitiveHeaders === true,
        safeHeaders: cleanHeaders(candidate.safeHeaders),
        transferOptions: safeTransferOptions(candidate.transferOptions),
        attempt: Math.max(1, finiteCount(candidate.attempt, 1)),
        _headers: null,
        _lastSeenAt: 0,
        _lastProgressAt: 0,
        _resumePendingUntil: 0,
        _speedAt: 0,
        _speedBytes: 0,
        _speedEma: 0,
      }
      if (job.status === 'cancelling') {
        job.status = 'cancelled'
        job.errorCode = 'CANCELLED'
        job.control = 'cancelled'
      } else if (job.status === 'completed') {
        job.control = 'done'
      } else if (job.status === 'failed' || job.status === 'cancelled') {
        job.control = job.status === 'cancelled' ? 'cancelled' : 'idle'
      } else if (job.observed) {
        job.status = 'interrupted'
        job.control = 'idle'
        job.errorCode = 'OBSERVATION_ENDED'
        job.error = 'File observation ended; the external process may still be writing.'
      } else {
        // A runner cannot outlive the Host process that held its control
        // bridge. Preserve the partial file and make the action explicit.
        job.status = 'interrupted'
        job.errorCode = 'INTERRUPTED'
        job.error = 'The download process is no longer running. Resume to continue from the partial file.'
      }
      // The partial file is the durable source of truth for progress.
      if (!job.observed) {
        try {
          const part = fs.statSync(job.destPath + '.dsh-dv.part')
          job.bytes = Math.max(0, part.size)
        } catch {}
      }
      if (job.status === 'completed' && job.total !== null && job.bytes > job.total) job.bytes = job.total
      this.jobs.set(job.id, job)
    }
    this.pruneTerminal()
  }

  serializeJob(job) {
    return {
      id: job.id,
      sessionId: job.sessionId,
      name: job.name,
      destPath: job.destPath,
      url: job.url,
      status: job.status,
      bytes: job.bytes,
      total: job.total,
      contentType: job.contentType,
      startedAt: job.startedAt,
      updatedAt: job.updatedAt,
      completedAt: job.completedAt,
      error: job.error,
      errorCode: job.errorCode,
      retries: job.retries,
      resumable: job.resumable,
      sourceTool: job.sourceTool,
      observed: job.observed === true,
      hasSensitiveHeaders: job.hasSensitiveHeaders,
      safeHeaders: job.safeHeaders,
      transferOptions: job.transferOptions,
      attempt: job.attempt,
    }
  }

  saveNow() {
    if (this.saveTimer !== undefined) {
      clearTimeout(this.saveTimer)
      this.saveTimer = undefined
    }
    if (this.disposed) return
    try {
      atomicJsonWrite(this.jobsFile, { version: 1, jobs: [...this.jobs.values()].map(job => this.serializeJob(job)) })
    } catch (error) {
      this.log('persist jobs', error)
    }
  }

  scheduleSave(delay = 750) {
    if (this.saveTimer !== undefined || this.disposed) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      if (!this.disposed) this.saveNow()
    }, delay)
    this.saveTimer.unref?.()
  }

  pruneTerminal() {
    const terminal = [...this.jobs.values()].filter(job => TERMINAL.has(job.status))
    if (terminal.length <= MAX_TERMINAL_RECORDS) return
    terminal.sort((left, right) => (right.completedAt ?? right.updatedAt) - (left.completedAt ?? left.updatedAt))
    for (const job of terminal.slice(MAX_TERMINAL_RECORDS)) this.jobs.delete(job.id)
  }

  isLive(job, now = Date.now()) {
    return job._lastSeenAt > 0
      && now - job._lastSeenAt < LIVE_WINDOW_MS
      && !TERMINAL.has(job.status)
  }

  setProgressClock(job, now, bytes, force = false) {
    if (force || job._speedAt === 0 || now - job._speedAt > 4_000 || bytes < job._speedBytes) {
      job._speedBytes = bytes
      job._speedAt = now
      if (force) {
        job._speedEma = 0
        job.speed = 0
      }
      return
    }
    const elapsed = (now - job._speedAt) / 1000
    if (elapsed < 0.12) return
    const instant = Math.max(0, (bytes - job._speedBytes) / elapsed)
    job._speedEma = job._speedEma === 0 ? instant : job._speedEma * 0.62 + instant * 0.38
    job.speed = Math.max(0, job._speedEma)
    job._speedBytes = bytes
    job._speedAt = now
  }

  publicJob(job, now = Date.now()) {
    const live = this.isLive(job, now)
    const pendingResume = job._resumePendingUntil > now
    const observed = job.observed === true
    let percent = null
    if (job.total !== null && job.total >= 0) {
      if (job.total === 0) percent = job.status === 'completed' ? 100 : 0
      else percent = Math.max(0, Math.min(100, (job.bytes / job.total) * 100))
    }
    const freshSpeed = job.status === 'downloading' && live && now - job._lastProgressAt < 4_000
    const speed = freshSpeed ? Math.max(0, Math.round(job.speed)) : 0
    const etaSeconds = speed > 0 && job.total !== null
      ? Math.max(0, (job.total - job.bytes) / speed)
      : null
    const resumeNeedsCredentials = !observed
      && job.hasSensitiveHeaders
      && !live
      && !pendingResume
      && job._headers === null
      && ['paused', 'failed', 'interrupted', 'cancelled'].includes(job.status)
    const canResume = !observed && ((job.status === 'paused' && live)
      || (!live
        && !pendingResume
        && ['paused', 'failed', 'interrupted', 'cancelled'].includes(job.status)
        && !resumeNeedsCredentials))
    const canRetry = !observed && !live && !pendingResume
      && ['paused', 'failed', 'interrupted', 'cancelled'].includes(job.status)
      && !resumeNeedsCredentials
    return {
      id: job.id,
      sessionId: job.sessionId,
      name: job.name,
      path: job.destPath,
      url: job.url,
      host: observed ? '' : (() => { try { return new URL(job.url).host } catch { return '' } })(),
      status: job.status,
      bytes: job.bytes,
      total: job.total,
      percent: percent === null ? null : Math.round(percent * 10) / 10,
      speed,
      etaSeconds,
      contentType: job.contentType,
      startedAt: job.startedAt,
      updatedAt: job.updatedAt,
      completedAt: job.completedAt,
      error: job.error,
      errorCode: job.errorCode,
      retries: job.retries,
      resumable: job.resumable,
      sourceTool: job.sourceTool,
      observed,
      hasSensitiveHeaders: job.hasSensitiveHeaders,
      live,
      canPause: !observed && live && ['downloading', 'retrying'].includes(job.status),
      canResume,
      canRetry,
      canCancel: !observed && !['cancelling', 'completed', 'failed', 'cancelled'].includes(job.status)
        && (live || pendingResume || (!TERMINAL.has(job.status) && !resumeNeedsCredentials)),
      canDismiss: !live && !pendingResume && (TERMINAL.has(job.status) || job.status === 'interrupted'),
      resumeNeedsCredentials,
    }
  }

  listForSession(sessionId) {
    const now = Date.now()
    const rank = status => ACTIVE_LIKE.has(status) ? 0 : (status === 'failed' || status === 'interrupted' ? 1 : 2)
    return [...this.jobs.values()]
      .filter(job => job.sessionId === sessionId)
      .sort((left, right) => rank(left.status) - rank(right.status) || right.updatedAt - left.updatedAt)
      .slice(0, 80)
      .map(job => this.publicJob(job, now))
  }

  // Observed jobs represent file growth caused by code launched through a tool
  // such as cua_run_code. The manager never owns or controls that process, so
  // these jobs intentionally have no pause, resume, retry or cancel path.
  observeStart(payload) {
    if (!payload || typeof payload !== 'object') throw new ManagerError('BAD_REQUEST', 'Missing observation payload.', 400)
    const destination = String(payload.destination ?? '').trim()
    if (destination.length === 0 || destination.includes('\0')) {
      throw new ManagerError('INVALID_DESTINATION', 'The observed file path is not valid.', 400)
    }
    const destPath = path.resolve(destination)
    if (destPath === path.parse(destPath).root) {
      throw new ManagerError('INVALID_DESTINATION', 'The observed file cannot be a drive root.', 400)
    }
    const now = Date.now()
    const wanted = normalizedPath(destPath)
    // A managed transfer has an exact byte and control channel. Never shadow it
    // with a second, observation-only card for the same destination.
    for (const candidate of this.jobs.values()) {
      if (candidate.observed || normalizedPath(candidate.destPath) !== wanted) continue
      if (!TERMINAL.has(candidate.status) || candidate.status === 'completed') {
        if (this.isLive(candidate, now)) return { ok: false, skipped: true, reason: 'managed' }
      }
    }
    let job
    for (const candidate of this.jobs.values()) {
      if (!candidate.observed || normalizedPath(candidate.destPath) !== wanted) continue
      const recent = now - (candidate.completedAt ?? candidate.updatedAt) <= OBSERVED_REOPEN_MS
      if (candidate.status === 'downloading' || candidate.status === 'retrying' || candidate.status === 'cancelling') {
        job = candidate
        break
      }
      if ((TERMINAL.has(candidate.status) || candidate.status === 'interrupted') && recent) {
        job = candidate
        break
      }
    }
    const sessionId = typeof payload.sessionId === 'string' && payload.sessionId.length > 0
      ? payload.sessionId.slice(0, 200)
      : 'unknown'
    const sourceTool = typeof payload.tool === 'string' && payload.tool.length > 0
      ? payload.tool.slice(0, 40)
      : 'cua_run_code'
    const bytes = finiteCount(payload.bytes, 0)
    if (!job) {
      job = {
        id: randomBytes(10).toString('hex'),
        sessionId,
        name: path.basename(destPath) || 'file',
        destPath,
        url: '',
        status: 'downloading',
        control: 'running',
        bytes,
        total: null,
        speed: 0,
        etaSeconds: null,
        contentType: null,
        startedAt: now,
        updatedAt: now,
        completedAt: null,
        error: null,
        errorCode: null,
        retries: 0,
        resumable: null,
        sourceTool,
        observed: true,
        hasSensitiveHeaders: false,
        safeHeaders: {},
        transferOptions: safeTransferOptions({}),
        attempt: 1,
        _headers: null,
        _lastSeenAt: now,
        _lastProgressAt: now,
        _resumePendingUntil: 0,
        _speedAt: 0,
        _speedBytes: 0,
        _speedEma: 0,
      }
      this.jobs.set(job.id, job)
    } else {
      const live = this.isLive(job, now)
      if (!live) {
        // A further growth after a quiet period continues the same observation
        // rather than leaving a completed card followed by a duplicate.
        job.sessionId = sessionId
        job.sourceTool = sourceTool
        job.startedAt = now
        job.completedAt = null
        job.error = null
        job.errorCode = null
        job.control = 'running'
        job.status = 'downloading'
        job.attempt += 1
      }
    }
    job.bytes = bytes
    job.total = null
    job.speed = 0
    job.updatedAt = now
    job._lastSeenAt = now
    job._lastProgressAt = now
    job._resumePendingUntil = 0
    job._speedAt = 0
    job._speedBytes = bytes
    job._speedEma = 0
    this.saveNow()
    return { ok: true, jobId: job.id, job: this.publicJob(job, now) }
  }

  observeProgress(payload) {
    if (!payload || typeof payload !== 'object') throw new ManagerError('BAD_REQUEST', 'Missing observation progress.', 400)
    const job = this.jobs.get(String(payload.jobId))
    if (!job || !job.observed) throw new ManagerError('JOB_NOT_FOUND', 'The observed file job no longer exists.', 404)
    if (TERMINAL.has(job.status)) throw new ManagerError('JOB_FINISHED', 'The file observation has already finished.', 409)
    const now = Date.now()
    const previousBytes = job.bytes
    const bytes = finiteCount(payload.bytes, job.bytes)
    job.bytes = bytes
    job._lastSeenAt = now
    if (bytes !== previousBytes) {
      job._lastProgressAt = now
      job.updatedAt = now
      if (bytes < previousBytes) {
        job._speedAt = 0
        job._speedBytes = bytes
        job._speedEma = 0
        job.speed = 0
      } else {
        this.setProgressClock(job, now, bytes)
      }
      this.scheduleSave()
    }
    return { ok: true }
  }

  observeHeartbeat(jobId) {
    const job = this.jobs.get(String(jobId))
    if (!job || !job.observed || TERMINAL.has(job.status)) return false
    job._lastSeenAt = Date.now()
    return true
  }

  finishObservation(payload) {
    if (!payload || typeof payload !== 'object') throw new ManagerError('BAD_REQUEST', 'Missing observation finish.', 400)
    const job = this.jobs.get(String(payload.jobId))
    if (!job || !job.observed) throw new ManagerError('JOB_NOT_FOUND', 'The observed file job no longer exists.', 404)
    if (TERMINAL.has(job.status)) return { ok: true, job: this.publicJob(job) }
    const now = Date.now()
    job.bytes = finiteCount(payload.bytes, job.bytes)
    job.control = 'done'
    job.speed = 0
    job.completedAt = now
    job.updatedAt = now
    job._lastSeenAt = 0
    if (payload.status === 'interrupted') {
      job.status = 'interrupted'
      job.errorCode = typeof payload.code === 'string' && payload.code.length > 0 ? payload.code : 'OBSERVATION_LOST'
      job.error = typeof payload.error === 'string' && payload.error.length > 0
        ? payload.error
        : 'The observed file is no longer present.'
    } else {
      job.status = 'completed'
      job.error = null
      job.errorCode = null
    }
    this.saveNow()
    return { ok: true, job: this.publicJob(job, now) }
  }

  recordStart(payload) {
    if (!payload || typeof payload !== 'object') throw new ManagerError('BAD_REQUEST', 'Missing start payload.', 400)
    const url = validateHttpUrl(payload.url)
    const destination = String(payload.destination ?? '').trim()
    if (destination.length === 0 || destination.includes('\0')) {
      throw new ManagerError('INVALID_DESTINATION', 'The destination path is not valid.', 400)
    }
    const destPath = path.resolve(destination)
    if (destPath === path.parse(destPath).root) {
      throw new ManagerError('INVALID_DESTINATION', 'The destination cannot be a drive root.', 400)
    }
    const now = Date.now()
    let job
    for (const candidate of this.jobs.values()) {
      if (TERMINAL.has(candidate.status)) continue
      if (candidate.observed) continue
      if (normalizedPath(candidate.destPath) !== normalizedPath(destPath)) continue
      job = candidate
      break
    }
    // `_resumePendingUntil` reserves this destination for the helper that the
    // host itself is about to spawn; that helper must be allowed to connect.
    // A genuinely connected helper still blocks a competing download.
    if (job && this.isLive(job, now)) {
      throw new ManagerError('DESTINATION_BUSY', 'Another download is already writing to this destination.', 409)
    }
    const headers = cleanHeaders(payload.headers)
    const hasSensitiveHeaders = Object.keys(headers).some(name => SENSITIVE_HEADER.test(name))
    const safeHeaders = hasSensitiveHeaders ? {} : headers
    const options = safeTransferOptions(payload.options)
    const sessionId = typeof payload.sessionId === 'string' && payload.sessionId.length > 0
      ? payload.sessionId.slice(0, 200)
      : 'unknown'
    if (!job) {
      job = {
        id: randomBytes(10).toString('hex'),
        sessionId,
        name: path.basename(destPath) || 'download',
        destPath,
        url,
        status: 'downloading',
        control: 'running',
        bytes: 0,
        total: null,
        speed: 0,
        etaSeconds: null,
        contentType: null,
        startedAt: now,
        updatedAt: now,
        completedAt: null,
        error: null,
        errorCode: null,
        retries: 0,
        resumable: typeof payload.resumable === 'boolean' ? payload.resumable : null,
        sourceTool: typeof payload.tool === 'string' ? payload.tool.slice(0, 40) : 'pwsh',
        hasSensitiveHeaders,
        safeHeaders,
        transferOptions: options,
        attempt: 0,
        _headers: null,
        _lastSeenAt: 0,
        _lastProgressAt: 0,
        _resumePendingUntil: 0,
        _speedAt: 0,
        _speedBytes: 0,
        _speedEma: 0,
      }
      this.jobs.set(job.id, job)
    } else {
      // A fresh command for the same unfinished destination reuses its card.
      job.sessionId = sessionId
      job.name = path.basename(destPath) || job.name
      job.url = url
      job.sourceTool = typeof payload.tool === 'string' ? payload.tool.slice(0, 40) : 'pwsh'
      job.hasSensitiveHeaders = hasSensitiveHeaders
      job.safeHeaders = safeHeaders
      job.transferOptions = options
      job.contentType = null
      job.retries = 0
      job.resumable = typeof payload.resumable === 'boolean' ? payload.resumable : null
      job.completedAt = null
      job.error = null
      job.errorCode = null
      job.startedAt = now
      job.updatedAt = now
    }
    job._headers = headers
    job.attempt += 1
    job.bytes = finiteCount(payload.bytes, job.bytes)
    job.total = nullableCount(payload.total) ?? job.total
    job.status = 'downloading'
    job.control = 'running'
    job.speed = 0
    job._lastSeenAt = now
    job._lastProgressAt = now
    job._resumePendingUntil = 0
    this.setProgressClock(job, now, job.bytes, true)
    this.saveNow()
    return { jobId: job.id, attempt: job.attempt }
  }

  recordControl(jobId, attempt) {
    const job = this.jobs.get(jobId)
    if (!job) return { ok: false, code: 'JOB_NOT_FOUND', message: 'The download job no longer exists.', fatal: true }
    if (job.observed) return { ok: false, code: 'OBSERVED_JOB', message: 'This file is observed only and has no transfer process to control.', fatal: true }
    if (attempt !== job.attempt) {
      return { ok: false, code: 'STALE_ATTEMPT', message: 'This download runner has been superseded.', fatal: true }
    }
    const now = Date.now()
    job._lastSeenAt = now
    job._resumePendingUntil = 0
    if (TERMINAL.has(job.status)) {
      return { ok: true, control: 'cancelled', fatal: true }
    }
    const control = job.control === 'paused'
      ? 'paused'
      : (job.control === 'cancelled' || job.status === 'cancelling' ? 'cancelled' : 'running')
    return { ok: true, control }
  }

  recordProgress(payload) {
    if (!payload || typeof payload !== 'object') throw new ManagerError('BAD_REQUEST', 'Missing progress payload.', 400)
    const job = this.jobs.get(String(payload.jobId))
    if (!job) throw new ManagerError('JOB_NOT_FOUND', 'The download job no longer exists.', 404)
    if (job.observed) throw new ManagerError('OBSERVED_JOB', 'This file is observed only and has no transfer process to report.', 409)
    if (payload.attempt !== job.attempt) throw new ManagerError('STALE_ATTEMPT', 'This download runner has been superseded.', 409)
    if (TERMINAL.has(job.status)) throw new ManagerError('JOB_FINISHED', 'The download job has already finished.', 409)
    const now = Date.now()
    job._lastSeenAt = now
    job._resumePendingUntil = 0
    const previousBytes = job.bytes
    const bytes = finiteCount(payload.bytes, job.bytes)
    job.bytes = bytes
    const reportedTotal = nullableCount(payload.total)
    if (reportedTotal !== null) job.total = reportedTotal
    if (typeof payload.contentType === 'string' && payload.contentType.length > 0) job.contentType = payload.contentType
    if (typeof payload.resumable === 'boolean') job.resumable = payload.resumable
    if (Number.isInteger(payload.retries) && payload.retries >= 0) job.retries = payload.retries
    const phase = payload.phase === 'retrying' ? 'retrying' : (payload.phase === 'paused' ? 'paused' : 'downloading')
    const statusBefore = job.status
    if (job.control === 'paused') {
      job.status = 'paused'
      job.speed = 0
    } else if (job.control !== 'cancelled' && job.status !== 'cancelling') {
      if (phase === 'retrying') {
        job.status = 'retrying'
        job.errorCode = typeof payload.code === 'string' ? payload.code : 'RETRYING'
        job.error = typeof payload.error === 'string' && payload.error.length > 0 ? payload.error : 'The connection was interrupted. Retrying…'
        job.speed = 0
      } else {
        job.status = 'downloading'
        if (statusBefore === 'retrying' || job.errorCode === 'RETRYING' || job.errorCode === 'INTERRUPTED') {
          job.error = null
          job.errorCode = null
        }
      }
    }
    if (bytes !== previousBytes || job._lastProgressAt === 0) {
      job._lastProgressAt = now
      if (job.control !== 'paused' && job.status === 'downloading') {
        if (bytes < previousBytes) job._speedAt = 0
        this.setProgressClock(job, now, bytes)
      }
    }
    job.updatedAt = now
    this.scheduleSave()
    return { ok: true }
  }

  recordFinish(payload) {
    if (!payload || typeof payload !== 'object') throw new ManagerError('BAD_REQUEST', 'Missing finish payload.', 400)
    const job = this.jobs.get(String(payload.jobId))
    if (!job) throw new ManagerError('JOB_NOT_FOUND', 'The download job no longer exists.', 404)
    if (job.observed) throw new ManagerError('OBSERVED_JOB', 'This file is observed only and cannot be finished by a transfer helper.', 409)
    if (payload.attempt !== job.attempt) throw new ManagerError('STALE_ATTEMPT', 'This download runner has been superseded.', 409)
    const now = Date.now()
    const bytes = finiteCount(payload.bytes, job.bytes)
    const total = nullableCount(payload.total)
    if (total !== null) job.total = total
    job.bytes = bytes
    job.error = typeof payload.error === 'string' ? payload.error : null
    job.errorCode = typeof payload.code === 'string' ? payload.code : null
    if (payload.status === 'completed') {
      job.status = 'completed'
      job.control = 'done'
      job.speed = 0
      job.completedAt = now
      job.error = null
      job.errorCode = null
    } else if (payload.status === 'cancelled') {
      job.status = 'cancelled'
      job.control = 'cancelled'
      job.speed = 0
      job.error = null
      job.errorCode = 'CANCELLED'
      job.completedAt = now
    } else {
      job.status = 'failed'
      job.control = 'idle'
      job.speed = 0
      job.errorCode = job.errorCode ?? 'DOWNLOAD_FAILED'
      job.error = job.error ?? 'The download failed.'
      job.completedAt = now
    }
    job.updatedAt = now
    job._lastSeenAt = 0
    job._resumePendingUntil = 0
    this.pruneTerminal()
    this.saveNow()
    return { ok: true, job: this.publicJob(job, now) }
  }

  spawnResume(job) {
    if (!this.helperPath) throw new ManagerError('HELPER_UNAVAILABLE', 'The download helper is unavailable.', 503)
    if (!this.endpoint || !this.token) throw new ManagerError('BRIDGE_UNAVAILABLE', 'The download control bridge is unavailable.', 503)
    const headers = job._headers ?? job.safeHeaders ?? {}
    const options = {
      url: job.url,
      out: job.destPath,
      headers,
      maxRedirects: job.transferOptions?.maxRedirects ?? 10,
      insecure: job.transferOptions?.insecure === true,
      failHttpError: job.transferOptions?.failHttpError !== false,
      timeoutMs: job.transferOptions?.timeoutMs ?? 60_000,
      maxRetries: job.transferOptions?.maxRetries ?? 4,
      createDirs: job.transferOptions?.createDirs === true,
      sourceTool: job.sourceTool || 'pwsh',
    }
    const encoded = Buffer.from(JSON.stringify(options), 'utf8').toString('base64')
    const env = {
      ...this.env,
      ELECTRON_RUN_AS_NODE: '1',
      DSH_DV_ENDPOINT: this.endpoint,
      DSH_DV_TOKEN: this.token,
      DSH_DV_SESSION: job.sessionId,
      DSH_DV_TOOL: job.sourceTool || 'pwsh',
    }
    const child = spawn(process.execPath, [this.helperPath, '--options-b64', encoded], {
      env,
      stdio: 'ignore',
      windowsHide: true,
    })
    this.children.set(job.id, child)
    const failedToStart = error => {
      this.children.delete(job.id)
      if (!job._resumePendingUntil) return
      job._resumePendingUntil = 0
      job.status = 'failed'
      job.control = 'idle'
      job.speed = 0
      job.errorCode = 'SPAWN_FAILED'
      job.error = `Could not start the resume process: ${error.message}`
      job.updatedAt = Date.now()
      this.saveNow()
    }
    child.once('error', failedToStart)
    child.once('exit', (code, signal) => {
      this.children.delete(job.id)
      if (!job._resumePendingUntil) return
      job._resumePendingUntil = 0
      job.status = 'failed'
      job.control = 'idle'
      job.speed = 0
      job.errorCode = 'SPAWN_FAILED'
      job.error = `The resume process exited before it connected (${code ?? signal ?? 'unknown'}).`
      job.updatedAt = Date.now()
      this.saveNow()
    })
  }

  markResumePending(job, now) {
    job.control = 'running'
    job.status = 'downloading'
    job.error = null
    job.errorCode = null
    job.speed = 0
    job.completedAt = null
    job.updatedAt = now
    job._lastSeenAt = 0
    job._lastProgressAt = 0
    job._resumePendingUntil = now + RESUME_SPAWN_WINDOW_MS
    job._speedAt = 0
    job._speedBytes = job.bytes
    job._speedEma = 0
    this.saveNow()
  }

  startResume(job, now) {
    if (job.hasSensitiveHeaders && job._headers === null) {
      return {
        ok: false,
        status: 409,
        code: 'RESUME_NEEDS_CREDENTIALS',
        message: 'This download used credentials that were not stored. Run the original download command again in the session.',
      }
    }
    this.markResumePending(job, now)
    try {
      this.spawnResume(job)
    } catch (error) {
      job._resumePendingUntil = 0
      job.status = 'failed'
      job.control = 'idle'
      job.errorCode = 'SPAWN_FAILED'
      job.error = error.message
      job.updatedAt = now
      this.saveNow()
      return { ok: false, status: 503, code: 'SPAWN_FAILED', message: error.message }
    }
    return { ok: true, job: this.publicJob(job, now) }
  }

  action(jobId, action) {
    const now = Date.now()
    const job = this.jobs.get(String(jobId))
    if (!job) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'The download job was not found.' }
    if (job.observed && action !== 'dismiss') {
      return {
        ok: false,
        status: 409,
        code: 'OBSERVED_ONLY',
        message: 'This file is observed only. The external process is not controlled by Download visual.',
      }
    }
    switch (action) {
      case 'pause': {
        if (!this.isLive(job, now)) {
          return { ok: false, status: 409, code: 'NOT_LIVE', message: 'The download is not currently running.' }
        }
        if (job.status === 'paused') return { ok: true, job: this.publicJob(job, now) }
        if (job.status !== 'downloading' && job.status !== 'retrying') {
          return { ok: false, status: 409, code: 'NOT_PAUSABLE', message: 'This download cannot be paused now.' }
        }
        job.control = 'paused'
        job.status = 'paused'
        job.speed = 0
        job.updatedAt = now
        this.saveNow()
        return { ok: true, job: this.publicJob(job, now) }
      }
      case 'resume': {
        if (job.status === 'completed') {
          return { ok: false, status: 409, code: 'ALREADY_COMPLETED', message: 'This download has already completed.' }
        }
        if (job._resumePendingUntil > now) return { ok: true, job: this.publicJob(job, now) }
        if (this.isLive(job, now)) {
          if (job.status !== 'paused') return { ok: true, job: this.publicJob(job, now) }
          job.control = 'running'
          job.status = 'downloading'
          job.error = null
          job.errorCode = null
          job.updatedAt = now
          job._speedAt = 0
          job._speedBytes = job.bytes
          job._speedEma = 0
          this.saveNow()
          return { ok: true, job: this.publicJob(job, now) }
        }
        if (TERMINAL.has(job.status) && job.status !== 'cancelled' && job.status !== 'failed') {
          return { ok: false, status: 409, code: 'NOT_RESUMABLE', message: 'This download cannot be resumed.' }
        }
        return this.startResume(job, now)
      }
      case 'retry': {
        if (this.isLive(job, now) || job._resumePendingUntil > now) {
          return { ok: false, status: 409, code: 'STILL_ACTIVE', message: 'The download is still active.' }
        }
        if (job.status === 'completed') {
          return { ok: false, status: 409, code: 'ALREADY_COMPLETED', message: 'This download has already completed.' }
        }
        return this.startResume(job, now)
      }
      case 'cancel': {
        if (job.status === 'completed') {
          return { ok: false, status: 409, code: 'ALREADY_COMPLETED', message: 'This download has already completed.' }
        }
        if (job.status === 'cancelled') return { ok: true, job: this.publicJob(job, now) }
        const child = this.children.get(job.id)
        if (job._resumePendingUntil > now || child) {
          try { child?.kill() } catch {}
          job._resumePendingUntil = 0
          job.status = 'cancelled'
          job.control = 'cancelled'
          job.error = null
          job.errorCode = 'CANCELLED'
          job.speed = 0
          job.completedAt = now
          job.updatedAt = now
          this.saveNow()
          return { ok: true, job: this.publicJob(job, now) }
        }
        if (this.isLive(job, now)) {
          job.control = 'cancelled'
          job.status = 'cancelling'
          job.speed = 0
          job.updatedAt = now
          this.saveNow()
          return { ok: true, job: this.publicJob(job, now) }
        }
        if (TERMINAL.has(job.status)) return { ok: true, job: this.publicJob(job, now) }
        job.status = 'cancelled'
        job.control = 'cancelled'
        job.error = null
        job.errorCode = 'CANCELLED'
        job.speed = 0
        job.completedAt = now
        job.updatedAt = now
        this.saveNow()
        return { ok: true, job: this.publicJob(job, now) }
      }
      case 'dismiss': {
        if (this.isLive(job, now) || job._resumePendingUntil > now) {
          return { ok: false, status: 409, code: 'STILL_ACTIVE', message: 'The download is still active.' }
        }
        if (!TERMINAL.has(job.status) && job.status !== 'interrupted') {
          return { ok: false, status: 409, code: 'NOT_DISMISSIBLE', message: 'The download record cannot be removed now.' }
        }
        this.jobs.delete(job.id)
        this.saveNow()
        return { ok: true, removed: true }
      }
      default:
        return { ok: false, status: 400, code: 'UNKNOWN_ACTION', message: 'Unknown download action.' }
    }
  }

  sweep() {
    if (this.disposed) return
    const now = Date.now()
    let changed = false
    for (const job of this.jobs.values()) {
      if (TERMINAL.has(job.status)) continue
      if (job.observed) {
        if (this.isLive(job, now)) continue
        if (['downloading', 'retrying', 'cancelling', 'paused'].includes(job.status)) {
          job.status = 'interrupted'
          job.control = 'idle'
          job.errorCode = 'OBSERVATION_ENDED'
          job.error = 'File observation ended; the external process may still be writing.'
          job.speed = 0
          job.updatedAt = now
          changed = true
        }
        continue
      }
      if (job._resumePendingUntil > 0) {
        if (now <= job._resumePendingUntil) continue
        job._resumePendingUntil = 0
        job.status = 'failed'
        job.control = 'idle'
        job.errorCode = 'SPAWN_FAILED'
        job.error = 'The resume process did not connect in time.'
        job.speed = 0
        job.updatedAt = now
        changed = true
        continue
      }
      if (this.isLive(job, now)) continue
      if (job.status === 'cancelling') {
        job.status = 'cancelled'
        job.control = 'cancelled'
        job.errorCode = 'CANCELLED'
        job.error = null
        job.speed = 0
        job.completedAt = now
        job.updatedAt = now
        changed = true
      } else if (job.status === 'downloading' || job.status === 'retrying' || job.status === 'paused') {
        job.status = 'interrupted'
        job.control = 'running'
        job.errorCode = 'INTERRUPTED'
        job.error = 'The download process is no longer running. Resume to continue from the partial file.'
        job.speed = 0
        job.updatedAt = now
        changed = true
      }
    }
    if (changed) this.saveNow()
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    if (this.saveTimer !== undefined) {
      clearTimeout(this.saveTimer)
      this.saveTimer = undefined
    }
    for (const child of this.children.values()) {
      try { child.kill() } catch {}
    }
    this.children.clear()
    // Write once more before setting disposed (saveNow would otherwise skip).
    this.disposed = false
    this.saveNow()
    this.disposed = true
  }
}
