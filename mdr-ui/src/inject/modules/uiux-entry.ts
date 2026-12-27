import { resolveToggle } from '../bridge'
import {
  A11yAuditor,
  EasingCurveEditor,
  RedlineInspector,
  TabOrderMap,
  extractDesignTokens,
  runEyeDropper,
} from '../uiux-toolbox'

;(() => {
  const redline = new RedlineInspector()
  const a11y = new A11yAuditor()
  const tabOrder = new TabOrderMap()
  const easing = new EasingCurveEditor()

  const reqIdOf = (args: Record<string, unknown>) =>
    typeof args.reqId === 'string' ? args.reqId : undefined

  const toggleRedline = (args: Record<string, unknown>) => {
    redline.set(resolveToggle(args, redline.isActive()))
    window.__mdrReportState?.(reqIdOf(args))
    return redline.isActive()
  }
  const toggleA11y = (args: Record<string, unknown>) => {
    a11y.set(resolveToggle(args, a11y.isActive()))
    window.__mdrReportState?.(reqIdOf(args))
    return a11y.isActive()
  }
  const toggleTabOrder = (args: Record<string, unknown>) => {
    tabOrder.set(resolveToggle(args, tabOrder.isActive()))
    window.__mdrReportState?.(reqIdOf(args))
    return tabOrder.isActive()
  }

  window.__mdrRegisterModule?.('uiux', {
    getState: () => ({
      redline: redline.isActive(),
      a11yAudit: a11y.isActive(),
      tabOrder: tabOrder.isActive(),
      easingEditor: easing.isActive(),
    }),
    eyeDropper: () => runEyeDropper(),
    eyedropper: () => runEyeDropper(),
    extractDesignTokens: (args) => extractDesignTokens(Boolean(args.showDrawer)),
    redline: toggleRedline,
    toggleRedline,
    ruler: toggleRedline,
    a11yAudit: toggleA11y,
    toggleA11yAudit: toggleA11y,
    a11y: toggleA11y,
    tabOrder: toggleTabOrder,
    toggleTabOrder,
    focusOrder: toggleTabOrder,
    easingEditor(args) {
      easing.set(
        resolveToggle(args, easing.isActive()),
        Array.isArray(args.bezier) ? (args.bezier as [number, number, number, number]) : undefined,
      )
      window.__mdrReportState?.(reqIdOf(args))
      return easing.isActive()
    },
  })
})()
