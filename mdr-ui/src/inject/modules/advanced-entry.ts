import {
  AssetExtractorDrawer,
  DomPhysicsDestruction,
  TearOffDomController,
  saveSingleFileOffline,
} from '../advanced-tools'
import { resolveToggle } from '../bridge'
import { CaptureAreaPicker, type PickerIntent } from '../capture-picker'

;(() => {
  const tearOff = new TearOffDomController()
  const assetExtractor = new AssetExtractorDrawer()
  const physics = new DomPhysicsDestruction()
  const areaPicker = new CaptureAreaPicker()

  const reqIdOf = (args: Record<string, unknown>) =>
    typeof args.reqId === 'string' ? args.reqId : undefined

  window.__mdrRegisterModule?.('advanced', {
    getState: () => ({
      tearOffPicker: tearOff.isPickerActive(),
      physicsDestruction: physics.isActive(),
    }),
    captureAreaPicker(args) {
      const enabled = args.enabled !== false
      const intent =
        args.intent === 'record' || args.intent === 'timelapse'
          ? (args.intent as PickerIntent)
          : 'screenshot'
      const tool =
        args.tool === 'lasso' || args.tool === 'element' ? args.tool : 'rect'
      return areaPicker.open({ enabled, intent, tool })
    },
    tearOffPicker(args) {
      tearOff.picker(resolveToggle(args, tearOff.isPickerActive()))
      window.__mdrReportState?.(reqIdOf(args))
      return tearOff.isPickerActive()
    },
    tearOffElement(args) {
      return tearOff.tearOffSelector(typeof args.selector === 'string' ? args.selector : undefined)
    },
    saveSingleFile() {
      return saveSingleFileOffline()
    },
    assetExtractor(args) {
      assetExtractor.set(args.enabled !== false)
      return true
    },
    physicsDestruction(args) {
      physics.toggle(resolveToggle(args, physics.isActive()))
      window.__mdrReportState?.(reqIdOf(args))
      return physics.isActive()
    },
  })
})()
