import { mdrBridge, type GlossaryRecord } from './mdr-bridge'

export type GlossaryScope = 'all' | 'none' | string

export interface GlossaryDomainMeta {
  id: string
  labelZh: string
  labelEn: string
  shortZh: string
  shortEn: string
}

export const BUILTIN_GLOSSARY_DOMAINS: GlossaryDomainMeta[] = [
  { id: 'general', labelZh: '通用词库', labelEn: 'General', shortZh: '通用', shortEn: 'Gen' },
  { id: 'cs', labelZh: 'CS 词库', labelEn: 'CS', shortZh: 'CS', shortEn: 'CS' },
  { id: 'academic', labelZh: '学术词库', labelEn: 'Academic', shortZh: '学术', shortEn: 'Acad' },
  { id: 'finance', labelZh: '金融词库', labelEn: 'Finance', shortZh: '金融', shortEn: 'Fin' },
  { id: 'medical', labelZh: '医学词库', labelEn: 'Medical', shortZh: '医学', shortEn: 'Med' },
]

export const GLOSSARY_PRESETS: Record<string, { term: string; translation: string }[]> = {
  cs: [
    { term: 'race condition', translation: '竞态条件' },
    { term: 'deadlock', translation: '死锁' },
    { term: 'page fault', translation: '缺页中断' },
    { term: 'closure', translation: '闭包' },
    { term: 'invariant', translation: '不变量' },
    { term: 'page table', translation: '页表' },
    { term: 'idempotent', translation: '幂等' },
    { term: 'amortized', translation: '均摊' },
    { term: 'backpropagation', translation: '反向传播' },
    { term: 'write-ahead logging', translation: '预写日志 (WAL)' },
  ],
}

export const GLOSSARY_SCOPE_PREF_KEY = 'mdr.translate.glossaryScope'
const MIGRATED_V2_PREF_KEY = 'mdr.glossary.migratedV2'
const LEGACY_SIDEPANEL_KEY = 'mdr.translate.glossary'
const LEGACY_AI_KEY = 'ai.csGlossary'

const KNOWN_CS_TERMS = new Set(GLOSSARY_PRESETS.cs.map((e) => e.term.toLowerCase()))

export function normalizeGlossaryDomain(raw?: string | null): string {
  const cleaned = (raw ?? '').trim().toLowerCase()
  return cleaned || 'general'
}

export function getGlossaryDomainLabel(
  domain: string,
  L: (zh: string, en: string) => string,
  short = false,
): string {
  const id = normalizeGlossaryDomain(domain)
  const meta = BUILTIN_GLOSSARY_DOMAINS.find((d) => d.id === id)
  if (meta) {
    return short ? L(meta.shortZh, meta.shortEn) : L(meta.labelZh, meta.labelEn)
  }
  return domain.trim() || L('通用词库', 'General')
}

export function getAvailableGlossaryDomains(entries: GlossaryRecord[]): GlossaryDomainMeta[] {
  const known = new Set(BUILTIN_GLOSSARY_DOMAINS.map((d) => d.id))
  const extras: GlossaryDomainMeta[] = []
  for (const e of entries) {
    const id = normalizeGlossaryDomain(e.domain)
    if (!known.has(id)) {
      known.add(id)
      extras.push({ id, labelZh: id, labelEn: id, shortZh: id, shortEn: id })
    }
  }
  return [...BUILTIN_GLOSSARY_DOMAINS, ...extras]
}

export function filterGlossaryByScope(entries: GlossaryRecord[], scope: GlossaryScope): GlossaryRecord[] {
  if (scope === 'none') return []
  if (scope === 'all') return entries
  const target = normalizeGlossaryDomain(scope)
  return entries.filter((e) => normalizeGlossaryDomain(e.domain) === target)
}

export function glossaryEntriesToMap(entries: GlossaryRecord[]): Record<string, string> {
  const map: Record<string, string> = {}
  for (const e of entries) {
    if (e.term && e.translation) {
      map[e.term] = e.translation
    }
  }
  return map
}

function normalizeEntries(raw: GlossaryRecord[]): GlossaryRecord[] {
  const dedup = new Map<string, GlossaryRecord>()
  for (const item of raw) {
    if (!item || typeof item.term !== 'string' || typeof item.translation !== 'string') continue
    const term = item.term.trim()
    const translation = item.translation.trim()
    if (!term || !translation) continue
    dedup.set(term.toLowerCase(), {
      term,
      translation,
      domain: normalizeGlossaryDomain(item.domain),
      updatedAt: item.updatedAt,
    })
  }
  return Array.from(dedup.values()).sort((a, b) => a.term.localeCompare(b.term))
}

let migrationPromise: Promise<void> | null = null

async function ensureLegacyMigration(): Promise<void> {
  if (migrationPromise) return migrationPromise
  migrationPromise = (async () => {
    try {
      const already = await mdrBridge.db.preferences.get<boolean>(MIGRATED_V2_PREF_KEY, false)
      if (already) return

      const [existing, legacySidepanel, legacyAi] = await Promise.all([
        mdrBridge.db.glossary.list().catch(() => [] as GlossaryRecord[]),
        mdrBridge.db.preferences.get<Record<string, string> | null>(LEGACY_SIDEPANEL_KEY, null),
        mdrBridge.db.preferences.get<Array<{ term?: string; translation?: string; domain?: string }> | null>(
          LEGACY_AI_KEY,
          null,
        ),
      ])

      const existingKeys = new Set(existing.map((e) => e.term.toLowerCase()))
      const toInsert: { term: string; translation: string; domain: string }[] = []

      if (Array.isArray(legacyAi)) {
        for (const row of legacyAi) {
          const term = typeof row?.term === 'string' ? row.term.trim() : ''
          const translation = typeof row?.translation === 'string' ? row.translation.trim() : ''
          if (!term || !translation || existingKeys.has(term.toLowerCase())) continue
          existingKeys.add(term.toLowerCase())
          toInsert.push({
            term,
            translation,
            domain: row?.domain ? normalizeGlossaryDomain(row.domain) : 'cs',
          })
        }
      }

      const sidepanelWasExplicitlyEmpty =
        legacySidepanel !== null &&
        typeof legacySidepanel === 'object' &&
        !Array.isArray(legacySidepanel) &&
        Object.keys(legacySidepanel).length === 0

      if (legacySidepanel && typeof legacySidepanel === 'object' && !Array.isArray(legacySidepanel)) {
        for (const [rawTerm, rawTrans] of Object.entries(legacySidepanel)) {
          const term = rawTerm.trim()
          const translation = typeof rawTrans === 'string' ? rawTrans.trim() : ''
          if (!term || !translation || existingKeys.has(term.toLowerCase())) continue
          existingKeys.add(term.toLowerCase())
          toInsert.push({
            term,
            translation,
            domain: KNOWN_CS_TERMS.has(term.toLowerCase()) ? 'cs' : 'general',
          })
        }
      }

      // Only seed default CS preset on a completely fresh profile (never when user cleared terms)
      if (existing.length === 0 && toInsert.length === 0 && !sidepanelWasExplicitlyEmpty && legacyAi === null) {
        for (const preset of GLOSSARY_PRESETS.cs) {
          toInsert.push({ term: preset.term, translation: preset.translation, domain: 'cs' })
        }
      }

      if (toInsert.length > 0) {
        await Promise.all(toInsert.map((entry) => mdrBridge.db.glossary.upsert(entry).catch(() => null)))
      }
      await mdrBridge.db.preferences.set(MIGRATED_V2_PREF_KEY, true).catch(() => {})
    } catch {
      // Allow retry if migration failed transiently
      migrationPromise = null
    }
  })()
  return migrationPromise
}

export async function loadGlossaryEntries(): Promise<GlossaryRecord[]> {
  await ensureLegacyMigration()
  const rows = await mdrBridge.db.glossary.list().catch(() => [] as GlossaryRecord[])
  return normalizeEntries(Array.isArray(rows) ? rows : [])
}

export async function saveGlossaryEntry(
  term: string,
  translation: string,
  domain = 'general',
): Promise<GlossaryRecord> {
  return mdrBridge.db.glossary.upsert({
    term: term.trim(),
    translation: translation.trim(),
    domain: normalizeGlossaryDomain(domain),
  })
}

export async function deleteGlossaryEntry(term: string): Promise<void> {
  await mdrBridge.db.glossary.remove(term)
}

export async function loadPresetGlossaryDomain(domain: string): Promise<number> {
  const id = normalizeGlossaryDomain(domain)
  const preset = GLOSSARY_PRESETS[id]
  if (!preset || preset.length === 0) return 0
  await Promise.all(preset.map((item) => saveGlossaryEntry(item.term, item.translation, id)))
  return preset.length
}
