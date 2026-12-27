import {
  bootMdrPage,
  createTopbar,
  getLocale,
  iconSvg,
  mdrBridge,
  showToast,
  type AiProviderConfig,
  type AiRoutingConfig,
  type AiUsageSummary,
} from '@shared/index'
import {
  GLOSSARY_PRESETS,
  deleteGlossaryEntry,
  filterGlossaryByScope,
  getAvailableGlossaryDomains,
  getGlossaryDomainLabel,
  glossaryEntriesToMap,
  loadGlossaryEntries,
  loadPresetGlossaryDomain,
  normalizeGlossaryDomain,
  saveGlossaryEntry,
} from '@shared/glossary'
import './ai.css'
import {
  PROVIDER_PRESETS,
  TASK_META,
  escapeHtml,
  formatCompactNum,
  type AiChunkEvent,
  type GlossaryEntry,
  type ProviderKind,
  type TaskKey,
  type TestResult,
} from './types'

type AiTab = 'gateway' | 'usage' | 'playground'
type PlaygroundMode = 'chat' | 'translate'

interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  meta?: string
}

const SVG = {
  plus: iconSvg('plus', 16),
  key: iconSvg('key', 14),
  zap: iconSvg('bolt', 15),
  edit: iconSvg('edit', 15),
  trash: iconSvg('trash', 15),
  up: iconSvg('chevronUp', 16),
  down: iconSvg('chevronDown', 16),
  send: iconSvg('send', 16),
  refresh: iconSvg('refresh', 15),
  close: iconSvg('close', 17),
}

const state = {
  tab: 'gateway' as AiTab,
  providers: [] as AiProviderConfig[],
  routing: {
    translate: '',
    reasoning: '',
    summary: '',
    cards: '',
    fallback: [],
  } as AiRoutingConfig,
  usage: {
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    byProvider: {},
  } as AiUsageSummary,
  glossary: [] as GlossaryEntry[],
  glossaryDomain: 'all' as string,
  glossaryQuery: '',
  tests: new Map<string, TestResult>(),
  modalProvider: null as AiProviderConfig | 'new' | null,
  modalKind: 'openai' as ProviderKind,

  // Playground
  playMode: 'chat' as PlaygroundMode,
  playTarget: 'task:reasoning',
  chatMessages: [] as ChatMessage[],
  chatInput: '',
  chatBusy: false,
  activeStreamId: null as string | null,

  translateSrc: 'Write-ahead logging prevents race conditions during crash recovery.',
  translateLang: 'zh-CN',
  translateOut: '',
  translateMeta: '',
  translateBusy: false,
}

const isZh = () => getLocale() === 'zh'
const L = (zh: string, en: string) => (isZh() ? zh : en)

function providerName(id: string): string {
  const found = state.providers.find((p) => p.id === id)
  return found ? found.name : id
}

function kindLabel(kind: ProviderKind): string {
  return PROVIDER_PRESETS.find((p) => p.kind === kind)?.label ?? kind
}

async function loadAll() {
  const [providers, routing, usage, savedGlossary] = await Promise.all([
    mdrBridge.ai.listProviders(),
    mdrBridge.ai.getRouting(),
    mdrBridge.ai.getUsage(),
    loadGlossaryEntries(),
  ])
  state.providers = providers
  state.routing = {
    translate: routing.translate ?? providers[0]?.id ?? '',
    reasoning: routing.reasoning ?? providers[0]?.id ?? '',
    summary: routing.summary ?? providers[0]?.id ?? '',
    cards: routing.cards ?? providers[0]?.id ?? '',
    fallback: Array.isArray(routing.fallback) ? routing.fallback : [],
  }
  state.usage = usage ?? { totalPromptTokens: 0, totalCompletionTokens: 0, byProvider: {} }
  state.glossary = savedGlossary
}

function renderProvidersTab(): string {
  const cards = state.providers.length
    ? state.providers
        .map((p) => {
          const test = state.tests.get(p.id)
          const keyBadge =
            p.kind !== 'ollama' && !p.hasKey
              ? `<span class="ai-badge ai-badge-warn">${L('缺少密钥', 'No Key')}</span>`
              : ''

          let testBadge = ''
          if (test?.status === 'testing') {
            testBadge = `<span class="ai-badge ai-badge-neutral">${L('测速中…', 'Testing…')}</span>`
          } else if (test?.status === 'ok') {
            testBadge = `<span class="ai-badge ai-badge-ok mdr-num">OK · ${test.latencyMs}ms</span>`
          } else if (test?.status === 'fail') {
            testBadge = `<span class="ai-badge ai-badge-err" title="${escapeHtml(test.message ?? '')}">${L('失败', 'Failed')}</span>`
          }

          return `
            <article class="ai-provider-card ${p.enabled ? '' : 'disabled'}" data-provider-id="${escapeHtml(p.id)}">
              <div class="mdr-between">
                <div class="mdr-row" style="min-width:0;gap:8px">
                  <span class="ai-badge ai-badge-primary">${escapeHtml(kindLabel(p.kind))}</span>
                  <strong style="font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(p.name)}</strong>
                </div>
                <input type="checkbox" class="mdr-switch" data-action="toggle-provider" data-id="${escapeHtml(p.id)}" ${p.enabled ? 'checked' : ''} aria-label="Enable" />
              </div>

              <div class="ai-provider-meta">
                <div class="mdr-row" style="gap:6px;flex-wrap:wrap">
                  <code class="mdr-pill mdr-mono" title="${escapeHtml(p.baseUrl)}">${escapeHtml(p.model)}</code>
                  ${keyBadge}
                  ${testBadge}
                </div>
              </div>

              <div class="ai-provider-footer">
                <button class="mdr-icon-btn" data-action="test-provider" data-id="${escapeHtml(p.id)}" title="${L('测试连接', 'Test')}" aria-label="${L('测试连接', 'Test')}">
                  ${SVG.zap}
                </button>
                <div class="ai-inline-actions">
                  <button class="mdr-icon-btn" data-action="edit-provider" data-id="${escapeHtml(p.id)}" title="${L('编辑', 'Edit')}">${SVG.edit}</button>
                  <button class="mdr-icon-btn" data-action="delete-provider" data-id="${escapeHtml(p.id)}" title="${L('删除', 'Delete')}">${SVG.trash}</button>
                </div>
              </div>
            </article>
          `
        })
        .join('')
    : `<div class="mdr-card-tonal mdr-between"><span class="mdr-muted">${L('暂无模型端点', 'No providers configured')}</span><button class="mdr-btn mdr-btn-tonal mdr-btn-sm" data-action="open-add">${SVG.plus} ${L('添加模型', 'Add Provider')}</button></div>`

  const providerOptions = (selectedId: string) =>
    `<option value="">—</option>` +
    state.providers
      .map(
        (p) =>
          `<option value="${escapeHtml(p.id)}" ${p.id === selectedId ? 'selected' : ''}>${escapeHtml(p.name)} (${escapeHtml(p.model)})</option>`,
      )
      .join('')

  const availableForFallback = state.providers.filter((p) => !state.routing.fallback.includes(p.id))

  const fallbackItems = state.routing.fallback.length
    ? state.routing.fallback
        .map(
          (id, idx) => `
          <div class="ai-fallback-item">
            <div class="mdr-row" style="min-width:0;gap:8px">
              <span class="ai-fallback-rank mdr-num">${idx + 1}</span>
              <span style="font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(providerName(id))}</span>
            </div>
            <div class="ai-inline-actions">
              <button class="mdr-icon-btn" style="width:26px;height:26px" data-action="fb-up" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''}>${SVG.up}</button>
              <button class="mdr-icon-btn" style="width:26px;height:26px" data-action="fb-down" data-idx="${idx}" ${idx === state.routing.fallback.length - 1 ? 'disabled' : ''}>${SVG.down}</button>
              <button class="mdr-icon-btn" style="width:26px;height:26px" data-action="fb-remove" data-idx="${idx}">${SVG.close}</button>
            </div>
          </div>`,
        )
        .join('')
    : `<div class="mdr-muted" style="font-size:12.5px;padding:8px 0">${L('未添加备用链', 'Empty fallback chain')}</div>`

  return `
    <section class="mdr-panel">
      <div class="ai-section-head">
        <h2 class="ai-section-title">${L('模型', 'Models')}</h2>
      </div>
      <div class="ai-provider-grid">${cards}</div>
    </section>

    <section class="mdr-panel">
      <div class="ai-routing-layout">
        <div>
          <div class="ai-section-head">
            <h2 class="ai-section-title">${L('任务分配', 'Task Routing')}</h2>
          </div>
          ${TASK_META.map(
            (task) => `
            <div class="ai-route-row">
              <span style="font-size:13px;font-weight:500">${isZh() ? task.labelZh : task.labelEn}</span>
              <select class="mdr-select" data-route-task="${task.key}">
                ${providerOptions(state.routing[task.key])}
              </select>
            </div>`,
          ).join('')}
        </div>

        <div>
          <div class="ai-section-head">
            <h2 class="ai-section-title">${L('备用模型', 'Fallback')}</h2>
          </div>
          <div class="ai-fallback-list">${fallbackItems}</div>
          ${
            availableForFallback.length
              ? `<div class="mdr-row" style="margin-top:10px">
                  <select class="mdr-select" id="fb-add-select" style="flex:1">
                    ${availableForFallback.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (${escapeHtml(p.model)})</option>`).join('')}
                  </select>
                  <button class="mdr-icon-btn" data-action="fb-add" title="${L('加入 Fallback 链', 'Add to fallback')}" aria-label="${L('加入', 'Add')}">${SVG.plus}</button>
                </div>`
              : ''
          }
        </div>
      </div>
    </section>
  `
}

function renderUsageSvg(): string {
  const entries = Object.entries(state.usage.byProvider)
  if (!entries.length) {
    return `<div class="mdr-card-tonal mdr-muted" style="text-align:center;padding:28px">${L('暂无 Token 用量记录', 'No token usage recorded yet')}</div>`
  }

  const rows = entries
    .map(([id, stats]) => ({
      id,
      label: providerName(id),
      requests: stats.requests ?? 0,
      prompt: stats.promptTokens ?? 0,
      completion: stats.completionTokens ?? 0,
      total: (stats.promptTokens ?? 0) + (stats.completionTokens ?? 0),
    }))
    .sort((a, b) => b.total - a.total)

  const maxTotal = Math.max(1, ...rows.map((r) => r.total))
  const rowH = 38
  const padL = 150
  const padR = 130
  const barAreaW = 460
  const svgW = padL + barAreaW + padR
  const svgH = rows.length * rowH + 16

  const bars = rows
    .map((r, i) => {
      const y = i * rowH + 10
      const pW = Math.max(r.prompt > 0 ? 3 : 0, (r.prompt / maxTotal) * barAreaW)
      const cW = Math.max(r.completion > 0 ? 3 : 0, (r.completion / maxTotal) * barAreaW)
      const safeLabel = r.label.length > 18 ? `${r.label.slice(0, 17)}…` : r.label
      return `
        <g transform="translate(0, ${y})">
          <text x="${padL - 10}" y="15" text-anchor="end" fill="var(--md-sys-color-on-surface)" font-size="12.5" font-weight="500">${escapeHtml(safeLabel)}</text>
          <rect x="${padL}" y="3" width="${barAreaW}" height="16" rx="8" fill="var(--md-sys-color-surface-container-high)" />
          <rect x="${padL}" y="3" width="${pW.toFixed(1)}" height="16" rx="${cW > 0 ? 4 : 8}" fill="var(--md-sys-color-primary)">
            <title>Prompt: ${r.prompt.toLocaleString()}</title>
          </rect>
          <rect x="${(padL + pW).toFixed(1)}" y="3" width="${cW.toFixed(1)}" height="16" rx="4" fill="var(--md-sys-color-tertiary)">
            <title>Completion: ${r.completion.toLocaleString()}</title>
          </rect>
          <text x="${padL + barAreaW + 10}" y="15" fill="var(--md-sys-color-on-surface-variant)" font-size="12" class="mdr-num">${formatCompactNum(r.total)} · ${r.requests} req</text>
        </g>`
    })
    .join('')

  return `
    <div class="ai-chart-wrap">
      <svg viewBox="0 0 ${svgW} ${svgH}" width="100%" style="max-width:${svgW}px;display:block">
        ${bars}
      </svg>
    </div>
  `
}

function renderUsageTab(): string {
  const totalPrompt = state.usage.totalPromptTokens ?? 0
  const totalCompletion = state.usage.totalCompletionTokens ?? 0
  const totalTokens = totalPrompt + totalCompletion
  const totalReqs = Object.values(state.usage.byProvider).reduce((s, v) => s + (v.requests ?? 0), 0)
  const providerRows = Object.entries(state.usage.byProvider)

  return `
    <div class="ai-kpi-strip">
      <div class="ai-kpi-card">
        <span class="ai-kpi-label">${L('总 Token', 'Total Tokens')}</span>
        <span class="ai-kpi-val mdr-num">${formatCompactNum(totalTokens)}</span>
      </div>
      <div class="ai-kpi-card">
        <span class="ai-kpi-label">${L('输入 Prompt', 'Prompt Tokens')}</span>
        <span class="ai-kpi-val mdr-num">${formatCompactNum(totalPrompt)}</span>
      </div>
      <div class="ai-kpi-card">
        <span class="ai-kpi-label">${L('输出 Completion', 'Completion Tokens')}</span>
        <span class="ai-kpi-val mdr-num">${formatCompactNum(totalCompletion)}</span>
      </div>
      <div class="ai-kpi-card">
        <span class="ai-kpi-label">${L('总请求数', 'Requests')}</span>
        <span class="ai-kpi-val mdr-num">${totalReqs.toLocaleString()}</span>
      </div>
      <div class="ai-kpi-card">
        <span class="ai-kpi-label">${L('活跃模型', 'Active Providers')}</span>
        <span class="ai-kpi-val mdr-num">${state.providers.filter((p) => p.enabled).length}</span>
      </div>
    </div>

    <section class="mdr-panel">
      <div class="ai-section-head">
        <h2 class="ai-section-title">${L('按模型用量分布', 'Usage by Provider')}</h2>
        <div class="mdr-row" style="gap:12px">
          <div class="ai-legend">
            <span><i class="ai-legend-dot" style="background:var(--md-sys-color-primary)"></i>Prompt</span>
            <span><i class="ai-legend-dot" style="background:var(--md-sys-color-tertiary)"></i>Completion</span>
          </div>
          <button class="mdr-icon-btn" data-action="refresh-usage" title="${L('刷新用量', 'Refresh usage')}" aria-label="${L('刷新', 'Refresh')}">${SVG.refresh}</button>
        </div>
      </div>
      ${renderUsageSvg()}

      ${
        providerRows.length
          ? `<table class="mdr-table" style="margin-top:16px">
              <thead>
                <tr>
                  <th>${L('模型', 'Provider')}</th>
                  <th>${L('请求', 'Requests')}</th>
                  <th>Prompt</th>
                  <th>Completion</th>
                  <th>${L('总计', 'Total')}</th>
                </tr>
              </thead>
              <tbody>
                ${providerRows
                  .map(
                    ([id, s]) => `
                  <tr>
                    <td><strong>${escapeHtml(providerName(id))}</strong></td>
                    <td class="mdr-num">${(s.requests ?? 0).toLocaleString()}</td>
                    <td class="mdr-num">${(s.promptTokens ?? 0).toLocaleString()}</td>
                    <td class="mdr-num">${(s.completionTokens ?? 0).toLocaleString()}</td>
                    <td class="mdr-num"><strong>${((s.promptTokens ?? 0) + (s.completionTokens ?? 0)).toLocaleString()}</strong></td>
                  </tr>`,
                  )
                  .join('')}
              </tbody>
            </table>`
          : ''
      }
    </section>
  `
}

function renderPlaygroundTab(): string {
  const domains = getAvailableGlossaryDomains(state.glossary)
  const scopedGlossary = filterGlossaryByScope(state.glossary, state.glossaryDomain)
  const q = state.glossaryQuery.trim().toLowerCase()
  const filteredGlossary = q
    ? scopedGlossary.filter(
        (g) => g.term.toLowerCase().includes(q) || g.translation.toLowerCase().includes(q),
      )
    : scopedGlossary
  const defaultAddDomain = state.glossaryDomain === 'all' ? 'general' : normalizeGlossaryDomain(state.glossaryDomain)
  const canLoadPreset =
    state.glossaryDomain !== 'all' &&
    scopedGlossary.length === 0 &&
    Boolean(GLOSSARY_PRESETS[normalizeGlossaryDomain(state.glossaryDomain)]?.length)

  const targetOptions = [
    ...TASK_META.map((tm) => ({
      value: `task:${tm.key}`,
      label: `${L('路由', 'Route')}: ${isZh() ? tm.labelZh : tm.labelEn}`,
    })),
    ...state.providers.map((p) => ({
      value: `provider:${p.id}`,
      label: `${p.name} (${p.model})`,
    })),
  ]

  return `
    <div class="ai-workspace-grid">
      <section class="mdr-panel">
        <div class="ai-section-head">
          <div class="mdr-row" style="gap:6px">
            <h2 class="ai-section-title">${L('术语词库', 'Glossary')}</h2>
            <span class="mdr-pill mdr-num">${scopedGlossary.length}</span>
          </div>
          <div class="ai-inline-actions">
            <button class="mdr-btn mdr-btn-outlined mdr-btn-sm" data-action="export-glossary">${L('导出', 'Export')}</button>
            <button class="mdr-btn mdr-btn-outlined mdr-btn-sm" data-action="import-glossary">${L('导入', 'Import')}</button>
          </div>
        </div>

        <div class="ai-glossary-domains">
          <button type="button" class="mdr-chip ${state.glossaryDomain === 'all' ? 'selected' : ''}" data-glossary-domain="all">${L('全部', 'All')}</button>
          ${domains
            .map(
              (d) =>
                `<button type="button" class="mdr-chip ${state.glossaryDomain === d.id ? 'selected' : ''}" data-glossary-domain="${escapeHtml(d.id)}">${escapeHtml(L(d.labelZh, d.labelEn))}</button>`,
            )
            .join('')}
        </div>

        <form class="ai-glossary-add" id="glossary-add-form">
          <input class="mdr-input" id="gloss-term" placeholder="${L('术语 (如 latency)', 'Term')}" required />
          <input class="mdr-input" id="gloss-trans" placeholder="${L('译文', 'Translation')}" required />
          <select class="mdr-select" id="gloss-domain" aria-label="${L('词库分类', 'Pack')}">
            ${domains
              .map(
                (d) =>
                  `<option value="${escapeHtml(d.id)}" ${d.id === defaultAddDomain ? 'selected' : ''}>${escapeHtml(L(d.shortZh, d.shortEn))}</option>`,
              )
              .join('')}
          </select>
          <button class="mdr-icon-btn" type="submit" title="${L('添加术语', 'Add term')}" aria-label="${L('添加', 'Add')}">${SVG.plus}</button>
        </form>

        <input class="mdr-input" id="gloss-search" value="${escapeHtml(state.glossaryQuery)}" placeholder="${L('筛选术语…', 'Filter terms…')}" style="width:100%;height:32px;margin-bottom:8px" />

        <div class="ai-glossary-scroll">
          <table class="mdr-table">
            <thead>
              <tr>
                <th>${L('原文术语', 'Term')}</th>
                <th>${L('指定译文', 'Translation')}</th>
                <th style="width:74px">${L('词库', 'Pack')}</th>
                <th style="width:36px"></th>
              </tr>
            </thead>
            <tbody id="gloss-tbody">
              ${
                filteredGlossary.length
                  ? filteredGlossary
                      .map(
                        (g) => `
                    <tr>
                      <td class="mdr-mono">${escapeHtml(g.term)}</td>
                      <td>${escapeHtml(g.translation)}</td>
                      <td><span class="ai-badge ai-badge-neutral">${escapeHtml(getGlossaryDomainLabel(g.domain, L, true))}</span></td>
                      <td>
                        <button class="mdr-icon-btn" style="width:26px;height:26px" data-action="del-glossary" data-term="${escapeHtml(g.term)}">${SVG.trash}</button>
                      </td>
                    </tr>`,
                      )
                      .join('')
                  : `<tr><td colspan="4" class="mdr-muted" style="text-align:center">${
                      canLoadPreset
                        ? `${L('该词库暂无词条', 'No terms in this pack')} · <button type="button" class="mdr-btn mdr-btn-text mdr-btn-sm" data-action="load-glossary-preset">${L('载入预设', 'Load preset')}</button>`
                        : L('无匹配术语', 'No matching terms')
                    }</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </section>

      <section class="mdr-panel">
        <div class="ai-section-head">
          <div class="mdr-segmented" id="play-mode">
            <button data-play-mode="chat" class="${state.playMode === 'chat' ? 'active' : ''}">${L('流式对话测试', 'Streaming Chat')}</button>
            <button data-play-mode="translate" class="${state.playMode === 'translate' ? 'active' : ''}">${L('双语翻译测试', 'Bilingual Translate')}</button>
          </div>
          ${
            state.playMode === 'chat'
              ? `<div class="mdr-row" style="gap:6px">
                  <select class="mdr-select" id="play-target" style="height:30px;font-size:12px">
                    ${targetOptions
                      .map(
                        (o) =>
                          `<option value="${escapeHtml(o.value)}" ${o.value === state.playTarget ? 'selected' : ''}>${escapeHtml(o.label)}</option>`,
                      )
                      .join('')}
                  </select>
                  <button class="mdr-icon-btn" data-action="clear-chat" title="${L('清空对话', 'Clear chat')}" aria-label="${L('清空', 'Clear')}">${SVG.trash}</button>
                </div>`
              : `<select class="mdr-select" id="trans-lang" style="height:30px;font-size:12px">
                  <option value="zh-CN" ${state.translateLang === 'zh-CN' ? 'selected' : ''}>中文 (zh-CN)</option>
                  <option value="en" ${state.translateLang === 'en' ? 'selected' : ''}>English (en)</option>
                  <option value="ja" ${state.translateLang === 'ja' ? 'selected' : ''}>日本語 (ja)</option>
                </select>`
          }
        </div>

        ${
          state.playMode === 'chat'
            ? `
          <div class="ai-chat-log" id="chat-log">
            ${
              state.chatMessages.length
                ? state.chatMessages
                    .map(
                      (m) => `
                  <div class="ai-msg ${m.role === 'user' ? 'ai-msg-user' : 'ai-msg-assistant'}">
                    <div>${escapeHtml(m.content || (state.chatBusy ? '…' : ''))}</div>
                    ${m.meta ? `<div class="mdr-muted mdr-num" style="font-size:11px;margin-top:4px">${escapeHtml(m.meta)}</div>` : ''}
                  </div>`,
                    )
                    .join('')
                : `<div class="mdr-muted" style="margin:auto;font-size:12.5px">${L('发送消息验证流式响应与路由', 'Send a prompt to test streaming & routing')}</div>`
            }
          </div>
          <form class="mdr-row" id="chat-form" style="margin-top:10px">
            <input class="mdr-input" id="chat-input" style="flex:1" value="${escapeHtml(state.chatInput)}" placeholder="${L('输入测试提示词…', 'Enter prompt…')}" ${state.chatBusy ? 'disabled' : ''} />
            <button class="mdr-btn mdr-btn-filled" type="submit" ${state.chatBusy ? 'disabled' : ''}>${SVG.send} ${L('发送', 'Send')}</button>
          </form>`
            : `
          <div class="ai-translate-grid">
            <textarea class="mdr-textarea" id="trans-src" rows="7" placeholder="${L('输入待翻译段落…', 'Source text…')}">${escapeHtml(state.translateSrc)}</textarea>
            <div class="ai-translate-out" id="trans-out">${escapeHtml(state.translateOut || L('译文将在此显示', 'Translation output'))}</div>
          </div>
          <div class="mdr-between" style="margin-top:10px">
            <span class="mdr-muted mdr-num" id="trans-meta" style="font-size:12px">${escapeHtml(state.translateMeta || `${scopedGlossary.length} ${L('条术语生效', 'glossary terms active')}`)}</span>
            <button class="mdr-btn mdr-btn-filled mdr-btn-sm" id="trans-run-btn" data-action="run-translate" ${state.translateBusy ? 'disabled' : ''}>
              ${SVG.zap} ${state.translateBusy ? L('翻译中…', 'Translating…') : L('立即翻译', 'Translate')}
            </button>
          </div>`
        }
      </section>
    </div>
  `
}

function renderModal(): string {
  if (!state.modalProvider) return ''
  const isNew = state.modalProvider === 'new'
  const editing = isNew ? null : (state.modalProvider as AiProviderConfig)
  const kind = editing ? editing.kind : state.modalKind
  const preset = PROVIDER_PRESETS.find((p) => p.kind === kind) ?? PROVIDER_PRESETS[0]

  const name = editing?.name ?? preset.defaultName
  const baseUrl = editing?.baseUrl ?? preset.defaultBaseUrl
  const model = editing?.model ?? preset.defaultModel
  const hasKey = editing?.hasKey ?? false
  const enabled = editing?.enabled ?? true

  return `
    <div class="ai-modal-backdrop" id="provider-modal-backdrop">
      <form class="ai-modal" id="provider-modal-form">
        <div class="mdr-between">
          <h3 style="margin:0;font-size:15px;font-weight:600">${isNew ? L('添加模型', 'Add Model') : L('编辑模型', 'Edit Model')}</h3>
          <button type="button" class="mdr-icon-btn" data-action="close-modal">${SVG.close}</button>
        </div>

        ${
          isNew
            ? `<div class="ai-preset-row">
                ${PROVIDER_PRESETS.map(
                  (p) =>
                    `<button type="button" class="mdr-chip ${p.kind === kind ? 'selected' : ''}" data-preset-kind="${p.kind}">${escapeHtml(p.label)}</button>`,
                ).join('')}
              </div>`
            : ''
        }

        <div class="ai-form-grid">
          <div class="ai-field">
            <label>${L('名称', 'Name')}</label>
            <input class="mdr-input" name="name" value="${escapeHtml(name)}" required />
          </div>
          <div class="ai-field">
            <label>${L('模型', 'Model')}</label>
            <input class="mdr-input mdr-mono" name="model" list="mdr-model-suggestions" value="${escapeHtml(model)}" required />
            <datalist id="mdr-model-suggestions">
              ${preset.suggestedModels.map((m) => `<option value="${escapeHtml(m)}"></option>`).join('')}
            </datalist>
          </div>
          <div class="ai-field full">
            <label>Base URL</label>
            <input class="mdr-input mdr-mono" name="baseUrl" type="url" value="${escapeHtml(baseUrl)}" required />
          </div>
          <div class="ai-field full">
            <label>
              <span>API Key</span>
              ${
                hasKey
                  ? `<span class="ai-badge ai-badge-ok">${L('已保存', 'Saved')}</span>`
                  : preset.requiresKey
                    ? ''
                    : `<span class="mdr-muted">${L('可选', 'Optional')}</span>`
              }
            </label>
            <input
              class="mdr-input mdr-mono"
              name="apiKey"
              type="password"
              autocomplete="off"
              spellcheck="false"
              placeholder="${hasKey ? L('留空保持原 Key，输入新 Key 替换', 'Leave blank to keep saved key, or enter new key') : 'sk-...'}"
            />
          </div>
        </div>

        <div class="mdr-between" style="padding-top:4px">
          <label class="mdr-row" style="gap:8px;cursor:pointer">
            <input type="checkbox" class="mdr-switch" name="enabled" ${enabled ? 'checked' : ''} />
            <span style="font-size:13px">${L('启用此端点', 'Enabled')}</span>
          </label>
          <div class="mdr-row" style="gap:8px">
            <button type="button" class="mdr-btn mdr-btn-outlined" data-action="close-modal">${L('取消', 'Cancel')}</button>
            <button type="submit" class="mdr-btn mdr-btn-filled">${L('保存', 'Save')}</button>
          </div>
        </div>
      </form>
    </div>
  `
}

async function main() {
  await bootMdrPage('ai')
  await loadAll()

  const app = document.getElementById('app')!
  app.className = 'mdr-app'
  const topbar = createTopbar({
    pageId: 'ai',
    rightHtml: `<button class="mdr-icon-btn" data-page-action="add" title="${L('添加模型', 'Add Model')}" aria-label="${L('添加模型', 'Add Model')}">${SVG.plus}</button>`,
  })
  app.appendChild(topbar)

  const shell = document.createElement('main')
  shell.className = 'ai-shell'
  app.appendChild(shell)

  const modalHost = document.createElement('div')
  app.appendChild(modalHost)

  const fileInput = document.createElement('input')
  fileInput.type = 'file'
  fileInput.accept = '.json'
  fileInput.hidden = true
  app.appendChild(fileInput)

  const renderModalHost = () => {
    modalHost.innerHTML = renderModal()
  }

  const updateGlossaryRowsInPlace = () => {
    const tbody = shell.querySelector<HTMLElement>('#gloss-tbody')
    if (!tbody) return
    const scoped = filterGlossaryByScope(state.glossary, state.glossaryDomain)
    const q = state.glossaryQuery.trim().toLowerCase()
    const filtered = scoped.filter(
      (g) => !q || g.term.toLowerCase().includes(q) || g.translation.toLowerCase().includes(q),
    )
    tbody.innerHTML = filtered.length
      ? filtered
          .map(
            (g) => `
          <tr>
            <td class="mdr-mono">${escapeHtml(g.term)}</td>
            <td>${escapeHtml(g.translation)}</td>
            <td><span class="ai-badge ai-badge-neutral">${escapeHtml(getGlossaryDomainLabel(g.domain, L, true))}</span></td>
            <td>
              <button class="mdr-icon-btn" style="width:26px;height:26px" data-action="del-glossary" data-term="${escapeHtml(g.term)}">${SVG.trash}</button>
            </td>
          </tr>`,
          )
          .join('')
      : `<tr><td colspan="4" class="mdr-muted" style="text-align:center">${L('无匹配术语', 'No matching terms')}</td></tr>`
  }

  const updateChatLogInPlace = () => {
    const log = shell.querySelector<HTMLElement>('#chat-log')
    if (!log) return false
    log.innerHTML = state.chatMessages.length
      ? state.chatMessages
          .map(
            (m) => `
        <div class="ai-msg ${m.role === 'user' ? 'ai-msg-user' : 'ai-msg-assistant'}">
          <div>${escapeHtml(m.content || (state.chatBusy ? '…' : ''))}</div>
          ${m.meta ? `<div class="mdr-muted mdr-num" style="font-size:11px;margin-top:4px">${escapeHtml(m.meta)}</div>` : ''}
        </div>`,
          )
          .join('')
      : `<div class="mdr-muted" style="margin:auto;font-size:12.5px">${L('发送消息验证流式响应与路由', 'Send a prompt to test streaming & routing')}</div>`
    log.scrollTop = log.scrollHeight
    const chatInput = shell.querySelector<HTMLInputElement>('#chat-input')
    if (chatInput) {
      chatInput.disabled = state.chatBusy
      if (document.activeElement !== chatInput) chatInput.value = state.chatInput
    }
    const submitBtn = shell.querySelector<HTMLButtonElement>('#chat-form button[type="submit"]')
    if (submitBtn) submitBtn.disabled = state.chatBusy
    return true
  }

  const updateTranslateInPlace = () => {
    const outEl = shell.querySelector<HTMLElement>('#trans-out')
    const metaEl = shell.querySelector<HTMLElement>('#trans-meta')
    const btnEl = shell.querySelector<HTMLButtonElement>('#trans-run-btn')
    if (!outEl || !metaEl || !btnEl) return false
    const activeCount = filterGlossaryByScope(state.glossary, state.glossaryDomain).length
    outEl.textContent = state.translateOut || L('译文将在此显示', 'Translation output')
    metaEl.textContent = state.translateMeta || `${activeCount} ${L('条术语生效', 'glossary terms active')}`
    btnEl.disabled = state.translateBusy
    btnEl.innerHTML = `${SVG.zap} ${state.translateBusy ? L('翻译中…', 'Translating…') : L('立即翻译', 'Translate')}`
    return true
  }

  const render = () => {
    shell.innerHTML = `
      <div class="ai-tabs-row">
        <div class="mdr-tabs" role="tablist">
          <button class="mdr-tab ${state.tab === 'gateway' ? 'active' : ''}" data-tab="gateway">${L('模型', 'Models')}</button>
          <button class="mdr-tab ${state.tab === 'usage' ? 'active' : ''}" data-tab="usage">${L('用量', 'Usage')}</button>
          <button class="mdr-tab ${state.tab === 'playground' ? 'active' : ''}" data-tab="playground">${L('术语与测试', 'Playground')}</button>
        </div>
      </div>
      ${
        state.tab === 'gateway'
          ? renderProvidersTab()
          : state.tab === 'usage'
            ? renderUsageTab()
            : renderPlaygroundTab()
      }
    `

    const chatLog = shell.querySelector('#chat-log')
    if (chatLog) chatLog.scrollTop = chatLog.scrollHeight
  }

  // Sync glossary changes broadcast from sidepanel or other mdr:// tabs
  mdrBridge.on('glossary:changed', () => {
    void loadGlossaryEntries().then((next) => {
      state.glossary = next
      if (state.tab === 'playground') render()
    })
  })

  // Listen to native SSE streaming chunks from MdrHttpGateway
  mdrBridge.on<AiChunkEvent>('ai:chunk', (evt) => {
    if (!state.activeStreamId || (evt.streamId && evt.streamId !== state.activeStreamId)) return
    const last = state.chatMessages[state.chatMessages.length - 1]
    if (!last || last.role !== 'assistant') return
    if (evt.delta) {
      last.content += evt.delta
      const log = shell.querySelector('#chat-log')
      const bubbles = log?.querySelectorAll('.ai-msg-assistant')
      const lastBubble = bubbles?.[bubbles.length - 1]
      if (lastBubble) {
        const textNode = lastBubble.firstElementChild
        if (textNode) textNode.textContent = last.content
        if (log) log.scrollTop = log.scrollHeight
      }
    }
    if (evt.error) {
      last.content += `\n[Error] ${evt.error}`
    }
    if (evt.done) {
      state.activeStreamId = null
      state.chatBusy = false
      if (evt.promptTokens || evt.completionTokens) {
        last.meta = `prompt ${evt.promptTokens ?? 0} · completion ${evt.completionTokens ?? 0}`
      }
      if (!updateChatLogInPlace()) render()
    }
  })

  // Topbar "+ Add Provider"
  topbar.addEventListener('click', (e) => {
    if ((e.target as Element).closest('[data-page-action="add"]')) {
      state.modalProvider = 'new'
      state.modalKind = 'openai'
      renderModalHost()
    }
  })

  // Main workspace event delegation
  shell.addEventListener('click', async (e) => {
    const tabBtn = (e.target as Element).closest<HTMLButtonElement>('[data-tab]')
    if (tabBtn) {
      state.tab = tabBtn.dataset.tab as AiTab
      if (state.tab === 'usage') {
        state.usage = await mdrBridge.ai.getUsage()
      }
      render()
      return
    }

    const playModeBtn = (e.target as Element).closest<HTMLButtonElement>('[data-play-mode]')
    if (playModeBtn) {
      state.playMode = playModeBtn.dataset.playMode as PlaygroundMode
      render()
      return
    }

    const domainBtn = (e.target as Element).closest<HTMLButtonElement>('[data-glossary-domain]')
    if (domainBtn?.dataset.glossaryDomain) {
      state.glossaryDomain = domainBtn.dataset.glossaryDomain
      state.translateMeta = ''
      render()
      return
    }

    const btn = (e.target as Element).closest<HTMLElement>('[data-action]')
    if (!btn) return
    const action = btn.dataset.action

    if (action === 'open-add') {
      state.modalProvider = 'new'
      state.modalKind = 'openai'
      renderModalHost()
    } else if (action === 'edit-provider') {
      const found = state.providers.find((p) => p.id === btn.dataset.id)
      if (found) {
        state.modalProvider = found
        state.modalKind = found.kind
        renderModalHost()
      }
    } else if (action === 'delete-provider') {
      const id = btn.dataset.id!
      await mdrBridge.ai.removeProvider(id)
      state.providers = state.providers.filter((p) => p.id !== id)
      const nextFallback = state.routing.fallback.filter((fid) => fid !== id)
      const cleanRoute = (v: string) => (v === id ? state.providers[0]?.id ?? '' : v)
      state.routing = await mdrBridge.ai.setRouting({
        translate: cleanRoute(state.routing.translate),
        reasoning: cleanRoute(state.routing.reasoning),
        summary: cleanRoute(state.routing.summary),
        cards: cleanRoute(state.routing.cards),
        fallback: nextFallback,
      })
      showToast(L('已删除模型', 'Provider removed'))
      render()
    } else if (action === 'test-provider') {
      const id = btn.dataset.id!
      state.tests.set(id, { status: 'testing' })
      render()
      const t0 = performance.now()
      try {
        const res = await mdrBridge.ai.chat({
          providerId: id,
          messages: [{ role: 'user', content: 'Reply OK' }],
        })
        const latencyMs = Math.round(performance.now() - t0)
        state.tests.set(id, { status: 'ok', latencyMs, message: res.text.slice(0, 60) })
      } catch (err) {
        state.tests.set(id, {
          status: 'fail',
          message: err instanceof Error ? err.message : String(err),
        })
      }
      render()
    } else if (action === 'fb-add') {
      const sel = shell.querySelector<HTMLSelectElement>('#fb-add-select')
      if (!sel?.value) return
      state.routing = await mdrBridge.ai.setRouting({
        ...state.routing,
        fallback: [...state.routing.fallback, sel.value],
      })
      render()
    } else if (action === 'fb-up' || action === 'fb-down' || action === 'fb-remove') {
      const idx = Number(btn.dataset.idx)
      const list = [...state.routing.fallback]
      if (action === 'fb-remove') {
        list.splice(idx, 1)
      } else if (action === 'fb-up' && idx > 0) {
        ;[list[idx - 1], list[idx]] = [list[idx], list[idx - 1]]
      } else if (action === 'fb-down' && idx < list.length - 1) {
        ;[list[idx + 1], list[idx]] = [list[idx], list[idx + 1]]
      }
      state.routing = await mdrBridge.ai.setRouting({ ...state.routing, fallback: list })
      render()
    } else if (action === 'refresh-usage') {
      state.usage = await mdrBridge.ai.getUsage()
      showToast(L('用量已刷新', 'Usage refreshed'))
      render()
    } else if (action === 'del-glossary') {
      const term = btn.dataset.term!
      await deleteGlossaryEntry(term)
      state.glossary = await loadGlossaryEntries()
      render()
    } else if (action === 'load-glossary-preset') {
      const count = await loadPresetGlossaryDomain(state.glossaryDomain)
      if (count > 0) {
        state.glossary = await loadGlossaryEntries()
        showToast(L(`已载入 ${count} 条预设术语`, `Loaded ${count} preset terms`))
        render()
      }
    } else if (action === 'export-glossary') {
      const scoped = filterGlossaryByScope(state.glossary, state.glossaryDomain)
      const blob = new Blob([JSON.stringify(scoped, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = state.glossaryDomain === 'all' ? 'mdr-glossary.json' : `mdr-glossary-${state.glossaryDomain}.json`
      a.click()
      URL.revokeObjectURL(url)
    } else if (action === 'import-glossary') {
      fileInput.click()
    } else if (action === 'clear-chat') {
      state.chatMessages = []
      render()
    } else if (action === 'run-translate') {
      const srcEl = shell.querySelector<HTMLTextAreaElement>('#trans-src')
      const text = (srcEl?.value ?? state.translateSrc).trim()
      if (!text) return
      state.translateSrc = text
      state.translateBusy = true
      if (!updateTranslateInPlace()) render()
      const activeEntries = filterGlossaryByScope(state.glossary, state.glossaryDomain)
      const glossaryMap = glossaryEntriesToMap(activeEntries)
      const t0 = performance.now()
      try {
        const res = await mdrBridge.ai.translate({
          text,
          targetLang: state.translateLang,
          glossary: glossaryMap,
        })
        const ms = Math.round(performance.now() - t0)
        state.translateOut = res.translated
        state.translateMeta = `${ms}ms · ${res.cached ? L('命中本地缓存', 'Cache Hit') : L('模型译文', 'Live')} · ${activeEntries.length} ${L('术语', 'terms')}`
      } catch (err) {
        state.translateOut = `[Error] ${err instanceof Error ? err.message : String(err)}`
        state.translateMeta = L('翻译失败', 'Failed')
      } finally {
        state.translateBusy = false
        if (!updateTranslateInPlace()) render()
      }
    }
  })

  shell.addEventListener('change', async (e) => {
    const target = e.target as HTMLElement
    if (target.matches('[data-action="toggle-provider"]')) {
      const input = target as HTMLInputElement
      const found = state.providers.find((p) => p.id === input.dataset.id)
      if (!found) return
      const updated = await mdrBridge.ai.saveProvider({ ...found, enabled: input.checked })
      state.providers = state.providers.map((p) => (p.id === updated.id ? updated : p))
      render()
    } else if (target.matches('[data-route-task]')) {
      const select = target as HTMLSelectElement
      const task = select.dataset.routeTask as TaskKey
      state.routing = await mdrBridge.ai.setRouting({ ...state.routing, [task]: select.value })
      showToast(L('路由已更新', 'Routing updated'))
    } else if (target.id === 'play-target') {
      state.playTarget = (target as HTMLSelectElement).value
    } else if (target.id === 'trans-lang') {
      state.translateLang = (target as HTMLSelectElement).value
    }
  })

  shell.addEventListener('input', (e) => {
    const target = e.target as HTMLElement
    if (target.id === 'gloss-search') {
      state.glossaryQuery = (target as HTMLInputElement).value
      updateGlossaryRowsInPlace()
    } else if (target.id === 'chat-input') {
      state.chatInput = (target as HTMLInputElement).value
    } else if (target.id === 'trans-src') {
      state.translateSrc = (target as HTMLTextAreaElement).value
    }
  })

  shell.addEventListener('submit', async (e) => {
    const form = e.target as HTMLFormElement
    if (form.id === 'glossary-add-form') {
      e.preventDefault()
      const termEl = form.querySelector<HTMLInputElement>('#gloss-term')!
      const transEl = form.querySelector<HTMLInputElement>('#gloss-trans')!
      const domainEl = form.querySelector<HTMLSelectElement>('#gloss-domain')
      const term = termEl.value.trim()
      const translation = transEl.value.trim()
      const domain = normalizeGlossaryDomain(
        domainEl?.value || (state.glossaryDomain === 'all' ? 'general' : state.glossaryDomain),
      )
      if (!term || !translation) return
      await saveGlossaryEntry(term, translation, domain)
      state.glossary = await loadGlossaryEntries()
      showToast(`${term} → ${translation}`)
      render()
    } else if (form.id === 'chat-form') {
      e.preventDefault()
      const text = state.chatInput.trim()
      if (!text || state.chatBusy) return
      state.chatInput = ''
      state.chatMessages.push({ role: 'user', content: text })
      const assistantMsg: ChatMessage = { role: 'assistant', content: '' }
      state.chatMessages.push(assistantMsg)
      const streamId = `ai_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
      state.activeStreamId = streamId
      state.chatBusy = true
      render()

      const [kind, id] = state.playTarget.split(':')
      const t0 = performance.now()
      try {
        const res = await mdrBridge.ai.chat({
          task: kind === 'task' ? (id as TaskKey) : undefined,
          providerId: kind === 'provider' ? id : undefined,
          messages: state.chatMessages
            .slice(0, -1)
            .map((m) => ({ role: m.role, content: m.content })),
          streamId,
        })
        const ms = Math.round(performance.now() - t0)
        if (!assistantMsg.content && res.text) {
          assistantMsg.content = res.text
        }
        assistantMsg.meta = `${ms}ms · ${res.promptTokens + res.completionTokens} tok`
        state.usage = await mdrBridge.ai.getUsage()
      } catch (err) {
        assistantMsg.content = `[Error] ${err instanceof Error ? err.message : String(err)}`
      } finally {
        state.activeStreamId = null
        state.chatBusy = false
        if (!updateChatLogInPlace()) render()
      }
    }
  })

  // Modal events
  modalHost.addEventListener('click', (e) => {
    const target = e.target as HTMLElement
    if (target.id === 'provider-modal-backdrop' || target.closest('[data-action="close-modal"]')) {
      state.modalProvider = null
      renderModalHost()
      return
    }
    const presetBtn = target.closest<HTMLButtonElement>('[data-preset-kind]')
    if (presetBtn) {
      state.modalKind = presetBtn.dataset.presetKind as ProviderKind
      renderModalHost()
    }
  })

  modalHost.addEventListener('submit', async (e) => {
    const form = e.target as HTMLFormElement
    if (form.id !== 'provider-modal-form') return
    e.preventDefault()
    const fd = new FormData(form)
    const isNew = state.modalProvider === 'new'
    const existing = isNew ? null : (state.modalProvider as AiProviderConfig)
    const apiKeyInput = String(fd.get('apiKey') ?? '').trim()

    const config: AiProviderConfig = {
      id: existing?.id ?? `${state.modalKind}-${Date.now().toString(36)}`,
      name: String(fd.get('name') ?? '').trim(),
      kind: existing?.kind ?? state.modalKind,
      baseUrl: String(fd.get('baseUrl') ?? '').trim().replace(/\/+$/, ''),
      model: String(fd.get('model') ?? '').trim(),
      hasKey: existing?.hasKey ?? false,
      enabled: fd.get('enabled') === 'on',
    }

    const saved = await mdrBridge.ai.saveProvider(config, apiKeyInput || undefined)
    state.providers = isNew
      ? [saved, ...state.providers]
      : state.providers.map((p) => (p.id === saved.id ? saved : p))
    state.modalProvider = null
    showToast(L('已保存模型配置', 'Provider saved'))
    renderModalHost()
    render()
  })

  // Import glossary JSON
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    if (!file) return
    try {
      const parsed = JSON.parse(await file.text()) as unknown
      const fallbackDomain = state.glossaryDomain === 'all' ? 'general' : normalizeGlossaryDomain(state.glossaryDomain)
      let imported: GlossaryEntry[] = []
      if (Array.isArray(parsed)) {
        imported = parsed
          .filter(
            (x): x is { term: string; translation: string; domain?: string } =>
              Boolean(x && typeof x.term === 'string' && typeof x.translation === 'string'),
          )
          .map((x) => ({
            term: x.term.trim(),
            translation: x.translation.trim(),
            domain: x.domain ? normalizeGlossaryDomain(x.domain) : fallbackDomain,
          }))
      } else if (parsed && typeof parsed === 'object') {
        imported = Object.entries(parsed as Record<string, unknown>)
          .filter(([, v]) => typeof v === 'string')
          .map(([k, v]) => ({ term: k.trim(), translation: String(v).trim(), domain: fallbackDomain }))
      }
      imported = imported.filter((e) => e.term && e.translation)
      if (!imported.length) {
        showToast(L('无效的术语表 JSON', 'Invalid glossary JSON'))
        return
      }
      await Promise.all(imported.map((entry) => saveGlossaryEntry(entry.term, entry.translation, entry.domain)))
      state.glossary = await loadGlossaryEntries()
      showToast(`${L('已导入', 'Imported')} ${imported.length}`)
      render()
    } catch {
      showToast(L('JSON 解析失败', 'Failed to parse JSON'))
    }
  })

  render()
}

void main()
