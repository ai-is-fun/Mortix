export function formatCacheStorageError(err: unknown): Error {
  const errName = err instanceof Error ? err.name : ''
  const rawMessage = err instanceof Error ? err.message : String(err)

  if (errName === 'SecurityError' || /insecure|security|denied/i.test(rawMessage)) {
    return new Error(
      '写入本地离线缓存被浏览器安全策略拒绝。请确认通过受信任的 HTTPS 访问，未启用无痕/隐私模式，且未禁用站点存储权限。',
    )
  }

  if (errName === 'QuotaExceededError' || /quota/i.test(rawMessage)) {
    return new Error(
      '浏览器本地存储配额不足，无法写入应用缓存。请释放磁盘空间或卸载部分已安装应用后重试。',
    )
  }

  return new Error(`写入本地离线缓存失败：${rawMessage || '未知错误'}`)
}
