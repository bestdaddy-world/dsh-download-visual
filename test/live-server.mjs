import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startTestServer } from './support-server.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const server = await startTestServer()
server.state.slowChunkSize = 16 * 1024
server.state.slowDelayMs = 120
fs.writeFileSync(path.join(here, '.live-server-url'), server.baseUrl + '\n', 'utf8')
process.stdout.write('LIVE_SERVER_READY ' + server.baseUrl + '\n')
const stop = async () => {
  try { fs.rmSync(path.join(here, '.live-server-url'), { force: true }) } catch {}
  await server.close()
  process.exit(0)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
setInterval(() => {}, 60_000)
