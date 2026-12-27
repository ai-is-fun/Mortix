import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isValidAppId, type InstalledAppRecord } from '@mortix/sdk'

const { mockGetInstalledApp, mockPutInstalledApp } = vi.hoisted(() => ({
  mockGetInstalledApp: vi.fn(),
  mockPutInstalledApp: vi.fn(),
}))

vi.mock('../db.js', () => ({
  getInstalledApp: mockGetInstalledApp,
  putInstalledApp: mockPutInstalledApp,
}))

import { shouldOpenIframeAppInNewWindow } from '../app-mode.js'
import {
  buildIframeAppRecord,
  createIframeAppId,
  deriveIframeAppName,
  getAppIconSrc,
  installIframeApp,
  normalizeIframeAppUrl,
  setIframeAppOpenInNewWindow,
  updateIframeApp,
} from '../iframe-apps.js'
import { checkAppUpdate } from '../installer.js'

beforeEach(() => {
  mockGetInstalledApp.mockReset()
  mockPutInstalledApp.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('iframe (online URL) apps', () => {
  it('normalizes and validates http/https app URLs', () => {
    const url = normalizeIframeAppUrl('  https://example.com/app/?tab=1#home  ')
    expect(url.toString()).toBe('https://example.com/app/?tab=1#home')

    expect(() => normalizeIframeAppUrl('')).toThrow('请输入要嵌入的应用网址')
    expect(() => normalizeIframeAppUrl('not a url')).toThrow('无效的网址格式')
    expect(() => normalizeIframeAppUrl('ftp://example.com')).toThrow('仅支持 http 或 https')
    expect(() => normalizeIframeAppUrl('javascript:alert(1)')).toThrow('仅支持 http 或 https')
  })

  it('generates deterministic valid app ids and readable default names', () => {
    const url = normalizeIframeAppUrl('https://www.Example.com/tools/board/')
    const id = createIframeAppId(url)
    expect(id).toBe(createIframeAppId(url))
    expect(isValidAppId(id)).toBe(true)
    expect(id.length).toBeLessThanOrEqual(49)
    expect(id).toContain('example-com')

    const other = createIframeAppId(normalizeIframeAppUrl('https://example.com/other/'))
    expect(other).not.toBe(id)

    expect(deriveIframeAppName(normalizeIframeAppUrl('https://www.example.com/'))).toBe(
      'example.com',
    )
    expect(deriveIframeAppName(normalizeIframeAppUrl('https://example.com/tools/'))).toBe(
      'example.com/tools',
    )
  })

  it('builds a synthetic iframe app record without cached files', () => {
    const now = 123456
    const record = buildIframeAppRecord(
      { url: 'https://app.example.com/board', name: '  看板  ', description: '  团队看板  ' },
      now,
    )

    expect(record.sourceType).toBe('iframe')
    expect(record.sourceUrl).toBe('https://app.example.com/board')
    expect(record.totalBytes).toBe(0)
    expect(record.installedAt).toBe(now)
    expect(record.updatedAt).toBe(now)
    expect(record.manifest.name).toBe('看板')
    expect(record.manifest.description).toBe('团队看板')
    expect(record.manifest.version).toBe('online')
    expect(record.manifest.files).toEqual([])
    expect(record.manifest.icons).toEqual([
      { src: 'https://app.example.com/favicon.ico', sizes: 'any' },
    ])
    expect(record.id).toBe(createIframeAppId(new URL('https://app.example.com/board')))
  })

  it('stores the default new-window preference for iframe apps', () => {
    const embedded = buildIframeAppRecord({ url: 'https://app.example.com' })
    expect(embedded.openInNewWindow).toBe(false)
    expect(shouldOpenIframeAppInNewWindow(embedded)).toBe(false)

    const external = buildIframeAppRecord({
      url: 'https://app.example.com',
      openInNewWindow: true,
    })
    expect(external.openInNewWindow).toBe(true)
    expect(shouldOpenIframeAppInNewWindow(external)).toBe(true)
    expect(
      shouldOpenIframeAppInNewWindow({ sourceType: 'manifest', openInNewWindow: true }),
    ).toBe(false)
  })

  it('updates the default new-window preference for an installed iframe app', async () => {
    const record = buildIframeAppRecord({ url: 'https://app.example.com' })
    mockGetInstalledApp.mockResolvedValueOnce(record)
    mockPutInstalledApp.mockResolvedValueOnce(undefined)

    const updated = await setIframeAppOpenInNewWindow(record.id, true)
    expect(updated.openInNewWindow).toBe(true)
    expect(mockPutInstalledApp).toHaveBeenCalledWith(
      expect.objectContaining({ id: record.id, openInNewWindow: true }),
    )

    mockGetInstalledApp.mockResolvedValueOnce(undefined)
    await expect(setIframeAppOpenInNewWindow('missing-app', true)).rejects.toThrow('未找到')
  })

  it('updates an installed iframe app while keeping its id', async () => {
    const record = buildIframeAppRecord({ url: 'https://app.example.com' }, 100)
    mockGetInstalledApp.mockResolvedValueOnce(record)
    mockPutInstalledApp.mockResolvedValueOnce(undefined)

    const updated = await updateIframeApp(
      record.id,
      {
        url: 'https://app.example.com/board',
        name: '  新看板  ',
        description: '新的描述',
        iconUrl: 'https://cdn.example.com/icon.png',
        openInNewWindow: true,
      },
      200,
    )

    expect(updated.id).toBe(record.id)
    expect(updated.installedAt).toBe(100)
    expect(updated.updatedAt).toBe(200)
    expect(updated.sourceUrl).toBe('https://app.example.com/board')
    expect(updated.manifest.name).toBe('新看板')
    expect(updated.manifest.description).toBe('新的描述')
    expect(updated.manifest.icons).toEqual([
      { src: 'https://cdn.example.com/icon.png', sizes: 'any' },
    ])
    expect(updated.openInNewWindow).toBe(true)
    expect(mockPutInstalledApp).toHaveBeenCalledWith(updated)

    mockGetInstalledApp.mockResolvedValueOnce(undefined)
    await expect(updateIframeApp('missing-app', { url: 'https://app.example.com' })).rejects.toThrow(
      '未找到',
    )
  })

  it('rejects editing an iframe app to a URL that another app already uses', async () => {
    const record = buildIframeAppRecord({ url: 'https://app.example.com' })
    const conflict = buildIframeAppRecord({ url: 'https://other.example.com' })
    mockGetInstalledApp.mockResolvedValueOnce(record)
    mockGetInstalledApp.mockResolvedValueOnce(conflict)

    await expect(
      updateIframeApp(record.id, { url: 'https://other.example.com' }),
    ).rejects.toThrow('该网址应用已存在')
    expect(mockPutInstalledApp).not.toHaveBeenCalled()
  })

  it('supports custom icon URL and rejects unsafe icon URLs', () => {
    const record = buildIframeAppRecord({
      url: 'https://app.example.com',
      iconUrl: 'https://cdn.example.com/icon.png',
    })
    expect(record.manifest.icons[0]?.src).toBe('https://cdn.example.com/icon.png')
    expect(record.manifest.description).toContain('iframe')

    expect(() =>
      buildIframeAppRecord({ url: 'https://app.example.com', iconUrl: 'data:image/png;base64,xx' }),
    ).toThrow('图标 URL')
    expect(() =>
      buildIframeAppRecord({ url: 'https://app.example.com', iconUrl: 'not-a-url' }),
    ).toThrow('图标 URL格式无效')
  })

  it('installs a new iframe app and returns the existing record for duplicate URLs', async () => {
    mockGetInstalledApp.mockResolvedValueOnce(undefined)
    mockPutInstalledApp.mockResolvedValueOnce(undefined)

    const created = await installIframeApp({ url: 'https://app.example.com' })
    expect(created.created).toBe(true)
    expect(mockPutInstalledApp).toHaveBeenCalledTimes(1)
    expect(mockPutInstalledApp.mock.calls[0]?.[0]).toEqual(created.record)

    mockGetInstalledApp.mockResolvedValueOnce(created.record)
    const duplicate = await installIframeApp({
      url: 'https://app.example.com',
      name: '另一个名字',
    })
    expect(duplicate.created).toBe(false)
    expect(duplicate.record).toEqual(created.record)
    expect(mockPutInstalledApp).toHaveBeenCalledTimes(1)
  })

  it('resolves external icons for iframe apps and cached route icons for offline apps', () => {
    vi.stubGlobal('window', { location: { pathname: '/' } })

    const iframeRecord = buildIframeAppRecord({ url: 'https://app.example.com' })
    expect(getAppIconSrc(iframeRecord)).toBe('https://app.example.com/favicon.ico')

    const offlineRecord: InstalledAppRecord = {
      id: 'quick-notes',
      sourceUrl: 'https://example.com/mortix-manifest.json',
      sourceType: 'manifest',
      installedAt: 1,
      updatedAt: 1,
      totalBytes: 10,
      manifest: {
        schemaVersion: 1,
        id: 'quick-notes',
        name: '轻笔记',
        version: '0.1.0',
        description: '',
        entry: 'index.html',
        icons: [{ src: 'icons/icon-192.png', sizes: '192x192' }],
        files: ['index.html', 'icons/icon-192.png'],
      },
    }
    expect(getAppIconSrc(offlineRecord)).toBe('/p/quick-notes/icons/icon-192.png')
  })

  it('refuses to check updates for online iframe apps', async () => {
    const record = buildIframeAppRecord({ url: 'https://app.example.com' })
    await expect(checkAppUpdate(record)).rejects.toThrow('在线网址应用')
  })
})
