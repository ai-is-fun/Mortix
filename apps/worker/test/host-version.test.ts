import { describe, expect, it, vi } from 'vitest'
import worker from '../src/index.js'
import type { Env } from '../src/types.js'

describe('host version endpoint', () => {
  it('serves build metadata from ASSETS without caching', async () => {
    const metadata = {
      version: '0.3.2',
      buildId: '0.3.2-abc',
      shellVersion: '0.3.2-deadbeef',
      runtimeVersion: '0.3.2',
      runtimeSha256: 'abc123',
      sourceCommit: '0123456789abcdef',
      builtAt: '2026-12-23T00:00:00.000Z',
    }
    const assetsFetch = vi.fn(async () => new Response(JSON.stringify(metadata), { status: 200 }))
    const env = { ASSETS: { fetch: assetsFetch } } as unknown as Env

    const response = await worker.fetch(
      new Request('https://mortix.example.com/api/host/version'),
      env,
    )

    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.json()).toEqual(metadata)
    expect(assetsFetch).toHaveBeenCalledTimes(1)
  })

  it('returns 404 when host-version.json is missing', async () => {
    const env = {
      ASSETS: { fetch: vi.fn(async () => new Response('missing', { status: 404 })) },
    } as unknown as Env

    const response = await worker.fetch(
      new Request('https://mortix.example.com/api/host/version'),
      env,
    )

    expect(response.status).toBe(404)
  })
})
