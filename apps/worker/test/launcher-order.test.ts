import { describe, expect, it } from 'vitest'
import { handleGetLauncherOrder, handlePutLauncherOrder } from '../src/launcher-order.js'
import type { AuthUser, Env } from '../src/types.js'

class FakeLauncherDb {
  rows = new Map<string, { order_json: string; updated_at: number }>()

  prepare(sql: string) {
    const self = this
    const stmt = {
      args: [] as unknown[],
      bind(...args: unknown[]) {
        stmt.args = args
        return stmt
      },
      async first<T>() {
        if (sql.includes('SELECT order_json')) {
          const row = self.rows.get(String(stmt.args[0]))
          return (row ?? null) as T | null
        }
        return null
      },
      async run() {
        if (sql.includes('INSERT INTO user_launcher_order')) {
          self.rows.set(String(stmt.args[0]), {
            order_json: String(stmt.args[1]),
            updated_at: Number(stmt.args[2]),
          })
        }
        return { success: true, meta: {} }
      },
    }
    return stmt
  }
}

const user: AuthUser = {
  id: 'usr_test',
  username: 'alice',
  displayName: null,
  role: 'user',
  status: 'active',
  createdAt: 0,
  lastLoginAt: null,
}

function envWith(db: FakeLauncherDb): Env {
  return { DB: db as unknown as D1Database }
}

describe('launcher order API handlers', () => {
  it('returns an empty order when the user has not saved one', async () => {
    const env = envWith(new FakeLauncherDb())
    const res = await handleGetLauncherOrder(env, user)
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({ ok: true, appIds: [], updatedAt: null })
  })

  it('deduplicates and trims saved app ids', async () => {
    const db = new FakeLauncherDb()
    const env = envWith(db)
    const request = new Request('https://mortix.example.com/api/launcher/order', {
      method: 'PUT',
      body: JSON.stringify({ appIds: [' notes ', 'timer', 'notes', ''] }),
    })
    const putRes = await handlePutLauncherOrder(request, env, user)
    expect(putRes.status).toBe(200)
    const putBody = (await putRes.json()) as {
      ok: boolean
      appIds: string[]
      updatedAt: number
    }
    expect(putBody.appIds).toEqual(['notes', 'timer'])
    expect(typeof putBody.updatedAt).toBe('number')

    const getRes = await handleGetLauncherOrder(env, user)
    const getBody = (await getRes.json()) as { ok: boolean; appIds: string[] }
    expect(getBody.appIds).toEqual(['notes', 'timer'])
  })

  it('rejects non-array payloads', async () => {
    const env = envWith(new FakeLauncherDb())
    const request = new Request('https://mortix.example.com/api/launcher/order', {
      method: 'PUT',
      body: JSON.stringify({ appIds: 'notes' }),
    })
    await expect(handlePutLauncherOrder(request, env, user)).rejects.toMatchObject({
      status: 400,
      code: 'invalid_order',
    })
  })
})
