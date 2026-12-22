import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMortixSyncEngine, resolveMortixApiBase } from '../sync.js'
import type { MortixAccount, MortixSyncPushChange } from '../types.js'

const account: MortixAccount = {
  id: 'usr_test',
  username: 'tester',
  displayName: 'Tester',
  role: 'user',
}

let caseSeq = 0
function nextAppId(): string {
  caseSeq += 1
  return `test-app-${Date.now()}-${caseSeq}`
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

interface PushBody {
  appId: string
  clientId: string
  changes: MortixSyncPushChange[]
}

function installFetchMock(handlers: {
  loggedIn?: boolean
  onPush?: (body: PushBody, callIndex: number) => unknown
  onPull?: (url: URL) => unknown
}): { pushBodies: PushBody[]; pullUrls: URL[]; fetchMock: ReturnType<typeof vi.fn> } {
  const pushBodies: PushBody[] = []
  const pullUrls: URL[] = []
  const loggedIn = handlers.loggedIn !== false
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const url = new URL(urlStr, 'http://localhost')
    if (url.pathname === '/api/auth/me') {
      return jsonResponse({
        ok: true,
        authenticated: loggedIn,
        user: loggedIn ? account : null,
      })
    }
    if (url.pathname === '/api/sync/push') {
      const body = JSON.parse(String(init?.body ?? '{}')) as PushBody
      const index = pushBodies.length
      pushBodies.push(body)
      if (handlers.onPush) {
        return jsonResponse(handlers.onPush(body, index))
      }
      return jsonResponse({
        ok: true,
        appId: body.appId,
        acceptedEventIds: body.changes.map((c) => c.eventId),
        accepted: body.changes.map((c, i) => ({
          eventId: c.eventId,
          collection: c.collection,
          recordId: c.recordId,
          op: c.op,
          rev: c.rev,
          seq: i + 1,
        })),
        conflicts: [],
        serverSeq: body.changes.length,
      })
    }
    if (url.pathname === '/api/sync/pull') {
      pullUrls.push(url)
      if (handlers.onPull) {
        return jsonResponse(handlers.onPull(url))
      }
      return jsonResponse({
        ok: true,
        appId: url.searchParams.get('appId'),
        changes: [],
        nextSeq: Number(url.searchParams.get('sinceSeq') ?? 0),
        hasMore: false,
      })
    }
    return jsonResponse({ ok: false, error: 'not found' }, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
  return { pushBodies, pullUrls, fetchMock }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('resolveMortixApiBase', () => {
  it('resolves the API base for shell, apps and standalone app routes', () => {
    expect(resolveMortixApiBase({ pathname: '/' })).toBe('')
    expect(resolveMortixApiBase({ pathname: '/apps/' })).toBe('')
    expect(resolveMortixApiBase({ pathname: '/apps' })).toBe('')
    expect(resolveMortixApiBase({ pathname: '/my/' })).toBe('')
    expect(resolveMortixApiBase({ pathname: '/my' })).toBe('')
    expect(resolveMortixApiBase({ pathname: '/admin/' })).toBe('')
    expect(resolveMortixApiBase({ pathname: '/shell/' })).toBe('')
    expect(resolveMortixApiBase({ pathname: '/p/quick-notes/' })).toBe('')
    expect(resolveMortixApiBase({ pathname: '/proxy/4173/apps/' })).toBe('/proxy/4173')
    expect(resolveMortixApiBase({ pathname: '/proxy/4173/apps' })).toBe('/proxy/4173')
    expect(resolveMortixApiBase({ pathname: '/proxy/4173/my/' })).toBe('/proxy/4173')
    expect(resolveMortixApiBase({ pathname: '/proxy/4173/admin/' })).toBe('/proxy/4173')
    expect(resolveMortixApiBase({ pathname: '/proxy/4173/p/quick-notes/' })).toBe('/proxy/4173')
  })
})

describe('Mortix sync engine', () => {
  it('uses explicit apiBase for API requests', async () => {
    const appId = nextAppId()
    const requested: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const urlStr =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        requested.push(urlStr)
        if (urlStr.endsWith('/api/auth/me')) {
          return jsonResponse({ ok: true, authenticated: true, user: account })
        }
        return jsonResponse({
          ok: true,
          appId,
          acceptedEventIds: [],
          accepted: [],
          conflicts: [],
          serverSeq: 0,
        })
      }),
    )
    const engine = createMortixSyncEngine({
      appId,
      apiBase: '/proxy/4173/',
      autoFlush: false,
    })
    await engine.flush()
    expect(requested[0]).toBe('/proxy/4173/api/auth/me')
  })

  it('dedupes concurrent /api/auth/me requests', async () => {
    const appId = nextAppId()
    const { fetchMock } = installFetchMock({ loggedIn: true })
    const engine = createMortixSyncEngine({ appId, autoFlush: false })

    await Promise.all([engine.status(), engine.status(), engine.status()])

    const meCalls = fetchMock.mock.calls.filter(([input]) => {
      const urlStr =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      return urlStr.endsWith('/api/auth/me')
    })
    expect(meCalls).toHaveLength(1)
  })

  it('queues changes into outbox, flushes to push API, and tracks server revisions', async () => {
    const appId = nextAppId()
    const { pushBodies } = installFetchMock({ loggedIn: true })
    const engine = createMortixSyncEngine({ appId, autoFlush: false })

    const first = await engine.upsert('notes', 'n1', { title: '第一版' })
    expect(first.baseRev).toBe(0)
    expect(first.rev).toBe(1)
    expect(await engine.getPendingCount()).toBe(1)

    const flushResult = await engine.flush()
    expect(flushResult.ok).toBe(true)
    expect(flushResult.loggedIn).toBe(true)
    expect(flushResult.acceptedEventIds).toEqual([first.eventId])
    expect(await engine.getPendingCount()).toBe(0)
    expect(pushBodies).toHaveLength(1)
    expect(pushBodies[0]?.appId).toBe(appId)
    expect(pushBodies[0]?.changes[0]).toMatchObject({
      eventId: first.eventId,
      collection: 'notes',
      recordId: 'n1',
      baseRev: 0,
      rev: 1,
      op: 'upsert',
      payload: { title: '第一版' },
    })

    const second = await engine.upsert('notes', 'n1', { title: '第二版' })
    expect(second.baseRev).toBe(1)
    expect(second.rev).toBe(2)

    const del = await engine.delete('notes', 'n1')
    expect(del.op).toBe('delete')
    expect(del.baseRev).toBe(1)
    const flush2 = await engine.flush()
    expect(flush2.accepted).toHaveLength(1)
    expect(pushBodies[1]?.changes[0]).toMatchObject({ op: 'delete', recordId: 'n1' })
  })

  it('stores conflict-copy drafts and allows resolving with keep-local', async () => {
    const appId = nextAppId()
    let serverRev = 3
    const { pushBodies } = installFetchMock({
      loggedIn: true,
      onPush: (body, index) => {
        if (index === 0) {
          const change = body.changes[0]!
          return {
            ok: true,
            appId: body.appId,
            acceptedEventIds: [],
            accepted: [],
            conflicts: [
              {
                eventId: change.eventId,
                collection: change.collection,
                recordId: change.recordId,
                baseRev: change.baseRev,
                rev: change.rev,
                serverSeq: 99,
                serverRecord: {
                  collection: change.collection,
                  recordId: change.recordId,
                  rev: serverRev,
                  deleted: false,
                  payload: { title: '服务端版本' },
                  updatedAt: Date.now(),
                  clientId: 'other-device',
                },
              },
            ],
            serverSeq: 99,
          }
        }
        return {
          ok: true,
          appId: body.appId,
          acceptedEventIds: body.changes.map((c) => c.eventId),
          accepted: body.changes.map((c) => ({
            eventId: c.eventId,
            collection: c.collection,
            recordId: c.recordId,
            op: c.op,
            rev: c.rev,
            seq: 100,
          })),
          conflicts: [],
          serverSeq: 100,
        }
      },
    })
    const engine = createMortixSyncEngine({ appId, autoFlush: false })
    await engine.upsert('orders', 'o1', { amount: 100 })
    const flushed = await engine.flush()
    expect(flushed.conflicts).toHaveLength(1)
    expect(await engine.getPendingCount()).toBe(0)

    const conflicts = await engine.getConflicts()
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]?.local.payload).toEqual({ amount: 100 })
    expect(conflicts[0]?.server.rev).toBe(3)
    expect(conflicts[0]?.server.payload).toEqual({ title: '服务端版本' })

    await engine.resolveConflict(conflicts[0]!.id, 'keep-local')
    expect(await engine.getPendingCount()).toBe(1)
    expect(await engine.getConflicts()).toHaveLength(0)

    const retry = await engine.flush()
    expect(retry.ok).toBe(true)
    expect(pushBodies[1]?.changes[0]).toMatchObject({
      collection: 'orders',
      recordId: 'o1',
      baseRev: 3,
      rev: 4,
    })
    serverRev = 4
  })

  it('auto-rebases changes with lww strategy on conflict and retries in the same flush', async () => {
    const appId = nextAppId()
    const { pushBodies } = installFetchMock({
      loggedIn: true,
      onPush: (body, index) => {
        if (index === 0) {
          const change = body.changes[0]!
          return {
            ok: true,
            appId: body.appId,
            acceptedEventIds: [],
            accepted: [],
            conflicts: [
              {
                eventId: change.eventId,
                collection: change.collection,
                recordId: change.recordId,
                baseRev: change.baseRev,
                rev: change.rev,
                serverSeq: 10,
                serverRecord: {
                  collection: change.collection,
                  recordId: change.recordId,
                  rev: 5,
                  deleted: false,
                  payload: { theme: 'light' },
                  updatedAt: Date.now(),
                  clientId: 'other',
                },
              },
            ],
            serverSeq: 10,
          }
        }
        return {
          ok: true,
          appId: body.appId,
          acceptedEventIds: body.changes.map((c) => c.eventId),
          accepted: body.changes.map((c) => ({
            eventId: c.eventId,
            collection: c.collection,
            recordId: c.recordId,
            op: c.op,
            rev: c.rev,
            seq: 11,
          })),
          conflicts: [],
          serverSeq: 11,
        }
      },
    })
    const engine = createMortixSyncEngine({ appId, autoFlush: false })
    await engine.upsert('settings', 'ui', { theme: 'dark' }, { strategy: 'lww' })
    const result = await engine.flush()
    expect(result.ok).toBe(true)
    expect(pushBodies).toHaveLength(2)
    expect(pushBodies[1]?.changes[0]).toMatchObject({ baseRev: 5, rev: 6 })
    expect(await engine.getPendingCount()).toBe(0)
    expect(await engine.getConflicts()).toHaveLength(0)
  })

  it('skips pull and flush gracefully when not logged in', async () => {
    const appId = nextAppId()
    const { pushBodies } = installFetchMock({ loggedIn: false })
    const engine = createMortixSyncEngine({ appId, autoFlush: false })

    await engine.upsert('notes', 'n1', { title: '本地离线' })
    expect(await engine.getPendingCount()).toBe(1)

    const flushResult = await engine.flush()
    expect(flushResult.loggedIn).toBe(false)
    expect(flushResult.skipped).toBe(true)
    expect(pushBodies).toHaveLength(0)
    expect(await engine.getPendingCount()).toBe(1)

    const pullResult = await engine.pull()
    expect(pullResult.loggedIn).toBe(false)
    expect(pullResult.skipped).toBe(true)
    expect(pullResult.changes).toEqual([])
    expect(await engine.getCursor()).toBe(0)
  })

  it('flushes a large fine-grained outbox in multiple push batches', async () => {
    const appId = nextAppId()
    const { pushBodies } = installFetchMock({ loggedIn: true })
    const engine = createMortixSyncEngine({ appId, autoFlush: false })

    for (let i = 0; i < 250; i += 1) {
      await engine.upsert('customer_transactions', `tx_${i}`, { id: `tx_${i}`, amount: i })
    }
    expect(await engine.getPendingCount()).toBe(250)

    const result = await engine.flush()
    expect(result.ok).toBe(true)
    expect(result.accepted).toHaveLength(250)
    expect(result.remaining).toBe(0)
    expect(pushBodies.map((body) => body.changes.length)).toEqual([200, 50])
    expect(await engine.getPendingCount()).toBe(0)

    const next = await engine.upsert('customer_transactions', 'tx_0', { id: 'tx_0', amount: 999 })
    expect(next.baseRev).toBe(1)
    expect(next.rev).toBe(2)
  })

  it('pulls changes with cursor pagination and applies server revisions to future writes', async () => {
    const appId = nextAppId()
    const { pullUrls } = installFetchMock({
      loggedIn: true,
      onPull: (url) => {
        const sinceSeq = Number(url.searchParams.get('sinceSeq') ?? 0)
        if (sinceSeq === 0) {
          return {
            ok: true,
            appId,
            changes: [
              {
                seq: 7,
                collection: 'notes',
                recordId: 'n9',
                rev: 2,
                op: 'upsert',
                payload: { title: '远端' },
                updatedAt: 1000,
                clientId: 'phone',
                eventId: 'evt_remote',
              },
            ],
            nextSeq: 7,
            hasMore: false,
          }
        }
        return { ok: true, appId, changes: [], nextSeq: sinceSeq, hasMore: false }
      },
    })
    const engine = createMortixSyncEngine({ appId, autoFlush: false })
    const firstPull = await engine.pull()
    expect(firstPull.loggedIn).toBe(true)
    expect(firstPull.changes).toHaveLength(1)
    expect(firstPull.nextSeq).toBe(7)
    expect(firstPull.cursor).toBe(7)
    expect(await engine.getCursor()).toBe(7)

    const secondPull = await engine.pull()
    expect(secondPull.changes).toEqual([])
    expect(pullUrls[1]?.searchParams.get('sinceSeq')).toBe('7')

    const write = await engine.upsert('notes', 'n9', { title: '本地更新' })
    expect(write.baseRev).toBe(2)
    expect(write.rev).toBe(3)
  })
})
