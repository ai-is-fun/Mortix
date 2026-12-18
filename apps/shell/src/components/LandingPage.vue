<script setup lang="ts">
import { withBase } from '../core/base-url.js'
import { navigateTo } from '../core/router.js'
import { SHELL_APP_VERSION } from '../core/pwa.js'

const features = [
  {
    title: '即装即用',
    desc: '通过应用中心、远程 URL 或本地 .zip 安装纯前端 Web 应用，无需改造成原生程序。',
    icon: 'install',
  },
  {
    title: '离线优先',
    desc: 'Service Worker 精确缓存每个应用资源，断网也能启动；支持安装为桌面 PWA。',
    icon: 'offline',
  },
  {
    title: '应用级隔离',
    desc: '每个子应用拥有独立的缓存、本地存储与路由作用域，数据互不干扰。',
    icon: 'isolate',
  },
  {
    title: 'Mortix 应用中心',
    desc: '管理员统一上传和维护应用，通过 public / protected / private 与按用户授权分发。',
    icon: 'store',
  },
  {
    title: '统一同步接口',
    desc: '登录后由 Shell 提供 mortix.sync 增量同步，按用户 + 应用隔离，子应用直接调用。',
    icon: 'sync',
  },
  {
    title: '内置管理中心',
    desc: '用户、应用、授权与系统设置都在同一个 SPA 中完成，共享主题、导航与离线体验。',
    icon: 'admin',
  },
]

const steps = [
  { index: '01', title: '安装 Mortix', desc: '将 Mortix 安装为桌面 PWA，或直接在浏览器中使用。' },
  { index: '02', title: '挑选并安装应用', desc: '浏览应用中心与第三方商店，也可以自己上传或输入应用地址。' },
  { index: '03', title: '离线使用与同步', desc: '应用完整缓存到本地；登录后按账号开启跨设备数据同步。' },
]
</script>

<template>
  <div class="landing">
    <section class="hero">
      <div class="hero-copy">
        <span class="hero-badge">
          <span class="hero-badge-dot" />
          轻量离线应用容器 · PWA
        </span>
        <h1 class="hero-title">
          把你的 Web 应用，
          <span class="hero-emphasis">装进一个属于你的 Mortix</span>
        </h1>
        <p class="hero-lead">
          Mortix 是一个纯前端轻量应用壳。它把零散的 Web 应用变成可安装、可离线、彼此隔离的桌面级应用，
          同时为子应用提供统一的账号、应用分发与增量数据同步能力。
        </p>
        <div class="hero-actions">
          <a
            class="btn btn-primary hero-primary"
            :href="withBase('my/')"
            @click.prevent="navigateTo('my/')"
          >
            打开 Mortix
            <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </a>
          <a
            class="btn hero-secondary"
            :href="withBase('my/?tab=store')"
            @click.prevent="navigateTo('my/?tab=store')"
          >
            浏览应用中心
          </a>
          <a
            class="hero-link"
            href="https://github.com/ai-is-fun/Mortix"
            target="_blank"
            rel="noopener"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
              <path d="M12 .5C5.73.5.5 5.73.5 12c0 5.08 3.29 9.39 7.86 10.91.58.1.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.75 2.69 1.25 3.35.95.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.05 0 0 .96-.31 3.15 1.18a10.9 10.9 0 0 1 5.74 0c2.19-1.49 3.15-1.18 3.15-1.18.62 1.59.23 2.76.11 3.05.73.81 1.18 1.83 1.18 3.09 0 4.41-2.69 5.38-5.25 5.67.41.36.78 1.06.78 2.13 0 1.54-.01 2.78-.01 3.16 0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5Z" />
            </svg>
            GitHub
          </a>
        </div>
        <div class="hero-meta">
          <span>纯前端 · 无需后端即可离线使用</span>
          <span class="meta-sep">·</span>
          <span>当前版本 v{{ SHELL_APP_VERSION }}</span>
        </div>
      </div>

      <div class="hero-visual" aria-hidden="true">
        <div class="mock-window">
          <div class="mock-topbar">
            <div class="mock-brand">
              <span class="mock-logo">M</span>
              <span>Mortix</span>
            </div>
            <div class="mock-tabs">
              <span class="active">我的应用</span>
              <span>发现与安装</span>
              <span>管理中心</span>
            </div>
            <div class="mock-actions">
              <span class="mock-icon" />
              <span class="mock-avatar" />
            </div>
          </div>
          <div class="mock-body">
            <div class="mock-heading">
              <span class="mock-title">我的应用</span>
              <span class="mock-sub">3 个离线应用</span>
            </div>
            <div class="mock-grid">
              <div class="mock-app">
                <span class="mock-app-icon amber">笔</span>
                <strong>轻笔记</strong>
                <small>v0.1.0 · 已离线</small>
              </div>
              <div class="mock-app">
                <span class="mock-app-icon red">番</span>
                <strong>番茄专注</strong>
                <small>v0.1.0 · 已离线</small>
              </div>
              <div class="mock-app">
                <span class="mock-app-icon blue">库</span>
                <strong>货柜管理</strong>
                <small>v0.3.2 · 已同步</small>
              </div>
              <div class="mock-app mock-add">
                <span class="mock-add-icon">+</span>
                <strong>安装新应用</strong>
                <small>应用中心 / URL / ZIP</small>
              </div>
            </div>
            <div class="mock-footer">
              <span class="mock-chip">
                <span class="chip-dot success" />
                Service Worker 就绪
              </span>
              <span class="mock-chip">
                <span class="chip-dot accent" />
                已登录 · 数据同步中
              </span>
            </div>
          </div>
        </div>
        <div class="float-card float-card-top">
          <span class="float-icon green">✓</span>
          <div>
            <strong>离线可用</strong>
            <small>断网也能打开应用</small>
          </div>
        </div>
        <div class="float-card float-card-bottom">
          <span class="float-icon blue">↻</span>
          <div>
            <strong>增量同步</strong>
            <small>按用户与应用隔离</small>
          </div>
        </div>
      </div>
    </section>

    <section class="features-section">
      <div class="section-heading">
        <span class="eyebrow">为什么是 Mortix</span>
        <h2>一个壳，管好你的全部 Web 应用</h2>
        <p>从安装、离线运行到账号与同步，Mortix 把重复的基础设施收进同一个轻量容器。</p>
      </div>
      <div class="feature-grid">
        <article v-for="feature in features" :key="feature.title" class="feature-card surface-card">
          <span class="feature-icon" :class="`icon-${feature.icon}`">
            <svg v-if="feature.icon === 'install'" aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 3v12M7 10l5 5 5-5M5 21h14" />
            </svg>
            <svg v-else-if="feature.icon === 'offline'" aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 20V8M8 12l4-4 4 4M4 4h16" />
            </svg>
            <svg v-else-if="feature.icon === 'isolate'" aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="3" width="7" height="7" rx="2" />
              <rect x="14" y="3" width="7" height="7" rx="2" />
              <rect x="3" y="14" width="7" height="7" rx="2" />
              <rect x="14" y="14" width="7" height="7" rx="2" />
            </svg>
            <svg v-else-if="feature.icon === 'store'" aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 10v10h16V10M3 10l2-6h14l2 6M9 20v-6h6v6" />
            </svg>
            <svg v-else-if="feature.icon === 'sync'" aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20 7h-5V2M4 17h5v5M20 7a8 8 0 0 0-14-2M4 17a8 8 0 0 0 14 2" />
            </svg>
            <svg v-else aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <path d="M3 9h18M9 20v-7" />
            </svg>
          </span>
          <h3>{{ feature.title }}</h3>
          <p>{{ feature.desc }}</p>
        </article>
      </div>
    </section>

    <section class="steps-section">
      <div class="steps-card surface-card">
        <div class="steps-intro">
          <span class="eyebrow">三步开始</span>
          <h2>本地优先，登录可选</h2>
          <p>不登录也能完整使用本地应用与离线能力；登录后再获得应用授权与跨设备同步。</p>
        </div>
        <ol class="steps-list">
          <li v-for="step in steps" :key="step.index" class="step-item">
            <span class="step-index">{{ step.index }}</span>
            <div>
              <strong>{{ step.title }}</strong>
              <p>{{ step.desc }}</p>
            </div>
          </li>
        </ol>
      </div>
    </section>

    <section class="cta-section">
      <div class="cta-card">
        <div>
          <h2>准备好把常用 Web 应用收进 Mortix 了吗？</h2>
          <p>无需复杂配置，打开即可使用；应用与数据都留在你的浏览器本地。</p>
        </div>
        <a
          class="btn btn-primary cta-btn"
          :href="withBase('my/')"
          @click.prevent="navigateTo('my/')"
        >
          立即打开 Mortix
        </a>
      </div>
    </section>

    <footer class="landing-footer">
      <span>Mortix v{{ SHELL_APP_VERSION }} · 轻量纯前端 Web-App 插件容器</span>
      <a href="https://github.com/ai-is-fun/Mortix" target="_blank" rel="noopener">GitHub</a>
    </footer>
  </div>
</template>

<style scoped>
.landing {
  display: flex;
  flex-direction: column;
  gap: 72px;
  padding-bottom: 24px;
}

.hero {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr);
  align-items: center;
  gap: 44px;
  padding: 28px 0 8px;
}

.hero-badge {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent) 26%, var(--border));
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 18px;
}

.hero-badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
}

.hero-title {
  margin: 0 0 16px;
  font-size: clamp(34px, 5vw, 52px);
  line-height: 1.12;
  letter-spacing: -0.04em;
  font-weight: 800;
}

.hero-emphasis {
  display: inline;
  color: var(--accent);
}

.hero-lead {
  margin: 0 0 26px;
  font-size: 15px;
  line-height: 1.75;
  color: var(--text-secondary);
  max-width: 540px;
}

.hero-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.hero-primary {
  height: 42px;
  padding: 0 20px;
  font-size: 14px;
  box-shadow: 0 8px 24px color-mix(in srgb, var(--accent) 28%, transparent);
}

.hero-secondary {
  height: 42px;
  padding: 0 18px;
  font-size: 14px;
}

.hero-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
  text-decoration: none;
  padding: 8px 6px;
}

.hero-link:hover {
  color: var(--text-primary);
}

.hero-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 20px;
  font-size: 12px;
  color: var(--text-muted);
}

.meta-sep {
  opacity: 0.5;
}

.hero-visual {
  position: relative;
  padding: 18px 0;
}

.mock-window {
  border-radius: 18px;
  border: 1px solid var(--border);
  background: var(--bg-surface);
  box-shadow: var(--shadow-lg);
  overflow: hidden;
  transform: rotate(-1.2deg);
}

.mock-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-subtle) 55%, var(--bg-surface));
}

.mock-brand {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  font-weight: 700;
}

.mock-logo {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: var(--accent);
  color: #fff;
  display: grid;
  place-items: center;
  font-size: 11px;
  font-weight: 800;
}

.mock-tabs {
  display: flex;
  gap: 4px;
  padding: 3px;
  border-radius: 8px;
  background: var(--bg-subtle);
  font-size: 10px;
  color: var(--text-muted);
}

.mock-tabs span {
  padding: 4px 8px;
  border-radius: 6px;
  white-space: nowrap;
}

.mock-tabs .active {
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: var(--shadow-sm);
}

.mock-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.mock-icon,
.mock-avatar {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 1px solid var(--border);
  background: var(--bg-subtle);
}

.mock-avatar {
  background: var(--accent-soft);
  border-color: transparent;
}

.mock-body {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.mock-heading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.mock-title {
  font-size: 15px;
  font-weight: 700;
}

.mock-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.mock-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.mock-app {
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 12px;
  background: var(--bg-canvas);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mock-app strong {
  font-size: 12px;
  font-weight: 650;
}

.mock-app small {
  font-size: 10px;
  color: var(--text-muted);
}

.mock-app-icon {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 700;
  color: #fff;
}

.mock-app-icon.amber {
  background: #d97706;
}

.mock-app-icon.red {
  background: #dc2626;
}

.mock-app-icon.blue {
  background: #2563eb;
}

.mock-add {
  border-style: dashed;
  align-items: center;
  justify-content: center;
  text-align: center;
}

.mock-add-icon {
  width: 28px;
  height: 28px;
  border-radius: 9px;
  border: 1px dashed var(--border-strong);
  display: grid;
  place-items: center;
  color: var(--text-muted);
  font-size: 16px;
}

.mock-footer {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.mock-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10px;
  padding: 4px 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  color: var(--text-secondary);
  background: var(--bg-surface);
}

.chip-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
}

.chip-dot.success {
  background: var(--success);
}

.chip-dot.accent {
  background: var(--accent);
}

.float-card {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 12px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg-surface) 92%, transparent);
  box-shadow: var(--shadow-md);
  backdrop-filter: blur(8px);
}

.float-card strong {
  display: block;
  font-size: 11px;
  font-weight: 650;
}

.float-card small {
  font-size: 10px;
  color: var(--text-muted);
}

.float-card-top {
  top: -6px;
  right: -8px;
}

.float-card-bottom {
  bottom: -8px;
  left: -10px;
}

.float-icon {
  width: 26px;
  height: 26px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 700;
}

.float-icon.green {
  background: var(--success-soft);
  color: var(--success);
}

.float-icon.blue {
  background: var(--accent-soft);
  color: var(--accent);
}

.features-section,
.steps-section,
.cta-section {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.section-heading {
  text-align: center;
  max-width: 620px;
  margin: 0 auto;
}

.eyebrow {
  display: inline-block;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent);
  margin-bottom: 8px;
}

.section-heading h2,
.steps-intro h2,
.cta-card h2 {
  margin: 0 0 10px;
  font-size: clamp(24px, 3.2vw, 32px);
  letter-spacing: -0.03em;
  font-weight: 750;
}

.section-heading p,
.steps-intro p,
.cta-card p {
  margin: 0;
  font-size: 14px;
  line-height: 1.7;
  color: var(--text-secondary);
}

.feature-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}

.feature-card {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: transform 160ms ease, border-color 160ms ease;
}

.feature-card:hover {
  transform: translateY(-2px);
  border-color: var(--border-strong);
}

.feature-icon {
  width: 38px;
  height: 38px;
  border-radius: 11px;
  display: grid;
  place-items: center;
  background: var(--accent-soft);
  color: var(--accent);
}

.feature-icon.icon-offline {
  background: var(--success-soft);
  color: var(--success);
}

.feature-icon.icon-isolate {
  background: var(--warning-soft);
  color: var(--warning);
}

.feature-card h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
}

.feature-card p {
  margin: 0;
  font-size: 13px;
  line-height: 1.65;
  color: var(--text-secondary);
}

.steps-card {
  display: grid;
  grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr);
  gap: 32px;
  padding: 30px;
}

.steps-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.step-item {
  display: flex;
  gap: 14px;
  align-items: flex-start;
}

.step-index {
  flex-shrink: 0;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 700;
  color: var(--text-secondary);
}

.step-item strong {
  display: block;
  font-size: 14px;
  margin-bottom: 3px;
}

.step-item p {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.cta-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 22px;
  flex-wrap: wrap;
  padding: 28px 30px;
  border-radius: var(--radius-lg);
  border: 1px solid color-mix(in srgb, var(--accent) 25%, var(--border));
  background:
    radial-gradient(circle at 12% 20%, var(--accent-soft), transparent 45%),
    var(--bg-surface);
}

.cta-card h2 {
  font-size: clamp(20px, 2.6vw, 26px);
}

.cta-btn {
  height: 42px;
  padding: 0 20px;
  font-size: 14px;
}

.landing-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-top: 18px;
  border-top: 1px solid var(--border);
  font-size: 12px;
  color: var(--text-muted);
}

.landing-footer a {
  color: var(--text-secondary);
  text-decoration: none;
}

.landing-footer a:hover {
  color: var(--text-primary);
}

@media (max-width: 900px) {
  .hero {
    grid-template-columns: 1fr;
    gap: 32px;
    padding-top: 12px;
  }

  .hero-visual {
    max-width: 560px;
    width: 100%;
    margin: 0 auto;
  }

  .feature-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .steps-card {
    grid-template-columns: 1fr;
    gap: 22px;
  }
}

@media (max-width: 600px) {
  .landing {
    gap: 52px;
  }

  .feature-grid {
    grid-template-columns: 1fr;
  }

  .float-card {
    display: none;
  }

  .mock-tabs span:nth-child(2),
  .mock-tabs span:nth-child(3) {
    display: none;
  }

  .steps-card,
  .cta-card {
    padding: 20px;
  }

  .hero-actions .btn {
    flex: 1 1 auto;
  }
}
</style>
