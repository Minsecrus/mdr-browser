import {
  DEFAULT_HUB_LAYOUT,
  HUB_MORE_ID,
  HUB_TILES,
  iconSvg,
  mdrBridge,
  moveHubTile,
  normalizeHubLayout,
  showToast,
  type HubLayout,
  type HubZone,
} from '@shared/index'
import type { SettingsCtx } from './sections-core'

/** Arranges the Hub panel. Tiles are dragged, or selected and moved with buttons. */
export function renderHubSection(ctx: SettingsCtx): void {
  const { host, getSettings, setSettings, L } = ctx
  const zones: { id: HubZone; title: string; empty: string }[] = [
    { id: 'panel', title: L('直接显示', 'In the panel'), empty: '' },
    { id: 'more', title: L('更多工具', 'More tools'), empty: L('拖到这里，收进「更多工具」', 'Drag here to put it in "More tools"') },
    { id: 'hidden', title: L('不显示', 'Hidden'), empty: L('拖到这里，从面板中移除', 'Drag here to remove it from the panel') },
  ]

  let layout = normalizeHubLayout(getSettings().hubLayout)
  let selected = ''
  let dragged = ''

  const zoneOf = (id: string) => zones.find((z) => layout[z.id].includes(id))?.id ?? 'hidden'
  const name = (id: string) => {
    const tile = HUB_TILES.get(id)!
    return L(tile.zh, tile.en)
  }

  const save = async (next: HubLayout) => {
    layout = next
    render()
    setSettings(await mdrBridge.settings.update({ hubLayout: next }))
  }

  const tileHtml = (id: string) => `
    <button type="button" class="set-hub-tile ${id === selected ? 'selected' : ''}" draggable="true" data-hub-id="${id}" aria-pressed="${id === selected}">
      <span class="set-hub-circle">${iconSvg(HUB_TILES.get(id)!.icon, 22)}</span>
      <span class="set-hub-name">${name(id)}</span>
    </button>`

  const barHtml = () => {
    if (!selected) {
      return `<span class="mdr-muted">${L('拖动图标调整位置，或点选后移动。数量不限。', 'Drag tiles to arrange them, or select one to move it. There is no limit.')}</span>`
    }
    const zone = zoneOf(selected)
    const index = layout[zone].indexOf(selected)
    return `
      <strong>${name(selected)}</strong>
      <span class="set-hub-moves">
        <button type="button" class="mdr-icon-btn" data-hub-step="-1" ${index === 0 ? 'disabled' : ''} title="${L('前移', 'Move earlier')}" aria-label="${L('前移', 'Move earlier')}">${iconSvg('arrowBack', 18)}</button>
        <button type="button" class="mdr-icon-btn" data-hub-step="1" ${index === layout[zone].length - 1 ? 'disabled' : ''} title="${L('后移', 'Move later')}" aria-label="${L('后移', 'Move later')}">${iconSvg('arrowForward', 18)}</button>
      </span>
      ${
        selected === HUB_MORE_ID
          ? `<span class="mdr-muted">${L('里面没有功能时自动隐藏', 'Hides itself when it is empty')}</span>`
          : `<div class="mdr-segmented">
              ${zones.map((z) => `<button type="button" data-hub-to="${z.id}" class="${z.id === zone ? 'active' : ''}">${z.title}</button>`).join('')}
            </div>`
      }`
  }

  host.innerHTML = `
    <section class="set-card">
      <div class="set-card-head">
        <h2>${L('面板编排', 'Panel Layout')}</h2>
        <button type="button" class="mdr-btn mdr-btn-text mdr-btn-sm" id="hub-reset">${L('恢复默认', 'Reset')}</button>
      </div>
      <div class="set-hub-bar" id="hub-bar" aria-live="polite"></div>
    </section>
    ${zones
      .map(
        (z) => `
          <section class="set-card">
            <div class="set-card-head"><h2>${z.title}<span class="mdr-muted set-hub-count" data-hub-count="${z.id}"></span></h2></div>
            <div class="set-hub-zone" data-hub-zone="${z.id}"></div>
          </section>`,
      )
      .join('')}`

  const bar = host.querySelector<HTMLElement>('#hub-bar')!
  const zoneEl = (id: HubZone) => host.querySelector<HTMLElement>(`[data-hub-zone="${id}"]`)!

  const render = () => {
    bar.innerHTML = barHtml()
    for (const z of zones) {
      const ids = layout[z.id]
      zoneEl(z.id).innerHTML = ids.map(tileHtml).join('') || `<p class="mdr-muted set-hub-empty">${z.empty}</p>`
      host.querySelector(`[data-hub-count="${z.id}"]`)!.textContent = String(ids.length)
    }
  }
  render()

  const focusTile = (id: string) => host.querySelector<HTMLElement>(`[data-hub-id="${id}"]`)?.focus()

  host.querySelector('#hub-reset')!.addEventListener('click', () => {
    selected = ''
    void save(normalizeHubLayout(DEFAULT_HUB_LAYOUT))
    showToast(L('已恢复默认编排', 'Panel layout reset'))
  })

  bar.addEventListener('click', (e) => {
    const target = e.target as Element
    const zone = zoneOf(selected)
    const step = target.closest<HTMLElement>('[data-hub-step]')?.dataset.hubStep
    const to = target.closest<HTMLElement>('[data-hub-to]')?.dataset.hubTo as HubZone | undefined
    if (step) {
      void save(moveHubTile(layout, selected, zone, layout[zone].indexOf(selected) + Number(step)))
      // Rendering replaced the button. Stay on it for repeated presses.
      const again = bar.querySelector<HTMLButtonElement>(`[data-hub-step="${step}"]`)
      if (again && !again.disabled) again.focus()
      else focusTile(selected)
    } else if (to && to !== zone) {
      void save(moveHubTile(layout, selected, to))
      bar.querySelector<HTMLButtonElement>(`[data-hub-to="${to}"]`)?.focus()
    }
  })

  /** Where a tile dropped at the pointer would go, not counting the tile itself. */
  const dropPoint = (zone: HTMLElement, e: DragEvent) => {
    const tiles = [...zone.querySelectorAll<HTMLElement>('[data-hub-id]')].filter((el) => el.dataset.hubId !== dragged)
    const index = tiles.findIndex((el) => {
      const box = el.getBoundingClientRect()
      return e.clientY < box.top || (e.clientY < box.bottom && e.clientX < box.left + box.width / 2)
    })
    return { tiles, index: index < 0 ? tiles.length : index }
  }
  const clearMarks = () => host.querySelectorAll('.drop-before,.drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'))

  for (const z of zones) {
    const el = zoneEl(z.id)
    el.addEventListener('click', (e) => {
      const id = (e.target as Element).closest<HTMLElement>('[data-hub-id]')?.dataset.hubId
      if (!id) return
      selected = selected === id ? '' : id
      render()
      focusTile(id)
    })
    el.addEventListener('dragstart', (e) => {
      const tile = (e.target as Element).closest<HTMLElement>('[data-hub-id]')
      if (!tile || !e.dataTransfer) return
      dragged = tile.dataset.hubId!
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', dragged)
      tile.classList.add('dragging')
    })
    el.addEventListener('dragend', () => {
      dragged = ''
      clearMarks()
      host.querySelector('.dragging')?.classList.remove('dragging')
    })
    el.addEventListener('dragover', (e) => {
      if (!dragged || (dragged === HUB_MORE_ID && z.id !== 'panel')) return
      e.preventDefault()
      clearMarks()
      const { tiles, index } = dropPoint(el, e)
      if (index < tiles.length) tiles[index].classList.add('drop-before')
      else tiles.at(-1)?.classList.add('drop-after')
    })
    el.addEventListener('dragleave', (e) => {
      if (!el.contains(e.relatedTarget as Node | null)) clearMarks()
    })
    el.addEventListener('drop', (e) => {
      if (!dragged) return
      e.preventDefault()
      const id = dragged
      const { index } = dropPoint(el, e)
      dragged = ''
      void save(moveHubTile(layout, id, z.id, index))
    })
  }
}
