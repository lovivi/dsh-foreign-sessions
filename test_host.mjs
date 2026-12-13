/**
 * Host 半端离线自测：对每个适配器跑「发现 → 预览 → 导入」，再用官方 codec 校验事件流。
 * 用法: node test_host.mjs [每个适配器导入的轮数]
 */
import { Readable } from 'node:stream'
import { adapters, apply, importSession } from './index.js'

const CATALOG = process.env.DSH_FORMAT_CATALOG
  || '/home/song/.nvm/versions/node/v22.22.2/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-session-format-catalog/lib/index.js'

const N = Number(process.argv[2] || 5)

function mockCtx() {
  const state = {
    routes: [], events: [], prepared: null, persistedHeader: null,
    flushed: false, closed: false, coldSnapshots: [], attached: [],
    createCalls: 0,
  }
  const ctx = {
    effect(fn) { fn(); return () => {} },
    webServer: { register(route) { state.routes.push(route); return () => {} } },
    sessions: {
      create() { state.createCalls++; throw new Error('import must not publish a live session') },
      prepare(id, { seed, meta }) {
        state.prepared = { id, seed, meta }
        const events = seed.map((e) => ({ ...e }))
        if (events.at(-1)?.type !== 'session/end-seed') {
          events.push({ type: 'session/end-seed', seq: events.length, time: events.at(-1)?.time || Date.now(), data: {} })
        }
        const header = { type: 'session', version: 4, id, ...meta }
        return { header, snapshotEvents() { return events } }
      },
    },
    sessionPersistence: {
      async create(header) {
        state.persistedHeader = header
        return {
          async append(events) { state.events = events.map((e) => ({ ...e })) },
          async flush() { state.flushed = true },
          async close() { state.closed = true },
        }
      },
    },
    get(name) {
      if (name === 'sessionProjectionCache') return {
        coldSnapshot(header, inherited, events) { state.coldSnapshots.push({ header, inherited, events }) },
      }
      return undefined
    },
    workspaceRegistry: {
      async create(cwd, title) {
        return { id: 'ws-1', title, async attachSession(id) { state.attached.push(id) } }
      },
    },
  }
  return { ctx, state }
}

function callRoute(route, { method = 'GET', url, body }) {
  return new Promise((resolve) => {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : [])
    req.method = method
    req.url = url
    const chunks = []
    const res = {
      writeHead(code, headers) { this.code = code },
      end(data) { if (data) chunks.push(Buffer.from(data)); resolve({ code: this.code, body: Buffer.concat(chunks).toString('utf8') }) },
    }
    route.handler(req, res).catch((e) => resolve({ code: 500, body: String(e) }))
  })
}

const { sessionFormatCatalog } = await import(CATALOG)
const { Session } = await import('/home/song/.nvm/versions/node/v22.22.2/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-session/lib/index.js')

for (const [id, adapter] of Object.entries(adapters)) {
  console.log('\n' + '='.repeat(60))
  const t0 = Date.now()
  const available = await adapter.detect().catch(() => false)
  if (!available) { console.log(`[${id}] 不可用（未安装）`); continue }
  const list = await adapter.list()
  const byCwd = new Map()
  for (const s of list) byCwd.set(s.cwd, (byCwd.get(s.cwd) ?? 0) + 1)
  console.log(`[${id}] 会话 ${list.length} · 项目 ${byCwd.size} · 列表耗时 ${Date.now() - t0}ms`)
  const top = [...byCwd.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2)
  for (const [cwd, n] of top) console.log(`         ${n} 会话 · ${cwd}`)

  const target = list[0]
  if (!target) { console.log(`[${id}] 没有可测会话`); continue }
  const preview = await adapter.turns(target.id, 2)
  console.log(`[${id}] 预览 ${target.title.slice(0, 40)} → ${preview.length} 轮`)
  for (const t of preview) console.log(`         Q: ${t.user.slice(0, 50).replace(/\n/g, ' ')} | A: ${(t.answer || '').slice(0, 40).replace(/\n/g, ' ')}`)

  const { ctx, state } = mockCtx()
  const result = await importSession(ctx, { agent: id, id: target.id, targetCwd: '/tmp/foreign-import-test', lastN: N, title: target.title })
  const restore = sessionFormatCatalog.createRestore(
    { type: 'session', version: 4, id: 'test', createdAt: state.events[0].time, cwd: result.cwd, isSeeded: false, delegationDepth: 0, agentPreset: 'standard' },
    { recovery: 'recoverable', validation: 'current' })
  let bad = 0
  for (const ev of state.events) { try { restore.decodeRow(ev) } catch (e) { bad++; console.error('   ❌', ev.type, e.message) } }
  const cur = restore.finish()
  const title = state.events.find((e) => e.type === 'session/title')
  const firstTurnEnd = state.events.findIndex((e) => e.type === 'turn/end')
  const titleIndex = state.events.indexOf(title)
  const checks = {
    '不发布 live session': state.createCalls === 0,
    '持久化 flush': state.flushed,
    '持久化 close': state.closed,
    '标题冷缓存': state.coldSnapshots.length === 1,
    '标题固定': title?.data?.source?.kind === 'user' && title.data.messageSeqs.length === 0,
    '标题在首轮后': titleIndex > firstTurnEnd,
    '头部一致': JSON.stringify(state.persistedHeader) === JSON.stringify({ type: 'session', version: 4, id: result.sessionId, cwd: result.cwd, createdAt: state.prepared.meta.createdAt, isSeeded: false, delegationDepth: 0, agentPreset: 'standard' }),
    '挂到项目': state.attached.includes(result.sessionId),
    '时间合法': state.events.every((e) => Number.isSafeInteger(e.time) && e.time >= 0),
  }
  // 用真实 Session 验证 rewind 的 replace 标记可追加，且不会破坏受保护系统头。
  try {
    const detached = Session.create(result.sessionId, state.events, state.persistedHeader, 0, [])
    const target = state.events.find((e) => e.type === 'user/message' && e.data.source.kind === 'user')
    const surface = detached.surface.nodes
    const start = surface.indexOf(target.seq)
    detached.append('user/message', {
      id: `rewind-${id}`, role: 'user', content: [{ type: 'text', text: '(empty message)' }], source: { kind: 'dsh-rewind' },
    }, {
      surfaceOp: { op: 'replace', startSeq: target.seq, endSeq: surface.at(-1) },
      sourceEventSeqs: surface.slice(start),
    })
    const rr = sessionFormatCatalog.createRestore(state.persistedHeader, { recovery: 'recoverable', validation: 'current' })
    for (const ev of detached.snapshotEvents()) rr.decodeRow(ev)
    rr.finish()
    checks['rewind 标记通过'] = detached.surface.nodes.includes(state.events.find((e) => e.type === 'system/message').seq)
  } catch (e) {
    checks['rewind 标记通过'] = false
    console.error('   rewind 校验失败:', e.message)
  }

  const failed = []
  for (const [name, ok] of Object.entries(checks)) if (!ok) { bad++; failed.push(name) }
  console.log(`[${id}] 导入 ${result.turns} 轮 / ${result.events} 事件 / ${result.chars} 字 → ${bad ? `❌ ${bad} 项失败: ${failed.join(', ')}` : `✅ codec + 生命周期 + rewind 通过（${cur.events.length}）`}`)
  if (bad) process.exitCode = 1
}

// /agents 路由
const { ctx, state } = mockCtx()
apply(ctx, { adapters: ['kimi-code', 'claude-code', 'codex'] })
const r = await callRoute(state.routes[0], { url: '/api/foreign/agents' })
console.log('\n[route] /agents →', r.code, r.body.slice(0, 220))
const rAll = await callRoute(state.routes[0], { url: '/api/foreign/sessions?agent=all' })
console.log('[route] /sessions?agent=all →', rAll.code, '会话数', JSON.parse(rAll.body).sessions.length)
