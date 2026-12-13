/**
 * 持久化失败必须 fail-closed：任何 create/append/flush/close 失败都不能返回成功，
 * 也不能写去重表。整个测试在临时 HOME 中运行，不碰真实 ~/.dsh。
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'foreign-durability-'))
process.env.HOME = home

const { adapters, importSession, startSingleImport, startProjectImport } = await import('./index.js')
adapters.test = {
  id: 'test',
  label: 'test',
  async detect() { return true },
  async list() { return [] },
  async turns() {
    return [{ n: 1, time: '2026-01-01T00:00:00.000Z', user: 'hello', answer: 'world', tools: 0 }]
  },
}

function mockCtx(failAt) {
  const state = { closed: false, appended: false, flushed: false, cold: false }
  const ctx = {
    sessions: {
      prepare(id, { seed, meta }) {
        const events = [...seed]
        if (events.at(-1)?.type !== 'session/end-seed') events.push({ type: 'session/end-seed', seq: events.length, time: events.at(-1).time, data: {} })
        return { header: { type: 'session', version: 4, id, ...meta }, snapshotEvents: () => events }
      },
    },
    sessionPersistence: {
      async create(header) {
        if (failAt === 'create') throw new Error('create failed')
        return {
          async append() { if (failAt === 'append') throw new Error('append failed'); state.appended = true },
          async flush() { if (failAt === 'flush') throw new Error('flush failed'); state.flushed = true },
          async close() { state.closed = true; if (failAt === 'close') throw new Error('close failed') },
        }
      },
    },
    get() {
      return { coldSnapshot() { state.cold = true } }
    },
    workspaceRegistry: { async create(cwd, title) { return { id: 'ws', title, async attachSession() {} } } },
  }
  return { ctx, state }
}

const mapFile = join(home, '.dsh', 'foreign-sessions', 'imported-manual.json')
let failures = 0
for (const failAt of ['create', 'append', 'flush', 'close']) {
  const { ctx, state } = mockCtx(failAt)
  let rejected = false
  try {
    await importSession(ctx, { agent: 'test', id: 's1', targetCwd: join(home, 'project'), title: 't' })
  } catch {
    rejected = true
  }
  let remembered = false
  try { remembered = Object.keys(JSON.parse(await readFile(mapFile, 'utf8'))).includes('test:s1') } catch {}
  const ok = rejected && !remembered && (failAt === 'create' || state.closed)
  console.log(`${ok ? '✅' : '❌'} ${failAt} 失败 → reject=${rejected}, remembered=${remembered}, closed=${state.closed}`)
  if (!ok) failures++
}

const { ctx, state } = mockCtx(null)
const result = await importSession(ctx, { agent: 'test', id: 's1', targetCwd: join(home, 'project'), title: 't' })
const remembered = Object.keys(JSON.parse(await readFile(mapFile, 'utf8'))).includes('test:s1')
const ok = result.sessionId.startsWith('import-test-') && state.appended && state.flushed && state.closed && state.cold && remembered
console.log(`${ok ? '✅' : '❌'} 成功路径 → session=${result.sessionId}, events=${result.events}, remembered=${remembered}`)
if (!ok) failures++

const jobCtx = mockCtx(null).ctx
const job = startSingleImport(jobCtx, { agent: 'test', id: 's2', targetCwd: join(home, 'project2'), title: 'job' })
for (let i = 0; i < 100 && job.state === 'running'; i++) {
  await new Promise((resolve) => setTimeout(resolve, 5))
}
const phases = new Set(job.phaseHistory)
const jobOk = job.state === 'done' && job.result?.sessionId && phases.has('reading') && phases.has('writing') && phases.has('persisting') && phases.has('done')
console.log(`${jobOk ? '✅' : '❌'} 异步任务 → state=${job.state}, phases=${[...phases].join('→')}`)
if (!jobOk) failures++

adapters.test.list = async () => [
  { agent: 'test', id: 'main', title: 'main', cwd: join(home, 'project3'), kind: 'main', origin: 'user', updatedAt: 1 },
  { agent: 'test', id: 'sub', title: 'sub', cwd: join(home, 'project3'), kind: 'sub', origin: 'subagent', updatedAt: 2 },
  { agent: 'test', id: 'fork', title: 'fork', cwd: join(home, 'project3'), kind: 'fork', origin: 'user', updatedAt: 3 },
  { agent: 'test', id: 'exec', title: 'exec', cwd: join(home, 'project3'), kind: 'main', origin: 'exec', updatedAt: 4 },
  { agent: 'test', id: 'unknown', title: 'unknown', cwd: join(home, 'project3'), kind: 'unknown', origin: 'user', updatedAt: 5 },
]
const projectJob = startProjectImport(mockCtx(null).ctx, { agent: 'test', cwd: join(home, 'project3'), kinds: ['main'] })
for (let i = 0; i < 100 && projectJob.state === 'running'; i++) await new Promise((resolve) => setTimeout(resolve, 5))
const projectOk = projectJob.state === 'done' && projectJob.total === 1 && projectJob.imported === 1 && projectJob.results[0]?.id === 'main'
console.log(`${projectOk ? '✅' : '❌'} 整项目类型范围 → total=${projectJob.total}, imported=${projectJob.imported}, results=${projectJob.results.map((r) => r.id).join(',')}`)
if (!projectOk) failures++

adapters.test.list = async () => { throw new Error('scan failed') }
const scanJob = startProjectImport(mockCtx(null).ctx, { agent: 'test', cwd: join(home, 'project4'), kinds: ['main'] })
for (let i = 0; i < 100 && scanJob.state === 'running'; i++) await new Promise((resolve) => setTimeout(resolve, 5))
const scanOk = scanJob.state === 'error' && scanJob.message.includes('项目扫描失败')
console.log(`${scanOk ? '✅' : '❌'} 扫描失败不伪装成功 → state=${scanJob.state}`)
if (!scanOk) failures++

await rm(home, { recursive: true, force: true })
if (failures) process.exit(1)
