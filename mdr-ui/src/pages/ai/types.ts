import type { AiProviderConfig, AiRoutingConfig } from '@shared/index'

export type ProviderKind = AiProviderConfig['kind']
export type TaskKey = keyof Omit<AiRoutingConfig, 'fallback'>

export interface ProviderPreset {
  kind: ProviderKind
  label: string
  defaultName: string
  defaultBaseUrl: string
  defaultModel: string
  requiresKey: boolean
  suggestedModels: string[]
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    kind: 'openai',
    label: 'OpenAI',
    defaultName: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    requiresKey: true,
    suggestedModels: ['gpt-4o-mini', 'gpt-4o', 'o3-mini', 'gpt-4.1-mini'],
  },
  {
    kind: 'anthropic',
    label: 'Anthropic',
    defaultName: 'Claude',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-3-7-sonnet-latest',
    requiresKey: true,
    suggestedModels: ['claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
  },
  {
    kind: 'gemini',
    label: 'Gemini',
    defaultName: 'Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    requiresKey: true,
    suggestedModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
  },
  {
    kind: 'deepseek',
    label: 'DeepSeek',
    defaultName: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    requiresKey: true,
    suggestedModels: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    kind: 'ollama',
    label: 'Ollama',
    defaultName: 'Local Ollama',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    requiresKey: false,
    suggestedModels: ['qwen2.5:7b', 'deepseek-r1:8b', 'llama3.2:latest'],
  },
  {
    kind: 'custom',
    label: 'Custom',
    defaultName: 'Custom Endpoint',
    defaultBaseUrl: 'https://api.example.com/v1',
    defaultModel: 'model-id',
    requiresKey: true,
    suggestedModels: [],
  },
]

export const TASK_META: { key: TaskKey; labelZh: string; labelEn: string }[] = [
  { key: 'translate', labelZh: '双语翻译', labelEn: 'Translate' },
  { key: 'reasoning', labelZh: '深度推理', labelEn: 'Reasoning' },
  { key: 'summary', labelZh: '文章总结', labelEn: 'Summary' },
  { key: 'cards', labelZh: '知识制卡', labelEn: 'Flashcards' },
]

export type { GlossaryRecord as GlossaryEntry } from '@shared/index'

export interface AiChunkEvent {
  streamId?: string
  delta?: string
  done?: boolean
  error?: string
  promptTokens?: number
  completionTokens?: number
}

export interface TestResult {
  status: 'testing' | 'ok' | 'fail'
  latencyMs?: number
  message?: string
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function formatCompactNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(n)
}
