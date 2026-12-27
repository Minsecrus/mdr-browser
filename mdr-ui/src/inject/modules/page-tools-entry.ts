import { resolveToggle } from '../bridge'
import { MouseGestureAndSuperDrag, type SuperDragPayload } from '../gestures'
import { CodeBlockRunner, DistractionPicker, GodModeController, VideoGestureController, applyPatches } from '../page-tools'
import { SelectionMiniMenu, smartCopy, smartCopyMarkdownLink } from '../selection-copy'
import type { MdrAgentConfig, MdrPatch } from '../types'
import { VimNavigator } from '../vim'

;(() => {
  const gestures = new MouseGestureAndSuperDrag()
  const god = new GodModeController()
  const distraction = new DistractionPicker()
  const videoGestures = new VideoGestureController()
  const codeRunner = new CodeBlockRunner()
  const selectionMenu = new SelectionMiniMenu()
  const vim = new VimNavigator()

  const initCfg = window.__mdrConfig
  if (initCfg) {
    if (initCfg.gesturesEnabled !== undefined) gestures.setGesturesEnabled(initCfg.gesturesEnabled)
    if (initCfg.superDragEnabled !== undefined) gestures.setSuperDragEnabled(initCfg.superDragEnabled)
    if (initCfg.miniMenuEnabled !== undefined) selectionMenu.setEnabled(initCfg.miniMenuEnabled)
    if (initCfg.videoGesturesEnabled !== undefined) videoGestures.setEnabled(initCfg.videoGesturesEnabled)
    if (initCfg.codeRunnerEnabled !== undefined) codeRunner.setEnabled(initCfg.codeRunnerEnabled)
    if (initCfg.vimEnabled !== undefined) vim.setEnabled(initCfg.vimEnabled)
  }

  const reqIdOf = (args: Record<string, unknown>) =>
    typeof args.reqId === 'string' ? args.reqId : undefined

  const toggleGodMode = (args: Record<string, unknown>) => {
    god.set(resolveToggle(args, god.isActive()), args.spoofVisibility !== false)
    window.__mdrReportState?.(reqIdOf(args))
    return god.isActive()
  }

  window.__mdrRegisterModule?.('page-tools', {
    getState: () => ({
      godMode: god.isActive(),
      distractionPicker: distraction.isActive(),
    }),
    configure(patch) {
      const p = patch as Partial<MdrAgentConfig>
      if (p.gesturesEnabled !== undefined) gestures.setGesturesEnabled(p.gesturesEnabled)
      if (p.superDragEnabled !== undefined) gestures.setSuperDragEnabled(p.superDragEnabled)
      if (p.vimEnabled !== undefined) vim.setEnabled(p.vimEnabled)
      if (p.miniMenuEnabled !== undefined) selectionMenu.setEnabled(p.miniMenuEnabled)
      if (p.videoGesturesEnabled !== undefined) videoGestures.setEnabled(p.videoGesturesEnabled)
      if (p.codeRunnerEnabled !== undefined) codeRunner.setEnabled(p.codeRunnerEnabled)
      if (p.godMode !== undefined) {
        god.set(p.godMode, true)
        window.__mdrReportState?.()
      }
    },
    startGesture(args) {
      if (typeof args.x === 'number' && typeof args.y === 'number') {
        gestures.seedGesture(args.x, args.y)
      }
      return true
    },
    startSuperDrag(args) {
      if (
        typeof args.x === 'number' &&
        typeof args.y === 'number' &&
        (args.kind === 'link' || args.kind === 'text' || args.kind === 'image')
      ) {
        gestures.seedSuperDrag(args.x, args.y, {
          kind: args.kind as SuperDragPayload['kind'],
          text: String(args.text ?? ''),
          url: String(args.url ?? ''),
        })
      }
      return true
    },
    godMode: toggleGodMode,
    toggleGodMode,
    distractionPicker(args) {
      distraction.set(resolveToggle(args, distraction.isActive()))
      window.__mdrReportState?.(reqIdOf(args))
      return distraction.isActive()
    },
    applyPatches(args) {
      applyPatches((args.patches as MdrPatch[]) ?? [])
      return true
    },
    vimHints(args) {
      vim.setHints(args.enabled !== false, Boolean(args.background))
      return true
    },
    smartCopy(args) {
      return smartCopy(Boolean(args.asTsv))
    },
    smartCopyMarkdownLink() {
      return smartCopyMarkdownLink()
    },
    showSelectionMenu() {
      selectionMenu.checkSelection()
      return true
    },
    replayRecentSelection(args) {
      const maxAgeMs = typeof args.maxAgeMs === 'number' && args.maxAgeMs > 0 ? args.maxAgeMs : 10000
      return selectionMenu.replayRecentTranslate(maxAgeMs)
    },
    activateCodeRunner() {
      codeRunner.inspectHovered()
      return true
    },
    activateVideoGestures(args) {
      if (typeof args.clientX === 'number' && typeof args.clientY === 'number') {
        videoGestures.seekAtPoint(args.clientX, args.clientY)
      }
      return true
    },
  })
})()
