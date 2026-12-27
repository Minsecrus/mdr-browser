import { resolveToggle } from '../bridge'
import { BilingualTranslator, FocusRulerController, ReaderViewController, extractArticle } from '../reading'
import type { MdrAgentConfig } from '../types'

;(() => {
  const reader = new ReaderViewController()
  const focusRuler = new FocusRulerController()
  const bilingual = new BilingualTranslator()

  const initCfg = window.__mdrConfig
  if (initCfg) {
    reader.setFonts({ monoFont: initCfg.monoFont, fontLigatures: initCfg.fontLigatures })
  }

  const reqIdOf = (args: Record<string, unknown>) =>
    typeof args.reqId === 'string' ? args.reqId : undefined

  window.__mdrRegisterModule?.('reading', {
    getState: () => ({
      translateBilingual: bilingual.isActive(),
      readerView: reader.isActive(),
      focusRuler: focusRuler.isActive(),
    }),
    configure(patch) {
      const p = patch as Partial<MdrAgentConfig>
      if (p.monoFont !== undefined || p.fontLigatures !== undefined) {
        reader.setFonts({ monoFont: p.monoFont, fontLigatures: p.fontLigatures })
      }
      if (p.autoReader) {
        reader.toggle(true)
        window.__mdrReportState?.()
      }
    },
    readerView(args) {
      reader.toggle(resolveToggle(args, reader.isActive()))
      window.__mdrReportState?.(reqIdOf(args))
      return reader.isActive()
    },
    toggleReaderView(args) {
      reader.toggle(resolveToggle(args, reader.isActive()))
      window.__mdrReportState?.(reqIdOf(args))
      return reader.isActive()
    },
    focusRuler(args) {
      focusRuler.toggle(resolveToggle(args, focusRuler.isActive()))
      window.__mdrReportState?.(reqIdOf(args))
      return focusRuler.isActive()
    },
    toggleFocusRuler(args) {
      focusRuler.toggle(resolveToggle(args, focusRuler.isActive()))
      window.__mdrReportState?.(reqIdOf(args))
      return focusRuler.isActive()
    },
    translateBilingual(args) {
      bilingual.toggle(resolveToggle(args, bilingual.isActive()), {
        targetLang: typeof args.targetLang === 'string' ? args.targetLang : undefined,
        glossary: (args.glossary as Record<string, string>) || undefined,
      })
      window.__mdrReportState?.(reqIdOf(args))
      return bilingual.isActive()
    },
    applyTranslations(args) {
      bilingual.applyTranslations(
        (args.items as { id: string; text: string }[]) ?? [],
        typeof args.session === 'number' ? args.session : undefined,
      )
      return true
    },
    extractArticle() {
      return extractArticle()
    },
  })
})()
