import { escapeHtml, MORTIX_APP_ROUTE_PREFIX } from '@mortix/sdk'
import type { InstalledAppRecord, MortixAppIcon } from '@mortix/sdk'

export interface ParsedAppRoute {
  appId: string
  hasTrailingSlash: boolean
  relPath: string
}

const APP_ROUTE_RE = /^p\/([a-z0-9][a-z0-9-]{1,48})(\/.*)?$/

export const MORTIX_APP_META_FILE = '_mortix_app_meta.json'
export const MORTIX_RUNTIME_FILE = '_mortix_runtime.js'

export function buildLegacyFallbackRecord(
  appId: string,
  entry = 'index.html',
): InstalledAppRecord {
  return {
    id: appId,
    manifest: {
      schemaVersion: 1,
      id: appId,
      name: appId,
      version: 'local',
      description: '',
      entry,
      icons: [],
      files: [entry],
    },
    sourceUrl: '',
    installedAt: 0,
    updatedAt: 0,
    totalBytes: 0,
  }
}

export function normalizeBasePath(basePath = '/'): string {
  const trimmed = basePath.trim()
  if (!trimmed || trimmed === '/') return '/'
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`
}

export function parseAppRoute(pathname: string, basePath = '/'): ParsedAppRoute | null {
  const base = normalizeBasePath(basePath)
  if (!pathname.startsWith(base)) return null
  const subPath = pathname.slice(base.length)
  const match = subPath.match(APP_ROUTE_RE)
  if (!match?.[1]) return null
  const appId = match[1]
  const rest = match[2]
  if (rest === undefined) {
    return { appId, hasTrailingSlash: false, relPath: '' }
  }
  return {
    appId,
    hasTrailingSlash: true,
    relPath: rest.length > 1 ? rest.slice(1) : '',
  }
}

export function getAppScopePath(appId: string, basePath = '/'): string {
  const base = normalizeBasePath(basePath)
  const prefix = MORTIX_APP_ROUTE_PREFIX.replace(/^\/+/, '')
  return `${base}${prefix}${appId}/`
}

export function resolveAppAssetUrl(appId: string, relPath: string, basePath = '/'): string {
  return `${getAppScopePath(appId, basePath)}${relPath}`
}

export function pickPrimaryIcons(
  record: InstalledAppRecord,
  basePath = '/',
): {
  anyIcon: string
  png192: string
  png512: string
  manifestIcons: MortixAppIcon[]
} {
  const { id, manifest, generatedIcons } = record
  const base = normalizeBasePath(basePath)
  const resolved: MortixAppIcon[] = manifest.icons.map((icon) => ({
    src: resolveAppAssetUrl(id, icon.src, base),
    sizes: icon.sizes,
    type: icon.type,
    purpose: icon.purpose,
  }))

  const has192Png = manifest.icons.some(
    (i) => (i.type === 'image/png' || i.src.toLowerCase().endsWith('.png')) && i.sizes.includes('192'),
  )
  const has512Png = manifest.icons.some(
    (i) => (i.type === 'image/png' || i.src.toLowerCase().endsWith('.png')) && i.sizes.includes('512'),
  )

  if (!has192Png && generatedIcons?.icon192) {
    resolved.push({
      src: resolveAppAssetUrl(id, generatedIcons.icon192, base),
      sizes: '192x192',
      type: 'image/png',
      purpose: 'any',
    })
  }
  if (!has512Png && generatedIcons?.icon512) {
    resolved.push({
      src: resolveAppAssetUrl(id, generatedIcons.icon512, base),
      sizes: '512x512',
      type: 'image/png',
      purpose: 'any',
    })
  }

  const png192 =
    resolved.find((i) => i.sizes.includes('192') && i.src.toLowerCase().endsWith('.png'))?.src ??
    resolved.find((i) => i.src.toLowerCase().endsWith('.png'))?.src ??
    resolved[0]?.src ??
    `${base}icons/icon-192.png`

  const png512 =
    resolved.find((i) => i.sizes.includes('512') && i.src.toLowerCase().endsWith('.png'))?.src ??
    png192

  return {
    anyIcon: resolved[0]?.src ?? png192,
    png192,
    png512,
    manifestIcons: resolved,
  }
}

export interface WebAppManifestJson {
  id: string
  name: string
  short_name: string
  description: string
  start_url: string
  scope: string
  display: 'standalone'
  theme_color: string
  background_color: string
  icons: MortixAppIcon[]
}

export function buildAppWebManifest(
  record: InstalledAppRecord,
  basePath = '/',
): WebAppManifestJson {
  const scope = getAppScopePath(record.id, basePath)
  const { manifestIcons } = pickPrimaryIcons(record, basePath)
  return {
    id: scope,
    name: record.manifest.name,
    short_name: record.manifest.shortName || record.manifest.name,
    description: record.manifest.description,
    start_url: scope,
    scope,
    display: 'standalone',
    theme_color: record.manifest.themeColor || '#18181b',
    background_color: record.manifest.backgroundColor || '#ffffff',
    icons: manifestIcons,
  }
}

function isInsideHtmlComment(html: string, index: number): boolean {
  const before = html.slice(0, index)
  return before.lastIndexOf('<!--') > before.lastIndexOf('-->')
}

function findFirstTagOutsideComments(html: string, pattern: RegExp): RegExpExecArray | null {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
  const re = new RegExp(pattern.source, flags)
  let match: RegExpExecArray | null
  while ((match = re.exec(html))) {
    if (!isInsideHtmlComment(html, match.index)) return match
  }
  return null
}

export function injectHostHeadTags(
  html: string,
  record: InstalledAppRecord,
  basePath = '/',
): string {
  const { manifest } = record
  const scope = getAppScopePath(record.id, basePath)
  const { anyIcon, png192 } = pickPrimaryIcons(record, basePath)
  const shortTitle = escapeHtml(manifest.shortName || manifest.name)
  const themeColor = escapeHtml(manifest.themeColor || '#18181b')

  // Remove any pre-existing manifest, base or Mortix runtime tag to avoid duplicates
  const cleaned = html
    .replace(/<link\b[^>]*\brel=["']?manifest["']?[^>]*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/<script\b[^>]*\bid=["']?mortix-runtime["']?[^>]*>\s*<\/script>/gi, '')
    .replace(/<script\b[^>]*\bdata-mortix-runtime[^>]*>\s*<\/script>/gi, '')
    .replace(/<script\b[^>]*_mortix_runtime\.js[^>]*>\s*<\/script>/gi, '')

  const injection = [
    `<base href="${escapeHtml(scope)}">`,
    `<script id="mortix-runtime" data-mortix-runtime="1" src="${escapeHtml(scope)}${MORTIX_RUNTIME_FILE}" data-app-id="${escapeHtml(record.id)}"></script>`,
    `<link rel="manifest" href="${escapeHtml(scope)}manifest.webmanifest">`,
    `<link rel="icon" href="${escapeHtml(anyIcon)}">`,
    `<link rel="apple-touch-icon" href="${escapeHtml(png192)}">`,
    `<meta name="apple-mobile-web-app-capable" content="yes">`,
    `<meta name="mobile-web-app-capable" content="yes">`,
    `<meta name="apple-mobile-web-app-title" content="${shortTitle}">`,
    `<meta name="theme-color" content="${themeColor}">`,
    `<script src="${escapeHtml(scope)}_mortix_pwa_helper.js" defer></script>`,
  ].join('\n    ')

  const headOpen = findFirstTagOutsideComments(cleaned, /<head\b[^>]*>/i)
  if (headOpen) {
    const insertAt = headOpen.index + headOpen[0].length
    return `${cleaned.slice(0, insertAt)}\n    ${injection}${cleaned.slice(insertAt)}`
  }
  const headClose = findFirstTagOutsideComments(cleaned, /<\/head>/i)
  if (headClose) {
    return `${cleaned.slice(0, headClose.index)}    ${injection}\n  ${cleaned.slice(headClose.index)}`
  }
  const bodyOpen = findFirstTagOutsideComments(cleaned, /<body\b[^>]*>/i)
  if (bodyOpen) {
    return `${cleaned.slice(0, bodyOpen.index)}<head>\n    ${injection}\n  </head>\n  ${cleaned.slice(bodyOpen.index)}`
  }
  return `${injection}\n${cleaned}`
}

export interface PwaHelperShellInfo {
  buildId?: string
  version?: string
}

export function buildPwaHelperScript(
  record: InstalledAppRecord,
  basePath = '/',
  shellInfo: PwaHelperShellInfo = {},
): string {
  const base = normalizeBasePath(basePath)
  const appIdJson = JSON.stringify(record.id)
  const appNameJson = JSON.stringify(record.manifest.name)
  const baseJson = JSON.stringify(base)
  const scopeJson = JSON.stringify(getAppScopePath(record.id, base))
  const shellHomeJson = JSON.stringify(`${base}apps/`)
  const shellBuildIdJson = JSON.stringify(shellInfo.buildId ?? '')
  const shellVersionJson = JSON.stringify(shellInfo.version ?? '')
  return `(function () {
  if (window.self !== window.top) return;

  var appId = ${appIdJson};
  var swBase = ${baseJson};
  var shellBuildId = ${shellBuildIdJson};
  var shellVersion = ${shellVersionJson};
  var SHELL_AUTO_RELOAD_DELAY_MS = 1600;
  var SHELL_RELOAD_GUARD_MS = 5000;
  var SHELL_RELOAD_GUARD_KEY = 'mortix:shell-auto-reload-ts';
  var SHELL_UPDATE_CHECK_COOLDOWN_MS = 5000;
  var SHELL_UPDATE_POLL_INTERVAL_MS = 300000;
  try {
    if (window.sessionStorage) sessionStorage.removeItem('mortix:sw-recover:' + appId);
  } catch (e) {}

  var shellRegistration = null;
  var shellHasController = false;
  try {
    shellHasController = Boolean(navigator.serviceWorker && navigator.serviceWorker.controller);
  } catch (e) {}
  var shellReloadScheduled = false;
  var shellReloadTimer = null;
  var shellErrorTimer = null;
  var shellLastUpdateCheckAt = 0;
  var shellUpdateCheckInFlight = false;
  var shellNoticeEl = null;
  var shellTrackedWorkers = [];
  var SHELL_STARTUP_WAIT_MS = 30000;
  var SHELL_APP_UPDATE_WAIT_MS = 30000;
  var shellStartupFinish = null;
  var shellRegistrationResolve = null;
  var shellRegistrationPromise = new Promise(function (resolve) {
    shellRegistrationResolve = resolve;
  });
  var appUpdateInFlight = false;
  var pendingShellUpdateVersion = null;

  function ensureShellNotice() {
    if (shellNoticeEl && shellNoticeEl.parentNode) return shellNoticeEl;
    var existing = document.getElementById('mortix-shell-update-notice');
    if (!existing) {
      existing = document.createElement('div');
      existing.id = 'mortix-shell-update-notice';
      existing.setAttribute('role', 'status');
      existing.setAttribute('aria-live', 'polite');
      existing.style.cssText = 'position:fixed;left:50%;top:calc(14px + env(safe-area-inset-top, 0px));transform:translateX(-50%);z-index:2147483647;display:flex;align-items:center;gap:10px;max-width:calc(100vw - 32px);padding:10px 14px;border-radius:10px;background:rgba(24,24,27,0.96);color:#fafafa;font:13px system-ui,-apple-system,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,0.28);';
      (document.body || document.documentElement).appendChild(existing);
    }
    shellNoticeEl = existing;
    return existing;
  }

  function hideShellNotice() {
    if (shellNoticeEl && shellNoticeEl.parentNode) {
      shellNoticeEl.parentNode.removeChild(shellNoticeEl);
    }
    shellNoticeEl = null;
  }

  function clearShellNotice() {
    if (shellErrorTimer) {
      clearTimeout(shellErrorTimer);
      shellErrorTimer = null;
    }
    hideShellNotice();
  }

  function showShellNotice(message) {
    var el = ensureShellNotice();
    el.textContent = '';
    var text = document.createElement('span');
    text.textContent = message;
    text.style.cssText = 'min-width:0;line-height:1.4;font-weight:500;overflow-wrap:anywhere;';
    el.appendChild(text);
  }

  function showShellProgressNotice(message) {
    if (shellReloadScheduled) return;
    if (shellErrorTimer) {
      clearTimeout(shellErrorTimer);
      shellErrorTimer = null;
    }
    showShellNotice(message);
  }

  function showShellError() {
    if (shellReloadScheduled) return;
    showShellNotice('Mortix 更新失败，将在网络恢复后重试');
    if (shellErrorTimer) clearTimeout(shellErrorTimer);
    shellErrorTimer = setTimeout(function () {
      shellErrorTimer = null;
      hideShellNotice();
    }, 5000);
  }

  function readShellReloadGuard() {
    try {
      if (!window.sessionStorage) return null;
      var raw = sessionStorage.getItem(SHELL_RELOAD_GUARD_KEY);
      if (!raw) return null;
      var parsed = Number(raw);
      return isFinite(parsed) ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function writeShellReloadGuard(ts) {
    try {
      if (window.sessionStorage) sessionStorage.setItem(SHELL_RELOAD_GUARD_KEY, String(ts));
    } catch (e) {}
  }

  function pingShellController(timeoutMs) {
    return new Promise(function (resolve) {
      try {
        if (!('serviceWorker' in navigator)) {
          resolve(null);
          return;
        }
        var controller = navigator.serviceWorker.controller;
        if (!controller || typeof MessageChannel === 'undefined') {
          resolve(null);
          return;
        }
        var settled = false;
        var channel = new MessageChannel();
        var timer = setTimeout(function () {
          if (settled) return;
          settled = true;
          try { channel.port1.close(); } catch (e) {}
          resolve(null);
        }, timeoutMs || 300);
        channel.port1.onmessage = function (ev) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          var data = ev.data;
          try { channel.port1.close(); } catch (e) {}
          if (!data || data.type !== 'PONG') {
            resolve(null);
            return;
          }
          resolve({
            appVersion: typeof data.appVersion === 'string' && data.appVersion.trim() ? data.appVersion.trim() : null,
            buildId: typeof data.buildId === 'string' && data.buildId.trim() ? data.buildId.trim() : null
          });
        };
        try {
          controller.postMessage({ type: 'PING' }, [channel.port2]);
        } catch (e) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(null);
          }
        }
      } catch (e) {
        resolve(null);
      }
    });
  }

  function handleShellControllerChange() {
    if (shellReloadScheduled) return;
    if (!shellHasController) {
      shellHasController = true;
      return;
    }
    pingShellController(300).then(function (info) {
      if (shellReloadScheduled) return;
      if (info && info.buildId && shellBuildId && info.buildId === shellBuildId) {
        clearShellNotice();
        if (shellStartupFinish) shellStartupFinish({ updated: false, version: '' });
        return;
      }
      var targetVersion = info && info.appVersion && info.appVersion !== shellVersion ? info.appVersion : '';
      if (shellStartupFinish) {
        shellStartupFinish({ updated: true, version: targetVersion });
        return;
      }
      if (appUpdateInFlight) {
        pendingShellUpdateVersion = targetVersion;
        return;
      }
      var lastReload = readShellReloadGuard();
      if (lastReload !== null && Date.now() - lastReload < SHELL_RELOAD_GUARD_MS) {
        showShellNotice('Mortix 已更新到最新版本，请刷新页面以应用');
        return;
      }
      shellReloadScheduled = true;
      showShellNotice(
        targetVersion
          ? 'Mortix 已更新至 v' + targetVersion + '，即将自动刷新页面...'
          : 'Mortix 更新成功，即将自动刷新页面...'
      );
      shellReloadTimer = setTimeout(function () {
        shellReloadTimer = null;
        writeShellReloadGuard(Date.now());
        window.location.reload();
      }, SHELL_AUTO_RELOAD_DELAY_MS);
    });
  }

  function trackShellWorker(worker, skipInitialPrompt) {
    if (!worker || !shellHasController || shellReloadScheduled) return;
    if (shellTrackedWorkers.indexOf(worker) !== -1) return;
    shellTrackedWorkers.push(worker);
    var reachedActivated = worker.state === 'activated';
    if (!skipInitialPrompt) {
      if (worker.state === 'installing') {
        showShellProgressNotice('发现 Mortix 新版本，正在下载更新...');
      } else if (worker.state === 'installed' || worker.state === 'activating') {
        showShellProgressNotice('Mortix 新版本已下载，正在应用更新...');
        if (worker.state === 'installed' && typeof worker.postMessage === 'function') {
          try { worker.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
        }
      }
    }
    if (typeof worker.addEventListener !== 'function') return;
    worker.addEventListener('statechange', function () {
      if (worker.state === 'installed') {
        if (!shellReloadScheduled) {
          showShellProgressNotice('Mortix 新版本已下载，正在应用更新...');
        }
        if (typeof worker.postMessage === 'function') {
          try { worker.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
        }
      } else if (worker.state === 'activating') {
        if (!shellReloadScheduled) {
          showShellProgressNotice('Mortix 新版本已下载，正在应用更新...');
        }
      } else if (worker.state === 'activated') {
        reachedActivated = true;
      } else if (worker.state === 'redundant' && !reachedActivated && !shellReloadScheduled) {
        showShellError();
      }
    });
  }

  function syncShellRegistration(reg) {
    if (!reg || !shellHasController || shellReloadScheduled) return;
    if (reg.waiting) {
      showShellProgressNotice('Mortix 新版本已下载，正在应用更新...');
      if (typeof reg.waiting.postMessage === 'function') {
        try { reg.waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
      }
      trackShellWorker(reg.waiting, true);
    }
    if (reg.installing) {
      trackShellWorker(reg.installing);
    }
  }

  function checkShellUpdate() {
    if (!shellRegistration || !window.isSecureContext) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (shellUpdateCheckInFlight) return;
    if (Date.now() - shellLastUpdateCheckAt < SHELL_UPDATE_CHECK_COOLDOWN_MS) return;
    shellLastUpdateCheckAt = Date.now();
    shellUpdateCheckInFlight = true;
    var reg = shellRegistration;
    var finish = function () {
      shellUpdateCheckInFlight = false;
      syncShellRegistration(reg);
    };
    try {
      var task = reg.update();
      if (task && typeof task.then === 'function') {
        task.then(finish, finish);
      } else {
        finish();
      }
    } catch (e) {
      finish();
    }
  }

  if ('serviceWorker' in navigator && window.isSecureContext) {
    try {
      if (typeof navigator.serviceWorker.addEventListener === 'function') {
        navigator.serviceWorker.addEventListener('controllerchange', handleShellControllerChange);
      }
      navigator.serviceWorker.register(swBase + 'sw.js', {
        scope: swBase,
        updateViaCache: 'none'
      }).then(function (reg) {
        shellRegistration = reg;
        shellLastUpdateCheckAt = Date.now();
        shellHasController = shellHasController || Boolean(navigator.serviceWorker.controller);
        if (typeof reg.addEventListener === 'function') {
          reg.addEventListener('updatefound', function () {
            if (reg.installing) trackShellWorker(reg.installing);
          });
        }
        if (shellRegistrationResolve) shellRegistrationResolve(reg);
      }).catch(function () {
        if (shellRegistrationResolve) shellRegistrationResolve(null);
      });
    } catch (e) {
      if (shellRegistrationResolve) shellRegistrationResolve(null);
    }
    window.addEventListener('online', function () { checkShellUpdate(); });
    window.addEventListener('focus', function () { checkShellUpdate(); });
    window.addEventListener('pageshow', function (ev) {
      if (ev && ev.persisted) checkShellUpdate();
    });
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') checkShellUpdate();
      });
    }
    setInterval(function () {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      checkShellUpdate();
    }, SHELL_UPDATE_POLL_INTERVAL_MS);
  } else {
    if (shellRegistrationResolve) shellRegistrationResolve(null);
  }

  var isStandalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;

  function showUpdateNotice(version) {
    try {
      var el = document.createElement('div');
      el.id = 'mortix-update-notice';
      el.setAttribute('role', 'status');
      el.style.cssText = 'position:fixed;left:50%;bottom:calc(20px + env(safe-area-inset-bottom, 0px));transform:translateX(-50%);z-index:2147483646;padding:10px 16px;border-radius:10px;background:rgba(24,24,27,0.94);color:#fafafa;font:13px system-ui,-apple-system,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,0.24);max-width:calc(100vw - 32px);text-align:center;';
      el.textContent = '应用已更新到 v' + version + '，正在刷新…';
      (document.body || document.documentElement).appendChild(el);
    } catch (e) {}
  }

  function scheduleReload(delayMs, isShellUpdate) {
    if (shellReloadScheduled) return;
    shellReloadScheduled = true;
    shellReloadTimer = setTimeout(function () {
      shellReloadTimer = null;
      if (isShellUpdate) writeShellReloadGuard(Date.now());
      window.location.reload();
    }, delayMs);
  }

  function checkShellUpdateOnStartup(reg) {
    return new Promise(function (resolve) {
      if (!reg || !shellHasController) {
        resolve({ updated: false, version: '' });
        return;
      }
      var settled = false;
      var timer = null;
      function finish(result) {
        if (settled) return;
        settled = true;
        if (shellStartupFinish === finish) shellStartupFinish = null;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        resolve(result);
      }
      shellStartupFinish = finish;
      timer = setTimeout(function () {
        finish({ updated: false, version: '' });
      }, SHELL_STARTUP_WAIT_MS);

      function watchWorker(worker) {
        if (!worker || typeof worker.addEventListener !== 'function') return;
        worker.addEventListener('statechange', function () {
          if (worker.state === 'redundant' && !settled) {
            showShellError();
            finish({ updated: false, version: '' });
          }
        });
      }

      function inspectWorker(worker, isWaiting) {
        if (!worker) return;
        if (isWaiting) {
          showShellProgressNotice('Mortix 新版本已下载，正在应用更新...');
          if (typeof worker.postMessage === 'function') {
            try { worker.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
          }
          trackShellWorker(worker, true);
        } else {
          trackShellWorker(worker);
        }
        watchWorker(worker);
      }

      inspectWorker(reg.installing, false);
      inspectWorker(reg.waiting, true);

      var task;
      try {
        task = reg.update();
      } catch (e) {
        finish({ updated: false, version: '' });
        return;
      }
      Promise.resolve(task).then(function () {
        if (settled) return;
        if (reg.installing || reg.waiting) {
          inspectWorker(reg.installing, false);
          inspectWorker(reg.waiting, true);
          return;
        }
        finish({ updated: false, version: '' });
      }, function () {
        finish({ updated: false, version: '' });
      });
    });
  }

  function requestAppAutoUpdateCheck(suppressNotice) {
    return new Promise(function (resolve) {
      var empty = { updated: false, version: '' };
      if (!('serviceWorker' in navigator) || !window.isSecureContext || typeof MessageChannel === 'undefined') {
        resolve(empty);
        return;
      }
      var done = false;
      var channel = null;
      var timer = null;
      function finish(result) {
        if (done) return;
        done = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        try { if (channel && channel.port1) channel.port1.close(); } catch (e) {}
        resolve(result || empty);
      }
      timer = setTimeout(function () {
        finish(empty);
      }, SHELL_APP_UPDATE_WAIT_MS);
      navigator.serviceWorker.ready.then(function (reg) {
        if (done) return;
        var worker = navigator.serviceWorker.controller || (reg && reg.active);
        if (!worker) {
          finish(empty);
          return;
        }
        channel = new MessageChannel();
        channel.port1.onmessage = function (ev) {
          var data = ev.data;
          if (!data || data.type !== 'MORTIX_APP_UPDATE_RESULT' || data.appId !== appId) return;
          var result = {
            updated: Boolean(data.updated),
            version: data.version || ''
          };
          if (result.updated && !suppressNotice) {
            showUpdateNotice(result.version);
          }
          finish(result);
        };
        try {
          worker.postMessage({ type: 'CHECK_APP_UPDATE', appId: appId }, [channel.port2]);
        } catch (e) {
          finish(empty);
        }
      }).catch(function () {
        finish(empty);
      });
    });
  }

  function startUpdateFlow() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    shellRegistrationPromise.then(function (reg) {
      return checkShellUpdateOnStartup(reg);
    }).then(function (shellResult) {
      var shellUpdated = Boolean(shellResult && shellResult.updated);
      var shellTargetVersion = shellResult && shellResult.version ? shellResult.version : '';
      if (shellUpdated) {
        showShellNotice(
          shellTargetVersion
            ? 'Mortix 已更新至 v' + shellTargetVersion + '，正在检查应用更新...'
            : 'Mortix 已更新，正在检查应用更新...'
        );
      }
      appUpdateInFlight = true;
      return requestAppAutoUpdateCheck(shellUpdated).then(function (appResult) {
        appUpdateInFlight = false;
        if (pendingShellUpdateVersion !== null) {
          shellUpdated = true;
          if (!shellTargetVersion && pendingShellUpdateVersion) {
            shellTargetVersion = pendingShellUpdateVersion;
          }
          pendingShellUpdateVersion = null;
        }
        return {
          shellUpdated: shellUpdated,
          shellTargetVersion: shellTargetVersion,
          appUpdated: Boolean(appResult && appResult.updated)
        };
      }, function () {
        appUpdateInFlight = false;
        return {
          shellUpdated: shellUpdated,
          shellTargetVersion: shellTargetVersion,
          appUpdated: false
        };
      });
    }).then(function (result) {
      if (!result) return;
      if (!result.shellUpdated && !result.appUpdated) return;
      if (result.appUpdated && !result.shellUpdated) {
        scheduleReload(600, false);
        return;
      }
      var lastReload = readShellReloadGuard();
      if (lastReload !== null && Date.now() - lastReload < SHELL_RELOAD_GUARD_MS) {
        showShellNotice('Mortix 已更新到最新版本，请刷新页面以应用');
        return;
      }
      var message;
      if (result.appUpdated) {
        message = result.shellTargetVersion
          ? 'Mortix 已更新至 v' + result.shellTargetVersion + '，应用也已更新，即将自动刷新页面...'
          : 'Mortix 与应用已更新，即将自动刷新页面...';
      } else {
        message = result.shellTargetVersion
          ? 'Mortix 已更新至 v' + result.shellTargetVersion + '，即将自动刷新页面...'
          : 'Mortix 更新成功，即将自动刷新页面...';
      }
      showShellNotice(message);
      scheduleReload(SHELL_AUTO_RELOAD_DELAY_MS, true);
    }).catch(function () {});
  }

  startUpdateFlow();

  if (isStandalone) return;

  var appName = ${appNameJson};
  var shellHome = ${shellHomeJson};
  var scopeKey = 'mortix:dismiss-helper:' + ${scopeJson};
  try {
    if (window.sessionStorage && sessionStorage.getItem(scopeKey) === '1') return;
  } catch (e) {}

  var ua = navigator.userAgent || '';
  var isIos = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var deferredPrompt = null;
  var host = null;
  var shadow = null;

  function ensureHost() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'mortix-pwa-helper-host';
    shadow = host.attachShadow({ mode: 'open' });
    document.body.appendChild(host);
  }

  function render() {
    if (!document.body) return;
    ensureHost();
    var canInstall = !!deferredPrompt;
    var hint = '';
    if (canInstall) {
      hint = '可离线安装到桌面独立运行';
    } else if (isIos) {
      hint = 'iOS Safari：点击底部分享 →「添加到主屏幕」';
    } else {
      hint = '由 Mortix 离线托管';
    }

    shadow.innerHTML =
      '<style>' +
      ':host { all: initial; }' +
      '*, *::before, *::after { box-sizing: border-box; }' +
      '.bar { position: fixed; right: max(16px, env(safe-area-inset-right, 0px)); bottom: calc(16px + env(safe-area-inset-bottom, 0px)); z-index: 2147483645; display: flex; align-items: center; gap: 10px; max-width: calc(100vw - 32px); padding: 10px 12px; border-radius: 12px; background: rgba(24, 24, 27, 0.94); color: #fafafa; font-family: system-ui, -apple-system, sans-serif; font-size: 13px; box-shadow: 0 10px 30px rgba(0,0,0,0.24); backdrop-filter: blur(8px); border: 1px solid rgba(255,255,255,0.12); }' +
      '.meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; }' +
      '.title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }' +
      '.sub { font-size: 11px; color: #d4d4d8; overflow-wrap: anywhere; }' +
      '.actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }' +
      'button, a { font: inherit; cursor: pointer; border-radius: 8px; text-decoration: none; white-space: nowrap; touch-action: manipulation; }' +
      '.install { background: #3b82f6; color: #fff; border: none; padding: 6px 10px; font-weight: 600; font-size: 12px; }' +
      '.install:hover { background: #2563eb; }' +
      '.shell { background: rgba(255,255,255,0.12); color: #fafafa; border: none; padding: 6px 9px; font-size: 12px; }' +
      '.shell:hover { background: rgba(255,255,255,0.2); }' +
      '.close { background: transparent; color: #a1a1aa; border: none; padding: 4px 6px; font-size: 14px; line-height: 1; }' +
      '.close:hover { color: #fff; }' +
      '@media (max-width: 540px) {' +
      '  .bar { left: max(12px, env(safe-area-inset-left, 0px)); right: max(12px, env(safe-area-inset-right, 0px)); bottom: calc(12px + env(safe-area-inset-bottom, 0px)); max-width: none; flex-wrap: wrap; justify-content: space-between; gap: 8px 10px; }' +
      '  .meta { flex: 1 1 160px; }' +
      '  .actions { margin-left: auto; }' +
      '}' +
      '</style>' +
      '<div class="bar" role="region" aria-label="Mortix PWA 安装助手">' +
      '  <div class="meta">' +
      '    <div class="title">' + appName.replace(/[<>&]/g, '') + '</div>' +
      '    <div class="sub">' + hint + '</div>' +
      '  </div>' +
      '  <div class="actions">' +
      (canInstall ? '<button type="button" class="install" id="m-install">安装到桌面</button>' : '') +
      '    <a class="shell" href="' + shellHome + '">返回 Mortix</a>' +
      '    <button type="button" class="close" id="m-close" aria-label="关闭">×</button>' +
      '  </div>' +
      '</div>';

    var installBtn = shadow.getElementById('m-install');
    if (installBtn) {
      installBtn.addEventListener('click', function () {
        if (!deferredPrompt) return;
        deferredPrompt.prompt();
        deferredPrompt.userChoice.finally(function () {
          deferredPrompt = null;
          render();
        });
      });
    }
    var closeBtn = shadow.getElementById('m-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        try {
          if (window.sessionStorage) sessionStorage.setItem(scopeKey, '1');
        } catch (e) {}
        if (host) host.remove();
      });
    }
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    render();
  });

  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    if (host) host.remove();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', render);
  } else {
    render();
  }
})();
`
}

export function renderUninstalledPage(appId: string, basePath = '/'): string {
  const base = normalizeBasePath(basePath)
  const safeId = escapeHtml(appId)
  const faviconHref = escapeHtml(`${base}favicon.svg`)
  const shellHref = escapeHtml(`${base}apps/`)
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>应用未安装或已卸载 - Mortix</title>
    <link rel="icon" type="image/svg+xml" href="${faviconHref}" />
    <style>
      *, *::before, *::after {
        box-sizing: border-box;
      }
      body {
        margin: 0;
        min-height: 100vh;
        min-height: 100dvh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: calc(24px + env(safe-area-inset-top, 0px)) max(20px, env(safe-area-inset-right, 0px)) calc(24px + env(safe-area-inset-bottom, 0px)) max(20px, env(safe-area-inset-left, 0px));
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background: #f7f7f5;
        color: #18181b;
      }
      .card {
        width: 100%;
        max-width: 420px;
        background: #ffffff;
        border: 1px solid #e5e5e0;
        border-radius: 16px;
        padding: 28px;
        box-shadow: 0 8px 30px rgba(0, 0, 0, 0.05);
      }
      .badge {
        display: inline-block;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 600;
        background: #f4f4f2;
        color: #52525b;
        margin-bottom: 14px;
      }
      h1 {
        margin: 0 0 10px;
        font-size: 20px;
        font-weight: 650;
        letter-spacing: -0.02em;
      }
      p {
        margin: 0 0 20px;
        font-size: 14px;
        line-height: 1.6;
        color: #52525b;
      }
      code {
        background: #f4f4f2;
        padding: 2px 6px;
        border-radius: 6px;
        font-size: 13px;
        color: #18181b;
        overflow-wrap: anywhere;
        word-break: break-all;
      }
      .btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 10px 16px;
        border-radius: 10px;
        background: #18181b;
        color: #ffffff;
        text-decoration: none;
        font-size: 14px;
        font-weight: 600;
      }
      .btn:hover {
        background: #27272a;
      }
      @media (prefers-color-scheme: dark) {
        body { background: #111214; color: #f4f4f5; }
        .card { background: #1a1c20; border-color: #2a2d34; }
        .badge { background: #262930; color: #a1a1aa; }
        p { color: #a1a1aa; }
        code { background: #262930; color: #f4f4f5; }
        .btn { background: #3b82f6; color: #ffffff; }
        .btn:hover { background: #2563eb; }
      }
    </style>
  </head>
  <body>
    <main class="card">
      <div class="badge">Mortix 离线容器</div>
      <h1>应用未安装或已卸载</h1>
      <p>
        本地存储中找不到应用 <code>${safeId}</code> 的缓存包。它可能尚未安装，或已被你从 Mortix 中卸载；你可以安全地删除此桌面快捷方式。
      </p>
      <a class="btn" href="${shellHref}">返回 Mortix 启动台</a>
    </main>
  </body>
</html>
`
}

export interface HostIncompatibleInfo {
  hostVersion: string
  minHostVersion: string
  message?: string | null
}

export function renderHostIncompatiblePage(
  record: InstalledAppRecord,
  compatibility: HostIncompatibleInfo,
  basePath = '/',
): string {
  const base = normalizeBasePath(basePath)
  const safeName = escapeHtml(record.manifest.name || record.id)
  const safeHost = escapeHtml(compatibility.hostVersion)
  const safeRequired = escapeHtml(compatibility.minHostVersion)
  const faviconHref = escapeHtml(`${base}favicon.svg`)
  const shellHref = escapeHtml(`${base}apps/`)
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>需要更新 Mortix 宿主 - ${safeName}</title>
    <link rel="icon" type="image/svg+xml" href="${faviconHref}" />
    <style>
      *, *::before, *::after { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        min-height: 100dvh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: calc(24px + env(safe-area-inset-top, 0px)) max(20px, env(safe-area-inset-right, 0px)) calc(24px + env(safe-area-inset-bottom, 0px)) max(20px, env(safe-area-inset-left, 0px));
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background: #f7f7f5;
        color: #18181b;
      }
      .card {
        width: 100%;
        max-width: 420px;
        background: #ffffff;
        border: 1px solid #e5e5e0;
        border-radius: 16px;
        padding: 28px;
        box-shadow: 0 8px 30px rgba(0, 0, 0, 0.05);
      }
      .badge {
        display: inline-block;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 600;
        background: #fef3c7;
        color: #92400e;
        margin-bottom: 14px;
      }
      h1 { margin: 0 0 10px; font-size: 20px; font-weight: 650; letter-spacing: -0.02em; }
      p { margin: 0 0 16px; font-size: 14px; line-height: 1.6; color: #52525b; }
      code {
        background: #f4f4f2;
        padding: 2px 6px;
        border-radius: 6px;
        font-size: 13px;
        color: #18181b;
        overflow-wrap: anywhere;
        word-break: break-all;
      }
      .btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 10px 16px;
        border-radius: 10px;
        background: #18181b;
        color: #ffffff;
        text-decoration: none;
        font-size: 14px;
        font-weight: 600;
        border: none;
        cursor: pointer;
      }
      .btn:hover { background: #27272a; }
      .actions { display: flex; gap: 10px; flex-wrap: wrap; }
      @media (prefers-color-scheme: dark) {
        body { background: #111214; color: #f4f4f5; }
        .card { background: #1a1c20; border-color: #2a2d34; }
        .badge { background: #3a2f12; color: #fbbf24; }
        p { color: #a1a1aa; }
        code { background: #262930; color: #f4f4f5; }
        .btn { background: #3b82f6; color: #ffffff; }
        .btn:hover { background: #2563eb; }
      }
    </style>
  </head>
  <body>
    <main class="card">
      <div class="badge">需要更新 Mortix 宿主</div>
      <h1>当前宿主版本过低，无法运行「${safeName}」</h1>
      <p>
        该应用要求 Mortix 宿主版本不低于 <code>v${safeRequired}</code>，当前宿主版本为 <code>v${safeHost}</code>。
        请刷新页面或在启动台等待宿主完成更新后再打开应用。
      </p>
      <div class="actions">
        <button class="btn" type="button" onclick="window.location.reload()">刷新重试</button>
        <a class="btn" href="${shellHref}">返回 Mortix 启动台</a>
      </div>
    </main>
  </body>
</html>
`
}

export function renderCacheMissingPage(record: InstalledAppRecord, basePath = '/'): string {
  const base = normalizeBasePath(basePath)
  const safeName = escapeHtml(record.manifest.name || record.id)
  const safeVersion = escapeHtml(record.manifest.version || 'local')
  const faviconHref = escapeHtml(`${base}favicon.svg`)
  const shellHref = escapeHtml(`${base}apps/`)
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>离线资源缓存已缺失 - Mortix</title>
    <link rel="icon" type="image/svg+xml" href="${faviconHref}" />
    <style>
      *, *::before, *::after {
        box-sizing: border-box;
      }
      body {
        margin: 0;
        min-height: 100vh;
        min-height: 100dvh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: calc(24px + env(safe-area-inset-top, 0px)) max(20px, env(safe-area-inset-right, 0px)) calc(24px + env(safe-area-inset-bottom, 0px)) max(20px, env(safe-area-inset-left, 0px));
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background: #f7f7f5;
        color: #18181b;
      }
      .card {
        width: 100%;
        max-width: 420px;
        background: #ffffff;
        border: 1px solid #e5e5e0;
        border-radius: 16px;
        padding: 28px;
        box-shadow: 0 8px 30px rgba(0, 0, 0, 0.05);
      }
      .badge {
        display: inline-block;
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 600;
        background: #f4f4f2;
        color: #52525b;
        margin-bottom: 14px;
      }
      h1 {
        margin: 0 0 10px;
        font-size: 20px;
        font-weight: 650;
        letter-spacing: -0.02em;
      }
      p {
        margin: 0 0 20px;
        font-size: 14px;
        line-height: 1.6;
        color: #52525b;
      }
      code {
        background: #f4f4f2;
        padding: 2px 6px;
        border-radius: 6px;
        font-size: 13px;
        color: #18181b;
        overflow-wrap: anywhere;
        word-break: break-all;
      }
      .btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 10px 16px;
        border-radius: 10px;
        background: #18181b;
        color: #ffffff;
        text-decoration: none;
        font-size: 14px;
        font-weight: 600;
      }
      .btn:hover {
        background: #27272a;
      }
      @media (prefers-color-scheme: dark) {
        body { background: #111214; color: #f4f4f5; }
        .card { background: #1a1c20; border-color: #2a2d34; }
        .badge { background: #262930; color: #a1a1aa; }
        p { color: #a1a1aa; }
        code { background: #262930; color: #f4f4f5; }
        .btn { background: #3b82f6; color: #ffffff; }
        .btn:hover { background: #2563eb; }
      }
    </style>
  </head>
  <body>
    <main class="card">
      <div class="badge">Mortix 离线容器</div>
      <h1>离线资源缓存已缺失</h1>
      <p>
        已检测到本地安装的应用「<code>${safeName}</code>」（<code>v${safeVersion}</code>），你的本地业务数据仍安全保留；但它的静态资源包可能已被系统或浏览器清理。请前往 Mortix 启动台打开「添加应用」重新缓存后即可恢复使用。
      </p>
      <a class="btn" href="${shellHref}">前往 Mortix 重新缓存</a>
    </main>
  </body>
</html>
`
}

