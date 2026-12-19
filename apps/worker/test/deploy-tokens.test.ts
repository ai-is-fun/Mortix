import { describe, expect, it } from 'vitest'
import {
  DEPLOY_TOKEN_PREFIX,
  generateDeployTokenSecret,
  validateDeployTokenName,
} from '../src/deploy-tokens.js'

describe('deploy token helpers', () => {
  it('generates unique mxd_ prefixed secrets', () => {
    const first = generateDeployTokenSecret()
    const second = generateDeployTokenSecret()
    expect(first.startsWith(DEPLOY_TOKEN_PREFIX)).toBe(true)
    expect(first.length).toBeGreaterThan(32)
    expect(first).not.toBe(second)
  })

  it('validates and normalizes token names', () => {
    expect(validateDeployTokenName(undefined)).toBe('默认 Token')
    expect(validateDeployTokenName('   ')).toBe('默认 Token')
    expect(validateDeployTokenName('  github-actions  ')).toBe('github-actions')
    expect(() => validateDeployTokenName(123)).toThrow('Token 名称格式无效')
    expect(() => validateDeployTokenName('a'.repeat(65))).toThrow('不能超过 64 个字符')
  })
})
