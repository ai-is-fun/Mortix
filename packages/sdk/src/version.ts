export interface SemverParts {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export function parseSemver(input: string): SemverParts | null {
  if (typeof input !== 'string') return null
  const match = SEMVER_RE.exec(input.trim())
  if (!match) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (![major, minor, patch].every((part) => Number.isSafeInteger(part))) return null
  const prerelease = match[4]
    ? match[4].split('.').filter((part) => part.length > 0)
    : []
  return { major, minor, patch, prerelease }
}

export function isValidSemver(input: string): boolean {
  return parseSemver(input) !== null
}

function comparePrerelease(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 0
  if (a.length === 0) return 1
  if (b.length === 0) return -1
  const max = Math.max(a.length, b.length)
  for (let i = 0; i < max; i += 1) {
    const left = a[i]
    const right = b[i]
    if (left === undefined) return -1
    if (right === undefined) return 1
    const leftNumeric = /^\d+$/.test(left)
    const rightNumeric = /^\d+$/.test(right)
    if (leftNumeric && rightNumeric) {
      const diff = Number(left) - Number(right)
      if (diff !== 0) return diff > 0 ? 1 : -1
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1
    } else if (left !== right) {
      return left > right ? 1 : -1
    }
  }
  return 0
}

function compareParsed(a: SemverParts, b: SemverParts): number {
  if (a.major !== b.major) return a.major > b.major ? 1 : -1
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1
  return comparePrerelease(a.prerelease, b.prerelease)
}

export function compareSemver(a: string, b: string): number {
  const left = parseSemver(a)
  const right = parseSemver(b)
  if (!left || !right) {
    throw new Error(`无效的语义化版本号：${!left ? a : b}`)
  }
  return compareParsed(left, right)
}

/**
 * 宿主版本是否满足应用要求的最低版本。
 * 宿主构建版本可能带 `-<build>` 后缀（如 0.3.2-abc123），按主版本号数值判断。
 */
export function isHostVersionCompatible(
  hostVersion: string,
  minHostVersion?: string,
): boolean {
  if (!minHostVersion) return true
  const required = parseSemver(minHostVersion)
  if (!required) return false
  const rawHost = typeof hostVersion === 'string' ? hostVersion.trim() : ''
  const host = parseSemver(rawHost.split('-')[0] ?? '')
  if (!host) return false
  return compareParsed(host, required) >= 0
}
