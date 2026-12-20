import { describe, expect, it, vi } from 'vitest'
import type { InstalledAppRecord } from '@mortix/sdk'
import {
  getAppHomeUrl,
  isAppHomeLocation,
  navigateSameOriginFrameToHome,
  readSameOriginFrameLocation,
} from '../app-back.js'

const packagedApp: InstalledAppRecord = {
  id: 'quick-notes',
  manifest: {
    schemaVersion: 1,
    id: 'quick-notes',
    name: '快记',
    version: '1.0.0',
    description: '',
    entry: 'index.html',
    icons: [],
    files: ['index.html'],
  },
  sourceUrl: 'https://example.com/apps/quick-notes/mortix-manifest.json',
  installedAt: 1,
  updatedAt: 1,
  totalBytes: 0,
}

const iframeApp: InstalledAppRecord = {
  ...packagedApp,
  id: 'web-demo',
  sourceType: 'iframe',
  sourceUrl: 'https://example.com/app/',
}

function fakeIframe(location: unknown): HTMLIFrameElement {
  return {
    contentWindow: {
      get location() {
        if (location instanceof Error) throw location
        return location
      },
    },
  } as unknown as HTMLIFrameElement
}

describe('app back helpers', () => {
  it('resolves packaged and iframe app home URLs', () => {
    expect(getAppHomeUrl(packagedApp, 'https://mortix.test/apps/?app=quick-notes')).toBe(
      'https://mortix.test/p/quick-notes/',
    )
    expect(getAppHomeUrl(iframeApp, 'https://mortix.test/apps/')).toBe(
      'https://example.com/app/',
    )
  })

  it('detects whether a same-origin iframe is already on its home page', () => {
    const home = 'https://mortix.test/p/quick-notes/'
    expect(
      isAppHomeLocation(
        {
          origin: 'https://mortix.test',
          pathname: '/p/quick-notes/',
          search: '',
          hash: '',
        },
        home,
      ),
    ).toBe(true)
    expect(
      isAppHomeLocation(
        {
          origin: 'https://mortix.test',
          pathname: '/p/quick-notes',
          search: '',
          hash: '#/',
        },
        home,
      ),
    ).toBe(true)
    expect(
      isAppHomeLocation(
        {
          origin: 'https://mortix.test',
          pathname: '/p/quick-notes/',
          search: '',
          hash: '#/notes/1',
        },
        home,
      ),
    ).toBe(false)
    expect(
      isAppHomeLocation(
        {
          origin: 'https://mortix.test',
          pathname: '/p/quick-notes/detail',
          search: '',
          hash: '',
        },
        home,
      ),
    ).toBe(false)
  })

  it('reads same-origin frame locations and ignores cross-origin frames', () => {
    const origin = 'https://mortix.test'
    const sameOrigin = fakeIframe({
      href: 'https://mortix.test/p/quick-notes/#/detail',
      origin,
      pathname: '/p/quick-notes/',
      search: '',
      hash: '#/detail',
    })
    expect(readSameOriginFrameLocation(sameOrigin, origin)).toEqual({
      href: 'https://mortix.test/p/quick-notes/#/detail',
      origin,
      pathname: '/p/quick-notes/',
      search: '',
      hash: '#/detail',
    })

    const crossOrigin = fakeIframe(new DOMException('blocked', 'SecurityError'))
    expect(readSameOriginFrameLocation(crossOrigin, origin)).toBeNull()
  })

  it('navigates same-origin iframes home via location.replace', () => {
    const replace = vi.fn()
    const iframe = fakeIframe({
      href: 'https://mortix.test/p/quick-notes/#/detail',
      origin: 'https://mortix.test',
      pathname: '/p/quick-notes/',
      search: '',
      hash: '#/detail',
      replace,
    })

    expect(navigateSameOriginFrameToHome(iframe, 'https://mortix.test/p/quick-notes/')).toBe(true)
    expect(replace).toHaveBeenCalledWith('https://mortix.test/p/quick-notes/')

    const crossOrigin = fakeIframe(new DOMException('blocked', 'SecurityError'))
    expect(navigateSameOriginFrameToHome(crossOrigin, 'https://mortix.test/p/quick-notes/')).toBe(
      false,
    )
  })
})
