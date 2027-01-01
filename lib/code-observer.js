/**
 * Read-only observation of files written by code launched through cua_run_code.
 *
 * This is intentionally not a transfer implementation. A small TypeScript
 * program can launch pip, Python, ComfyUI, or another process; those processes
 * are outside the pwsh wrapper and cannot be paused or resumed by this plugin.
 * The observer follows only file paths explicitly present in the program text
 * (absolute paths, resolved string assignments, concatenations, and path.join
 * calls). Growth above a small threshold becomes an observation-only job.
 */
import fs from 'node:fs'
import path from 'node:path'

const STRONG_EXTENSIONS = new Set([
  '.pth', '.pt', '.safetensors', '.ckpt', '.onnx', '.gguf', '.bin',
  '.whl', '.zip', '.7z', '.rar', '.gz', '.tgz', '.tar', '.bz2', '.xz', '.zst',
  '.exe', '.msi', '.msix', '.iso', '.img', '.dmg', '.deb', '.rpm', '.apk', '.jar',
  '.pkl', '.pickle', '.npy', '.npz', '.h5', '.hdf5', '.parquet', '.arrow', '.feather',
  '.pb', '.tflite', '.mlmodel', '.node', '.wasm', '.dll', '.so', '.dylib',
  '.vhd', '.vhdx', '.qcow2',
])

const CONTENT_EXTENSIONS = new Set([
  '.mp4', '.mkv', '.webm', '.mov', '.avi', '.m4v', '.mpeg', '.mpg',
  '.mp3', '.flac', '.wav', '.ogg', '.m4a', '.opus', '.aac',
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.avif', '.heic', '.svg',
  '.pdf', '.epub', '.mobi', '.csv', '.tsv', '.jsonl', '.ndjson',
  '.xlsx', '.xls', '.docx', '.pptx', '.ppt', '.doc', '.odt', '.ods',
  '.sqlite', '.db',
])

const PARTIAL_SUFFIXES = ['.crdownload', '.download', '.partial', '.part', '.tmp']
const DOWNLOAD_HINT = /\b(?:download(?:ing)?|fetch|curl|wget|pip\s+install|huggingface|hf\s+download|modelscope|aria2c?|yt-dlp|urlretrieve|invoke-webrequest|start-bitstransfer)\b|https?:\/\//i
const MAX_CODE_CHARS = 400_000
const MAX_PATHS = 16

function isAbsoluteWindowsPath(value) {
  return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(value)
}

function normalizeAbsolute(value) {
  let text = String(value ?? '').trim()
  if (text.length === 0 || text.length > 4096) return null
  if (/[\0\r\n]/.test(text) || text.includes('${')) return null
  if (!isAbsoluteWindowsPath(text)) return null
  // A literal path must be one value, not a command with trailing arguments.
  const quoteIndex = text.search(/["'`]/)
  if (quoteIndex >= 0) return null
  text = text.replace(/\//g, '\\')
  let normalized
  try { normalized = path.win32.normalize(text) } catch { return null }
  if (!isAbsoluteWindowsPath(normalized)) return null
  return normalized
}

function fileExtension(name) {
  let lower = String(name).toLowerCase()
  for (const suffix of PARTIAL_SUFFIXES) {
    if (lower.endsWith(suffix)) {
      lower = lower.slice(0, -suffix.length)
      break
    }
  }
  return path.win32.extname(lower).toLowerCase()
}

function splitPartialSuffix(filePath) {
  const lower = filePath.toLowerCase()
  for (const suffix of PARTIAL_SUFFIXES) {
    if (!lower.endsWith(suffix) || filePath.length <= suffix.length) continue
    const destPath = filePath.slice(0, -suffix.length)
    if (path.win32.basename(destPath).length > 0) return { destPath, isPartial: true }
  }
  return { destPath: filePath, isPartial: false }
}

function isCandidateFile(filePath, hinted) {
  const name = path.win32.basename(filePath)
  if (name.length === 0) return false
  if (/\.dsh-dv\.part(?:\.json)?$/i.test(name)) return false
  const ext = fileExtension(name)
  if (STRONG_EXTENSIONS.has(ext)) return true
  return hinted && CONTENT_EXTENSIONS.has(ext)
}

function decodeEscape(text, index) {
  const next = text[index + 1]
  if (next === undefined) return { value: '', end: index + 1 }
  const simple = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0' }
  if (Object.prototype.hasOwnProperty.call(simple, next) && !(next === '0' && /[0-9]/.test(text[index + 2] || ''))) {
    return { value: simple[next], end: index + 2 }
  }
  if (next === '\n') return { value: '', end: index + 2 }
  if (next === '\r') return { value: '', end: text[index + 2] === '\n' ? index + 3 : index + 2 }
  if (next === 'x') {
    const hex = text.slice(index + 2, index + 4)
    if (/^[0-9a-f]{2}$/i.test(hex)) return { value: String.fromCharCode(Number.parseInt(hex, 16)), end: index + 4 }
  }
  if (next === 'u') {
    if (text[index + 2] === '{') {
      const close = text.indexOf('}', index + 3)
      const hex = close > index + 3 ? text.slice(index + 3, close) : ''
      if (/^[0-9a-f]{1,6}$/i.test(hex)) {
        try { return { value: String.fromCodePoint(Number.parseInt(hex, 16)), end: close + 1 } } catch {}
      }
    } else {
      const hex = text.slice(index + 2, index + 6)
      if (/^[0-9a-f]{4}$/i.test(hex)) return { value: String.fromCharCode(Number.parseInt(hex, 16)), end: index + 6 }
    }
  }
  return { value: next, end: index + 2 }
}

function scanStringLiterals(text) {
  const tokens = []
  let index = 0
  while (index < text.length) {
    const char = text[index]
    if (char === '/' && text[index + 1] === '/') {
      const newline = text.indexOf('\n', index + 2)
      index = newline < 0 ? text.length : newline + 1
      continue
    }
    if (char === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2)
      index = close < 0 ? text.length : close + 2
      continue
    }
    if (char !== '"' && char !== "'" && char !== '`') {
      index += 1
      continue
    }
    const quote = char
    const start = index
    let cursor = index + 1
    let value = ''
    let dynamic = false
    let closed = false
    while (cursor < text.length) {
      const current = text[cursor]
      if (current === '\\') {
        const decoded = decodeEscape(text, cursor)
        value += decoded.value
        cursor = decoded.end
        continue
      }
      if (current === quote) {
        closed = true
        cursor += 1
        break
      }
      if ((quote === '"' || quote === "'") && (current === '\n' || current === '\r')) break
      if (quote === '`' && current === '$' && text[cursor + 1] === '{') dynamic = true
      value += current
      cursor += 1
    }
    if (closed) {
      tokens.push({ start, end: cursor, value, dynamic })
      index = cursor
    } else {
      index = start + 1
    }
  }
  return tokens
}

function splitTopLevel(expression, separator) {
  const parts = []
  let start = 0
  let depth = 0
  let quote = null
  for (let index = 0; index < expression.length; index += 1) {
    const char = expression[index]
    if (quote !== null) {
      if (char === '\\') index += 1
      else if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char
      continue
    }
    if (char === '(' || char === '[' || char === '{') depth += 1
    else if (char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1)
    if (char === separator && depth === 0) {
      parts.push(expression.slice(start, index))
      start = index + 1
    }
  }
  parts.push(expression.slice(start))
  return parts
}

function hasOuterParens(text) {
  if (!text.startsWith('(') || !text.endsWith(')')) return false
  let depth = 0
  let quote = null
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote !== null) {
      if (char === '\\') index += 1
      else if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char
      continue
    }
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0 && index < text.length - 1) return false
    }
  }
  return depth === 0
}

function stripOuterParens(text) {
  let result = text.trim()
  while (hasOuterParens(result)) result = result.slice(1, -1).trim()
  return result
}

function unique(values) {
  return [...new Set(values.filter(value => typeof value === 'string' && value.length > 0))]
}

function evaluateOperand(expression, resolved) {
  let text = stripOuterParens(expression)
  if (text.length === 0) return []
  const tokens = scanStringLiterals(text)
  if (tokens.length === 1 && tokens[0].start === 0 && tokens[0].end === text.length) {
    if (tokens[0].dynamic) return []
    return [tokens[0].value]
  }
  if (/^[A-Za-z_$][\w$]*$/.test(text)) return [...(resolved.get(text) ?? [])]
  const joinMatch = /^path(?:\.win32)?\.(join|resolve)\(([\s\S]*)\)$/.exec(text)
  if (joinMatch) {
    const args = splitTopLevel(joinMatch[2], ',')
    if (args.length === 0) return []
    let combinations = ['']
    for (const arg of args) {
      const values = evaluateOperand(arg, resolved)
      if (values.length === 0) return []
      combinations = combinations.flatMap(prefix => values.map(value => prefix === '' ? value : prefix + '\u0000' + value))
    }
    const output = []
    for (const combination of combinations) {
      const pieces = combination.split('\u0000')
      if (pieces.length === 0 || !isAbsoluteWindowsPath(pieces[0])) continue
      try {
        const value = joinMatch[1] === 'join'
          ? path.win32.join(...pieces)
          : path.win32.resolve(...pieces)
        const normalized = normalizeAbsolute(value)
        if (normalized) output.push(normalized)
      } catch {}
    }
    return unique(output)
  }
  const summands = splitTopLevel(text, '+')
  if (summands.length > 1) {
    let combinations = ['']
    for (const summand of summands) {
      const values = evaluateOperand(summand, resolved)
      if (values.length === 0) return []
      combinations = combinations.flatMap(prefix => values.map(value => prefix + value))
    }
    return combinations
  }
  return []
}

function assignmentExpression(text, start) {
  let depth = 0
  let quote = null
  let index = start
  for (; index < text.length; index += 1) {
    const char = text[index]
    if (quote !== null) {
      if (char === '\\') index += 1
      else if (char === quote) quote = null
      continue
    }
    if (char === '/' && text[index + 1] === '/') {
      const newline = text.indexOf('\n', index + 2)
      index = newline < 0 ? text.length : newline - 1
      continue
    }
    if (char === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2)
      index = close < 0 ? text.length : close + 1
      continue
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char
      continue
    }
    if (char === '(' || char === '[' || char === '{') depth += 1
    else if (char === ')' || char === ']' || char === '}') {
      if (depth === 0) break
      depth -= 1
    }
    if (depth === 0 && (char === ';' || char === '\n')) {
      const before = text.slice(start, index).trimEnd()
      if (char === '\n' && before.endsWith('+')) continue
      break
    }
  }
  return text.slice(start, index).trim()
}

function resolveAssignments(text) {
  const resolved = new Map()
  const assignments = []
  const pattern = /(?:^|[;\n{}])\s*(?:(?:const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=(?!=|>)\s*/g
  let match
  while ((match = pattern.exec(text)) !== null) {
    const name = match[1]
    const start = match.index + match[0].length
    const expression = assignmentExpression(text, start)
    if (expression.length > 0) assignments.push({ name, expression, done: false })
    if (pattern.lastIndex === match.index) pattern.lastIndex += 1
  }
  for (let pass = 0; pass < 6; pass += 1) {
    let progress = false
    for (const assignment of assignments) {
      if (assignment.done) continue
      const values = evaluateOperand(assignment.expression, resolved)
        .map(normalizeAbsolute)
        .filter(Boolean)
      if (values.length === 0) continue
      const current = resolved.get(assignment.name) ?? new Set()
      for (const value of values) current.add(value)
      resolved.set(assignment.name, current)
      assignment.done = true
      progress = true
    }
    if (!progress) break
  }
  return resolved
}

function extractAbsolutePathPieces(value) {
  const found = []
  const pattern = /(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\r\n"'`<>|?*]+/g
  let match
  while ((match = pattern.exec(value)) !== null) {
    const raw = match[0].replace(/[.,;]+$/, '')
    const normalized = normalizeAbsolute(raw)
    if (normalized) found.push(normalized)
  }
  return found
}

function findMatchingParen(text, open) {
  let depth = 0
  let quote = null
  for (let index = open; index < text.length; index += 1) {
    const char = text[index]
    if (quote !== null) {
      if (char === '\\') index += 1
      else if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char
      continue
    }
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

/**
 * Return logical download targets explicitly present in program text.
 * A `.part`, `.crdownload`, `.download`, `.partial`, or `.tmp` path is grouped
 * with its final destination so a rename cannot create a second record.
 * Comments and non-download content extensions are ignored. This function has
 * no filesystem side effects; the observer stats these paths separately.
 */
export function extractObservedTargets(code, options = {}) {
  if (typeof code !== 'string' || code.trim().length === 0) return []
  const text = code.length > MAX_CODE_CHARS ? code.slice(0, MAX_CODE_CHARS) : code
  const description = typeof options.description === 'string' ? options.description : ''
  const hinted = DOWNLOAD_HINT.test(text) || DOWNLOAD_HINT.test(description)
  const resolved = resolveAssignments(text)
  const rawPaths = new Set()
  const add = value => {
    const normalized = normalizeAbsolute(value)
    if (normalized && isCandidateFile(normalized, hinted)) rawPaths.add(normalized)
  }
  const addPieces = value => {
    for (const piece of extractAbsolutePathPieces(value)) add(piece)
  }

  for (const token of scanStringLiterals(text)) {
    if (token.dynamic) continue
    add(token.value)
    addPieces(token.value)
  }
  for (const values of resolved.values()) {
    for (const value of values) add(value)
  }

  // Inline expressions such as fs.statSync(root + '\\models\\x.pth') do not
  // create a variable, so combine resolved bases with their adjacent literals.
  const tokens = scanStringLiterals(text)
  for (const [name, bases] of resolved) {
    const safeName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(`\\b${safeName}\\s*\\+\\s*`, 'g')
    let match
    while ((match = pattern.exec(text)) !== null) {
      const start = match.index + match[0].length
      const token = tokens.find(item => item.start === start && !item.dynamic)
      if (!token) continue
      for (const base of bases) add(base + token.value)
    }
  }

  // path.join(root, 'models', 'x.pth') and path.resolve equivalents.
  const joinPattern = /\bpath(?:\.win32)?\.(?:join|resolve)\s*\(/g
  let joinMatch
  while ((joinMatch = joinPattern.exec(text)) !== null) {
    const open = text.indexOf('(', joinMatch.index)
    if (open < 0) continue
    const close = findMatchingParen(text, open)
    if (close < 0) continue
    for (const value of evaluateOperand(text.slice(joinMatch.index, close + 1), resolved)) add(value)
  }

  const targets = new Map()
  for (const filePath of rawPaths) {
    const split = splitPartialSuffix(filePath)
    const destPath = split.isPartial ? split.destPath : filePath
    const key = destPath.toLowerCase()
    let target = targets.get(key)
    if (!target) {
      target = { destPath, paths: new Set(), partialPaths: new Set() }
      targets.set(key, target)
    }
    target.paths.add(filePath)
    if (split.isPartial) {
      target.partialPaths.add(filePath)
      target.paths.add(destPath)
    }
  }
  return [...targets.values()].slice(0, MAX_PATHS).map(target => ({
    destPath: target.destPath,
    paths: [...target.paths].sort((left, right) => Number(right === target.destPath) - Number(left === target.destPath)),
    partialPaths: [...target.partialPaths],
  }))
}

/** Return only the final destination of each logical observed target. */
export function extractObservedFiles(code, options = {}) {
  return extractObservedTargets(code, options).map(target => target.destPath)
}

function pickActiveFile(record, statesByPath) {
  const existing = []
  for (const file of record.files) {
    const state = statesByPath.get(file.path)
    if (state && state.missing === false) existing.push({ ...state, isPartial: file.isPartial })
  }
  const partials = existing.filter(state => state.isPartial)
  const pool = partials.length > 0 ? partials : existing
  if (pool.length === 0) return null
  return pool.reduce((largest, state) => state.size > largest.size ? state : largest)
}

/**
 * Observe discovered files until the tool call has ended and writes settle.
 * Paths remain watched for tailMs after a fast call to catch a background
 * process launched by the program. A live observed job keeps the observer
 * alive until growth stops, the file disappears, or maxLifetimeMs expires.
 */
export class CodeFileObserver {
  constructor({
    manager,
    code,
    description = '',
    sessionId,
    sourceTool = 'cua_run_code',
    log = () => {},
    pollMs = 500,
    settleMs = 12_000,
    tailMs = 2 * 60_000,
    thresholdBytes = 64 * 1024,
    maxLifetimeMs = 2 * 60 * 60_000,
    now = Date.now,
    onDone = () => {},
  }) {
    this.manager = manager
    this.sourceTool = sourceTool
    this.sessionId = sessionId
    this.log = log
    this.pollMs = pollMs
    this.settleMs = settleMs
    this.tailMs = tailMs
    this.thresholdBytes = thresholdBytes
    this.maxLifetimeMs = maxLifetimeMs
    this.now = now
    this.onDone = onDone
    this.startedAt = now()
    this.callActive = true
    this.callEndedAt = 0
    this.done = false
    this.ticking = false
    this.timer = undefined
    this.candidates = extractObservedTargets(code, { description }).map(target => {
      let statError = null
      const files = target.paths.map(filePath => {
        let baselineExists = false
        let baselineSize = 0
        try {
          const stat = fs.statSync(filePath)
          baselineExists = stat.isFile()
          baselineSize = baselineExists ? stat.size : 0
        } catch (error) {
          if (!error || error.code !== 'ENOENT') statError = error
        }
        return {
          path: filePath,
          isPartial: target.partialPaths.includes(filePath),
          baselineExists,
          baselineSize,
        }
      })
      const record = {
        destPath: target.destPath,
        files,
        filesByPath: new Map(files.map(file => [file.path, file])),
        size: 0,
        initialSize: 0,
        seenPresence: files.some(file => file.baselineExists),
        lastGrowthAt: this.startedAt,
        lastPresentAt: this.startedAt,
        missingSince: 0,
        jobId: null,
        done: false,
        ignored: false,
        statErrorLogged: false,
        snapshot: { present: false, size: 0, activePath: null, states: new Map() },
      }
      const baselineStates = new Map(files.map(file => [file.path, {
        path: file.path,
        missing: !file.baselineExists,
        size: file.baselineSize,
      }]))
      const baseline = pickActiveFile(record, baselineStates)
      record.size = baseline ? baseline.size : 0
      record.initialSize = record.size
      record.ignored = files.every(file => !file.baselineExists) && statError !== null
      return {
        ...record,
      }
    })
    if (this.candidates.length > 0) {
      this.log(`observing external file growth session=${sessionId} tool=${sourceTool} candidates=${this.candidates.length}`)
    }
  }

  start() {
    if (this.timer || this.done || this.candidates.length === 0) return this
    this.timer = setInterval(() => { void this.tick() }, this.pollMs)
    this.timer.unref?.()
    return this
  }

  endCall() {
    if (!this.callActive) return
    this.callActive = false
    this.callEndedAt = this.now()
  }

  async stat(filePath) {
    try {
      const stat = await fs.promises.stat(filePath)
      if (!stat.isFile()) return { missing: true }
      return { size: stat.size }
    } catch (error) {
      if (error && error.code === 'ENOENT') return { missing: true }
      return { missing: true, error }
    }
  }

  async readGroup(record) {
    const states = new Map()
    let error = null
    for (const file of record.files) {
      const result = await this.stat(file.path)
      if (result.error && !error) error = result.error
      states.set(file.path, {
        path: file.path,
        missing: result.missing === true,
        size: Number.isFinite(result.size) ? result.size : 0,
      })
    }
    if (error && !record.statErrorLogged) {
      this.log('external file observation stat failed', error)
      record.statErrorLogged = true
    }
    const active = pickActiveFile(record, states)
    return {
      states,
      activePath: active ? active.path : null,
      present: active !== null,
      size: active ? active.size : 0,
    }
  }

  finishJob(record, status, code, error) {
    if (!record.jobId || record.done) return
    try {
      this.manager.finishObservation({
        jobId: record.jobId,
        status,
        bytes: record.size,
        code,
        error,
      })
      this.log(`external file observation ${status === 'completed' ? 'finished' : 'interrupted'} session=${this.sessionId} path=${record.destPath}`)
    } catch (caught) {
      this.log('could not finish external file observation', caught)
    }
    record.done = true
  }

  startJob(record) {
    const started = this.manager.observeStart({
      sessionId: this.sessionId,
      destination: record.destPath,
      tool: this.sourceTool,
      bytes: record.size,
    })
    if (started && started.ok === true) {
      record.jobId = started.jobId
      record.lastGrowthAt = this.now()
      this.log(`observed external file started session=${this.sessionId} path=${record.destPath} tool=${this.sourceTool}`)
      return true
    }
    if (started && started.skipped === true) {
      record.ignored = true
      return false
    }
    record.ignored = true
    return false
  }

  isRelocation(record) {
    if (record.jobId || record.seenPresence || !record.snapshot.present) return false
    if (record.snapshot.size < this.thresholdBytes) return false
    for (const other of this.candidates) {
      if (other === record) continue
      for (const [filePath, file] of other.filesByPath) {
        if (!file.baselineExists || file.baselineSize <= 0) continue
        if (file.baselineSize !== record.snapshot.size) continue
        const state = other.snapshot.states.get(filePath)
        if (!state) continue
        // A move/copy between two paths named by the same program materializes
        // the destination at the already-existing source size in one poll.
        if (state.missing || state.size === file.baselineSize) return true
      }
    }
    return false
  }

  async tick() {
    if (this.done || this.ticking) return
    this.ticking = true
    try {
      const now = this.now()
      if (now - this.startedAt >= this.maxLifetimeMs) {
        for (const record of this.candidates) {
          if (record.jobId && !record.done) {
            this.finishJob(record, 'interrupted', 'OBSERVATION_TIMEOUT', 'File observation reached its time limit before the write settled.')
          }
          record.done = true
        }
        this.log(`external file observation timed out session=${this.sessionId}`)
        this.stop()
        return
      }

      // Read every group before deciding whether a new file is a download or
      // just a local move/copy from another path named in the same program.
      for (const record of this.candidates) {
        if (record.done || record.ignored) continue
        record.snapshot = await this.readGroup(record)
      }
      for (const record of this.candidates) {
        if (record.done || record.ignored) continue
        if (!record.seenPresence && record.snapshot.present) {
          if (this.isRelocation(record)) {
            record.ignored = true
            this.log(`skipping external relocation session=${this.sessionId} path=${record.destPath} bytes=${record.snapshot.size}`)
            continue
          }
          // A path that materialized in this poll but is not a relocation may
          // be a normal completed write; mark it as seen and observe growth.
          if (record.snapshot.size > 0) record.seenPresence = true
        }
      }

      for (const record of this.candidates) {
        if (record.done || record.ignored) continue
        const snapshot = record.snapshot
        if (!snapshot.present) {
          if (record.jobId) {
            if (record.missingSince === 0) record.missingSince = now
            this.manager.observeHeartbeat(record.jobId)
            if (!this.callActive && now - record.missingSince >= this.settleMs) {
              this.finishJob(record, 'interrupted', 'OBSERVATION_LOST', 'The observed file is no longer present; it may have been moved or renamed.')
            }
          } else if (!this.callActive && now - this.callEndedAt >= this.tailMs) {
            record.done = true
          }
          continue
        }
        record.missingSince = 0
        record.lastPresentAt = now
        const size = snapshot.size
        if (!record.jobId) {
          const baselineFile = record.filesByPath.get(snapshot.activePath)
          const baseSize = baselineFile ? baselineFile.baselineSize : record.initialSize
          const growth = size - baseSize
          record.size = size
          if (growth >= this.thresholdBytes && size > 0) {
            if (this.startJob(record)) continue
          } else if (!this.callActive && now - this.callEndedAt >= this.tailMs) {
            record.done = true
          }
          continue
        }

        if (size !== record.size) {
          record.size = size
          record.lastGrowthAt = now
          try {
            this.manager.observeProgress({ jobId: record.jobId, bytes: size })
          } catch (error) {
            if (error && error.code === 'JOB_FINISHED') {
              // Another observer polling the same final destination may have
              // closed the shared card during a brief quiet period. Reuse that
              // card instead of creating a duplicate record.
              const reopened = this.manager.observeStart({
                sessionId: this.sessionId,
                destination: record.destPath,
                tool: this.sourceTool,
                bytes: size,
              })
              if (reopened && reopened.ok === true) {
                record.jobId = reopened.jobId
                record.lastGrowthAt = now
              } else {
                record.ignored = true
              }
            } else {
              this.log('could not report observed file progress', error)
            }
          }
        } else {
          this.manager.observeHeartbeat(record.jobId)
        }
        if (!this.callActive && now - record.lastGrowthAt >= this.settleMs) {
          this.finishJob(record, 'completed')
        }
      }

      if (!this.callActive && this.candidates.every(record => record.done || record.ignored)) this.stop()
    } catch (error) {
      this.log('external file observation tick failed', error)
    } finally {
      this.ticking = false
    }
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    if (this.done) return
    this.done = true
    try { this.onDone(this) } catch {}
  }
}
