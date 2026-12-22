import { isHostVersionCompatible, type MortixAppManifest } from '@mortix/sdk'
import { SHELL_APP_VERSION } from './shell-version.js'

export interface AppHostCompatibility {
  ok: boolean
  hostVersion: string
  minHostVersion: string | null
  message: string | null
}

export function checkAppHostCompatibility(
  manifest: Pick<MortixAppManifest, 'minHostVersion'> | null | undefined,
  hostVersion = SHELL_APP_VERSION,
): AppHostCompatibility {
  const minHostVersion = manifest?.minHostVersion?.trim() || null
  if (!minHostVersion) {
    return { ok: true, hostVersion, minHostVersion: null, message: null }
  }
  const ok = isHostVersionCompatible(hostVersion, minHostVersion)
  return {
    ok,
    hostVersion,
    minHostVersion,
    message: ok
      ? null
      : `该应用要求 Mortix 宿主版本不低于 v${minHostVersion}，当前宿主为 v${hostVersion}。请先刷新页面或升级 Mortix 宿主后再使用。`,
  }
}

export function assertAppHostCompatible(
  manifest: Pick<MortixAppManifest, 'minHostVersion'> | null | undefined,
  hostVersion = SHELL_APP_VERSION,
): void {
  const result = checkAppHostCompatibility(manifest, hostVersion)
  if (!result.ok && result.message) {
    throw new Error(result.message)
  }
}
