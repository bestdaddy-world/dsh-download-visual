import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DownloadManager } from '../lib/manager.js'
import { CodeFileObserver, extractObservedFiles, extractObservedTargets } from '../lib/code-observer.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function waitFor(check, timeoutMs = 5_000, intervalMs = 15) {
  const started = Date.now()
  let last
  while (Date.now() - started < timeoutMs) {
    last = await check()
    if (last) return last
    await sleep(intervalMs)
  }
  throw new Error(`Timed out waiting for condition; last value: ${String(last)}`)
}

function jsString(value) {
  return "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"
}

function makeTempState(name) {
  return path.join(os.tmpdir(), `dsh-dv-observer-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}-${name}`)
}

test('extracts explicit download targets from common cua_run_code path shapes', () => {
  const root = 'C:\\models\\cache'
  const code = [
    `const root = ${jsString(root)}`,
    `const cache = path.join(root, 'cache')`,
    `const model = root + ${jsString('\\ComfyUI\\models\\sams\\sam_vit_b_01ec64.pth')}`,
    `const modelPart = model + '.part'`,
    `const weights = cache + ${jsString('\\weights\\x.safetensors')}`,
    `const archive = path.join(root, 'packs', 'pack.tar.gz')`,
    `const inline = fs.statSync(root + ${jsString('\\downloads\\inline.pt')})`,
    `const hidden = root + ${jsString('\\downloads\\.hidden-model.pt')}`,
    `const log = root + ${jsString('\\comfyui.console.log')}`,
    `const preview = root + ${jsString('\\preview.png')}`,
    `// 'C:\\ignored\\comment-only.zip'`,
    'inspect(model, weights, archive, inline, log, preview)',
  ].join('\n')
  const found = extractObservedFiles(code)
  const expected = [
    path.win32.join(root, 'ComfyUI', 'models', 'sams', 'sam_vit_b_01ec64.pth'),
    path.win32.join(root, 'cache', 'weights', 'x.safetensors'),
    path.win32.join(root, 'packs', 'pack.tar.gz'),
    path.win32.join(root, 'downloads', 'inline.pt'),
    path.win32.join(root, 'downloads', '.hidden-model.pt'),
  ]
  assert.deepEqual(found.sort(), expected.sort())
  const modelTarget = extractObservedTargets(code).find(target => target.destPath.endsWith('sam_vit_b_01ec64.pth'))
  assert.ok(modelTarget)
  assert.equal(modelTarget.destPath, path.win32.join(root, 'ComfyUI', 'models', 'sams', 'sam_vit_b_01ec64.pth'))
  assert.deepEqual(modelTarget.paths.sort(), [
    path.win32.join(root, 'ComfyUI', 'models', 'sams', 'sam_vit_b_01ec64.pth'),
    path.win32.join(root, 'ComfyUI', 'models', 'sams', 'sam_vit_b_01ec64.pth.part'),
  ].sort())
  assert.equal(found.some(item => item.includes('ignored')), false)
  const withHint = extractObservedFiles(code, { description: 'Download preview image' })
  assert.ok(withHint.includes(path.win32.join(root, 'preview.png')))
})

test('observes growing external files with real bytes but no transfer controls', async () => {
  const stateDir = makeTempState('growth')
  fs.mkdirSync(stateDir, { recursive: true })
  const manager = new DownloadManager({ stateDir })
  await manager.init()
  const target = path.join(stateDir, 'models', 'sample.safetensors')
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const code = `const output = ${jsString(target)};\ninspect(output);\n`
  const observer = new CodeFileObserver({
    manager,
    code,
    sessionId: 'other-session',
    pollMs: 20,
    settleMs: 100,
    tailMs: 400,
    thresholdBytes: 1024,
  })
  observer.start()
  try {
    fs.writeFileSync(target, Buffer.alloc(2048, 7))
    const job = await waitFor(() => manager.listForSession('other-session')[0])
    assert.equal(job.observed, true)
    assert.equal(job.sourceTool, 'cua_run_code')
    assert.equal(job.status, 'downloading')
    assert.equal(job.percent, null)
    assert.equal(job.canPause, false)
    assert.equal(job.canResume, false)
    assert.equal(job.canRetry, false)
    assert.equal(job.canCancel, false)
    assert.equal(job.canDismiss, false)
    assert.equal(manager.listForSession('main-session').length, 0)
    const rejected = manager.action(job.id, 'pause')
    assert.equal(rejected.ok, false)
    assert.equal(rejected.code, 'OBSERVED_ONLY')

    fs.appendFileSync(target, Buffer.alloc(4096, 9))
    const progressed = await waitFor(() => {
      const current = manager.listForSession('other-session')[0]
      return current && current.bytes >= 6144 ? current : null
    })
    assert.equal(progressed.bytes, 6144)
    assert.equal(progressed.percent, null)
    // The execution is still live, so a quiet file must not be declared finished.
    await sleep(150)
    assert.equal(manager.listForSession('other-session')[0].status, 'downloading')

    observer.endCall()
    const finished = await waitFor(() => {
      const current = manager.listForSession('other-session')[0]
      return current && current.status === 'completed' ? current : null
    })
    assert.equal(finished.bytes, 6144)
    assert.equal(finished.observed, true)
    assert.equal(finished.canPause, false)
    assert.equal(finished.canRetry, false)
    assert.equal(finished.canDismiss, true)
    assert.throws(
      () => manager.recordProgress({ jobId: job.id, attempt: 1, bytes: 1 }),
      /observed only/i,
    )
  } finally {
    observer.stop()
    manager.dispose()
    fs.rmSync(stateDir, { recursive: true, force: true })
  }
})

test('ends an observation as interrupted when the tracked file disappears', async () => {
  const stateDir = makeTempState('lost')
  fs.mkdirSync(stateDir, { recursive: true })
  const manager = new DownloadManager({ stateDir })
  await manager.init()
  const target = path.join(stateDir, 'downloads', 'missing-later.pt')
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const observer = new CodeFileObserver({
    manager,
    code: `const target = ${jsString(target)};`,
    sessionId: 'lost-session',
    pollMs: 20,
    settleMs: 80,
    tailMs: 300,
    thresholdBytes: 512,
  })
  observer.start()
  try {
    fs.writeFileSync(target, Buffer.alloc(2048))
    const job = await waitFor(() => manager.listForSession('lost-session')[0])
    fs.rmSync(target)
    observer.endCall()
    const finished = await waitFor(() => {
      const current = manager.listForSession('lost-session')[0]
      return current && current.status === 'interrupted' ? current : null
    })
    assert.equal(finished.errorCode, 'OBSERVATION_LOST')
    assert.equal(finished.canRetry, false)
    assert.equal(finished.canDismiss, true)
  } finally {
    observer.stop()
    manager.dispose()
    fs.rmSync(stateDir, { recursive: true, force: true })
  }
})

test('merges a partial and final path into one observed record across rename', async () => {
  const stateDir = makeTempState('rename')
  fs.mkdirSync(stateDir, { recursive: true })
  const manager = new DownloadManager({ stateDir })
  await manager.init()
  const target = path.join(stateDir, 'downloads', 'model.safetensors')
  const part = target + '.part'
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const code = `const target = ${jsString(target)};\nconst part = target + '.part';\ninspect(target, part);\n`
  const timing = { pollMs: 20, settleMs: 100, tailMs: 300, thresholdBytes: 1024 }
  const first = new CodeFileObserver({ manager, code, sessionId: 'rename-session', ...timing })
  first.start()
  let second
  try {
    fs.writeFileSync(part, Buffer.alloc(2048, 4))
    const job = await waitFor(() => manager.listForSession('rename-session')[0])
    assert.equal(job.name, 'model.safetensors')
    assert.equal(job.path, path.resolve(target))
    fs.appendFileSync(part, Buffer.alloc(4096, 5))
    await waitFor(() => {
      const current = manager.listForSession('rename-session')[0]
      return current && current.bytes >= 6144 ? current : null
    })
    // A later cua_run_code poll that mentions only the final path shares the
    // same card rather than creating another record.
    second = new CodeFileObserver({
      manager,
      code: `const finalPath = ${jsString(target)};\ninspect(finalPath);\n`,
      sessionId: 'rename-session',
      ...timing,
    })
    second.start()
    fs.renameSync(part, target)
    first.endCall()
    second.endCall()
    const finished = await waitFor(() => {
      const current = manager.listForSession('rename-session')[0]
      return current && current.status === 'completed' ? current : null
    })
    assert.equal(finished.name, 'model.safetensors')
    assert.equal(finished.path, path.resolve(target))
    assert.equal(finished.bytes, 6144)
    assert.equal(manager.listForSession('rename-session').length, 1)
    await waitFor(() => first.done && second.done)
  } finally {
    first.stop()
    second?.stop()
    manager.dispose()
    fs.rmSync(stateDir, { recursive: true, force: true })
  }
})

test('does not turn a local move between two named paths into a download', async () => {
  const stateDir = makeTempState('move')
  fs.mkdirSync(stateDir, { recursive: true })
  const manager = new DownloadManager({ stateDir })
  await manager.init()
  const source = path.join(stateDir, 'cache', 'already-downloaded.bin')
  const destination = path.join(stateDir, 'models', 'already-downloaded.bin')
  fs.mkdirSync(path.dirname(source), { recursive: true })
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  fs.writeFileSync(source, Buffer.alloc(4096, 8))
  const code = `const source = ${jsString(source)};\nconst destination = ${jsString(destination)};\n`
  const observer = new CodeFileObserver({
    manager,
    code,
    sessionId: 'move-session',
    pollMs: 20,
    settleMs: 80,
    tailMs: 150,
    thresholdBytes: 1024,
  })
  observer.start()
  try {
    fs.renameSync(source, destination)
    observer.endCall()
    await waitFor(() => observer.done)
    assert.equal(manager.listForSession('move-session').length, 0)
  } finally {
    observer.stop()
    manager.dispose()
    fs.rmSync(stateDir, { recursive: true, force: true })
  }
})

test('restart makes an active observation interrupted without offering resume', async () => {
  const stateDir = makeTempState('restart')
  fs.mkdirSync(stateDir, { recursive: true })
  const manager = new DownloadManager({ stateDir })
  await manager.init()
  const target = path.join(stateDir, 'weights.pt')
  const started = manager.observeStart({ sessionId: 'restart-session', destination: target, bytes: 2048, tool: 'cua_run_code' })
  assert.equal(started.ok, true)
  manager.dispose()

  const reloaded = new DownloadManager({ stateDir })
  await reloaded.init()
  try {
    const job = reloaded.listForSession('restart-session')[0]
    assert.equal(job.observed, true)
    assert.equal(job.status, 'interrupted')
    assert.equal(job.errorCode, 'OBSERVATION_ENDED')
    assert.equal(job.canRetry, false)
    assert.equal(job.canResume, false)
    assert.equal(job.canDismiss, true)
    assert.equal(reloaded.action(job.id, 'retry').code, 'OBSERVED_ONLY')
    assert.equal(reloaded.action(job.id, 'dismiss').ok, true)
  } finally {
    reloaded.dispose()
    fs.rmSync(stateDir, { recursive: true, force: true })
  }
})
