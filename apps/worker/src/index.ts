import type { Env } from './types.js'
import { errorResponse, HttpError, resolveRequestOrigin } from './utils.js'
import {
  handleLogin,
  handleLogout,
  handleMe,
  handleRegister,
  requireAdmin,
  requireUser,
} from './auth.js'
import {
  handleAdminCreateUser,
  handleAdminDeleteUser,
  handleAdminListUsers,
  handleAdminReplaceAppGrants,
  handleAdminReplaceGrants,
  handleAdminAddGrant,
  handleAdminRemoveGrant,
  handleAdminUpdateUser,
} from './users.js'
import {
  handleAdminDeleteApp,
  handleAdminListApps,
  handleAdminUpdateApp,
  handleAdminUploadApp,
  handleDeployUploadApp,
  handlePublicGetApp,
  handlePublicGetIcon,
  handlePublicGetManifest,
  handlePublicGetPackage,
  handlePublicListApps,
} from './apps.js'
import {
  handleAdminCreateDeployToken,
  handleAdminDeleteDeployToken,
  handleAdminListDeployTokens,
  requireDeployToken,
} from './deploy-tokens.js'
import {
  handleAdminListSyncChanges,
  handleAdminListSyncRecords,
  handleAdminSyncSummary,
  handleSyncPull,
  handleSyncPush,
} from './sync.js'
import { ensureSchema } from './db.js'
import {
  handleAdminGetSettings,
  handleAdminUpdateSettings,
  handlePublicAuthConfig,
  handlePublicUrlProxyConfig,
} from './settings.js'
import { handleUrlMeta } from './url-meta.js'
import { handleGetLauncherOrder, handlePutLauncherOrder } from './launcher-order.js'

function decodeParam(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    throw new HttpError(400, '非法路径参数', 'invalid_path')
  }
}

async function handleHostVersion(env: Env): Promise<Response> {
  if (!env.ASSETS) {
    return errorResponse(404, '未找到宿主版本信息', 'host_version_missing')
  }
  const assetRes = await env.ASSETS.fetch(
    new Request('https://mortix.internal/host-version.json', {
      method: 'GET',
      headers: { 'Cache-Control': 'no-store' },
    }),
  )
  if (!assetRes.ok) {
    return errorResponse(404, '未找到宿主版本信息', 'host_version_missing')
  }
  return new Response(await assetRes.text(), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  const { pathname } = url
  const method = request.method.toUpperCase()

  if (pathname === '/api/auth/register' && method === 'POST') {
    return handleRegister(request, env)
  }
  if (pathname === '/api/auth/login' && method === 'POST') {
    return handleLogin(request, env)
  }
  if (pathname === '/api/auth/logout' && method === 'POST') {
    return handleLogout(request, env)
  }
  if (pathname === '/api/auth/me' && method === 'GET') {
    return handleMe(request, env)
  }
  if (pathname === '/api/auth/config' && method === 'GET') {
    return handlePublicAuthConfig(env)
  }

  if (pathname === '/api/sync/push' && method === 'POST') {
    const user = await requireUser(request, env)
    return handleSyncPush(request, env, user)
  }
  if (pathname === '/api/sync/pull' && method === 'GET') {
    const user = await requireUser(request, env)
    return handleSyncPull(request, env, user)
  }

  if (pathname === '/api/apps' && method === 'GET') {
    return handlePublicListApps(request, env)
  }

  if (pathname === '/api/launcher/order') {
    const user = await requireUser(request, env)
    if (method === 'GET') return handleGetLauncherOrder(env, user)
    if (method === 'PUT') return handlePutLauncherOrder(request, env, user)
  }

  if (pathname === '/api/deploy/apps' && method === 'POST') {
    const actor = await requireDeployToken(request, env)
    return handleDeployUploadApp(request, env, actor)
  }
  const deployAppMatch = pathname.match(/^\/api\/deploy\/apps\/([^/]+)$/)
  if (deployAppMatch && method === 'POST') {
    const actor = await requireDeployToken(request, env)
    return handleDeployUploadApp(request, env, actor, decodeParam(deployAppMatch[1]!))
  }

  if (pathname === '/api/url-proxy/config' && method === 'GET') {
    return handlePublicUrlProxyConfig(env)
  }
  if (pathname === '/api/url-meta' && method === 'GET') {
    return handleUrlMeta(request)
  }

  const appManifestMatch = pathname.match(/^\/api\/apps\/([^/]+)\/mortix-manifest\.json$/)
  if (appManifestMatch && method === 'GET') {
    return handlePublicGetManifest(request, env, decodeParam(appManifestMatch[1]!))
  }
  const appPackageMatch = pathname.match(/^\/api\/apps\/([^/]+)\/package\.zip$/)
  if (appPackageMatch && method === 'GET') {
    return handlePublicGetPackage(request, env, decodeParam(appPackageMatch[1]!))
  }
  const appIconMatch = pathname.match(/^\/api\/apps\/([^/]+)\/icon$/)
  if (appIconMatch && method === 'GET') {
    return handlePublicGetIcon(request, env, decodeParam(appIconMatch[1]!))
  }
  const appMatch = pathname.match(/^\/api\/apps\/([^/]+)$/)
  if (appMatch && method === 'GET') {
    return handlePublicGetApp(request, env, decodeParam(appMatch[1]!))
  }

  if (pathname.startsWith('/api/admin/')) {
    const actor = await requireAdmin(request, env)

    if (pathname === '/api/admin/users') {
      if (method === 'GET') return handleAdminListUsers(env)
      if (method === 'POST') return handleAdminCreateUser(request, env)
    }

    const userMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/)
    if (userMatch) {
      const userId = decodeParam(userMatch[1]!)
      if (method === 'PATCH') return handleAdminUpdateUser(request, env, actor, userId)
      if (method === 'DELETE') return handleAdminDeleteUser(env, actor, userId)
    }

    const deployTokensMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/deploy-tokens$/)
    if (deployTokensMatch) {
      const userId = decodeParam(deployTokensMatch[1]!)
      if (method === 'GET') return handleAdminListDeployTokens(env, userId)
      if (method === 'POST') return handleAdminCreateDeployToken(request, env, userId)
    }

    const deployTokenDeleteMatch = pathname.match(
      /^\/api\/admin\/users\/([^/]+)\/deploy-tokens\/([^/]+)$/,
    )
    if (deployTokenDeleteMatch && method === 'DELETE') {
      return handleAdminDeleteDeployToken(
        env,
        decodeParam(deployTokenDeleteMatch[1]!),
        decodeParam(deployTokenDeleteMatch[2]!),
      )
    }

    const grantsMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/grants$/)
    if (grantsMatch) {
      const userId = decodeParam(grantsMatch[1]!)
      if (method === 'PUT') return handleAdminReplaceGrants(request, env, actor, userId)
      if (method === 'POST') return handleAdminAddGrant(request, env, actor, userId)
    }

    const grantDeleteMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/grants\/([^/]+)$/)
    if (grantDeleteMatch && method === 'DELETE') {
      return handleAdminRemoveGrant(
        env,
        decodeParam(grantDeleteMatch[1]!),
        decodeParam(grantDeleteMatch[2]!),
      )
    }

    if (pathname === '/api/admin/apps') {
      if (method === 'GET') return handleAdminListApps(request, env)
      if (method === 'POST') return handleAdminUploadApp(request, env, actor)
    }

    if (pathname === '/api/admin/settings') {
      if (method === 'GET') return handleAdminGetSettings(env)
      if (method === 'PUT') return handleAdminUpdateSettings(request, env)
    }

    if (pathname === '/api/admin/sync' && method === 'GET') {
      return handleAdminSyncSummary(env)
    }
    if (pathname === '/api/admin/sync/records' && method === 'GET') {
      return handleAdminListSyncRecords(request, env)
    }
    if (pathname === '/api/admin/sync/changes' && method === 'GET') {
      return handleAdminListSyncChanges(request, env)
    }

    const adminAppGrantsMatch = pathname.match(/^\/api\/admin\/apps\/([^/]+)\/grants$/)
    if (adminAppGrantsMatch && method === 'PUT') {
      return handleAdminReplaceAppGrants(
        request,
        env,
        actor,
        decodeParam(adminAppGrantsMatch[1]!),
      )
    }

    const adminAppMatch = pathname.match(/^\/api\/admin\/apps\/([^/]+)$/)
    if (adminAppMatch) {
      const appId = decodeParam(adminAppMatch[1]!)
      if (method === 'PATCH') return handleAdminUpdateApp(request, env, appId)
      if (method === 'DELETE') return handleAdminDeleteApp(env, appId)
    }

    if (pathname === '/api/admin/overview' && method === 'GET') {
      const [users, apps, changes] = await Promise.all([
        env.DB.prepare('SELECT COUNT(*) AS count FROM users').first<{ count: number }>(),
        env.DB.prepare('SELECT COUNT(*) AS count FROM apps').first<{ count: number }>(),
        env.DB.prepare('SELECT COUNT(*) AS count FROM sync_changes').first<{ count: number }>(),
      ])
      return new Response(
        JSON.stringify({
          ok: true,
          stats: {
            users: users?.count ?? 0,
            apps: apps?.count ?? 0,
            syncChanges: changes?.count ?? 0,
          },
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        },
      )
    }
  }

  throw new HttpError(404, '接口不存在', 'not_found')
}

async function handleStatic(request: Request, env: Env, url: URL): Promise<Response> {
  if (!env.ASSETS) {
    return new Response('Mortix Worker: 未绑定静态资源 ASSETS', { status: 404 })
  }
  if (url.pathname === '/p' || url.pathname === '/p/') {
    return new Response(null, {
      status: 302,
      headers: { Location: `/apps/${url.search}` },
    })
  }
  if (url.pathname === '/apps') {
    return new Response(null, {
      status: 302,
      headers: { Location: `/apps/${url.search}` },
    })
  }
  const routePrefix = url.pathname.startsWith('/apps/') ? '/apps' : null
  if (routePrefix) {
    const assetResponse = await env.ASSETS.fetch(request)
    if (assetResponse.status !== 404) return assetResponse
    const lastSegment = url.pathname.slice(url.pathname.lastIndexOf('/') + 1)
    if (url.pathname.endsWith('/') || !lastSegment.includes('.')) {
      const publicOrigin = resolveRequestOrigin(request) || url.origin
      const indexRequest = new Request(new URL(`${routePrefix}/index.html`, publicOrigin).toString(), {
        method: 'GET',
        headers: request.headers,
      })
      return env.ASSETS.fetch(indexRequest)
    }
    return assetResponse
  }
  return env.ASSETS.fetch(request)
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    try {
      if (url.pathname === '/api/host/version' && request.method === 'GET') {
        return await handleHostVersion(env)
      }
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        if (request.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: {
              Allow: 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
            },
          })
        }
        await ensureSchema(env)
        return await handleApi(request, env, url)
      }
      return await handleStatic(request, env, url)
    } catch (err) {
      if (err instanceof HttpError) {
        return errorResponse(err.status, err.message, err.code)
      }
      console.error('[Mortix Worker] Unhandled error:', err)
      return errorResponse(
        500,
        err instanceof Error ? err.message : '服务器内部错误',
        'internal_error',
      )
    }
  },
}
