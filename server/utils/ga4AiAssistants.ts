export interface Ga4DimensionRow {
  dimension_type: string
  dimension_value: string
  sessions: number
  engaged_sessions: number
  new_users: number
  key_events: number
  avg_session_duration: number | null
  // A SQL rollup may include sessions that had no duration measurement.
  duration_sessions?: number
}

interface Assistant {
  key: string
  name: string
  vendor: string
}

const knownSources = new Map<string, Assistant>()
const assistantAliases: [Assistant, string[]][] = [
  [{ key: 'chatgpt', name: 'ChatGPT', vendor: 'OpenAI' }, ['chatgpt', 'chatgpt.com', 'chat.openai.com', 'openai.com']],
  [{ key: 'gemini', name: 'Google Gemini', vendor: 'Google' }, ['gemini', 'gemini.google.com', 'bard.google.com']],
  [{ key: 'copilot', name: 'Microsoft Copilot', vendor: 'Microsoft' }, ['copilot', 'copilot.com', 'copilot.microsoft.com', 'bing.com/chat']],
  [{ key: 'perplexity', name: 'Perplexity', vendor: 'Perplexity' }, ['perplexity', 'perplexity.ai']],
  [{ key: 'claude', name: 'Claude', vendor: 'Anthropic' }, ['claude', 'claude.ai', 'anthropic.com']],
  [{ key: 'deepseek', name: 'DeepSeek', vendor: 'DeepSeek' }, ['deepseek', 'deepseek.com', 'chat.deepseek.com']],
  [{ key: 'grok', name: 'Grok', vendor: 'xAI' }, ['grok', 'grok.com', 'x.ai']],
  [{ key: 'meta_ai', name: 'Meta AI', vendor: 'Meta' }, ['meta.ai']],
  [{ key: 'poe', name: 'Poe', vendor: 'Quora' }, ['poe.com']],
  [{ key: 'you', name: 'You.com', vendor: 'You.com' }, ['you.com']]
]
for (const [assistant, aliases] of assistantAliases) {
  for (const alias of aliases) knownSources.set(alias, assistant)
}

function identifyAssistant(value: string): Assistant | undefined {
  const normalized = value.trim().toLowerCase()
  const known = knownSources.get(normalized)
  if (known) return known

  // GA4 normally uses a spaced separator. The last slash also handles compact
  // values while preserving path-like sources such as bing.com/chat.
  const separator = normalized.match(/\s+\/\s+/)?.index ?? normalized.lastIndexOf('/')
  if (separator < 0) return undefined

  const source = normalized.slice(0, separator).trim()
  const medium = normalized.slice(normalized.indexOf('/', separator) + 1).trim()
  return knownSources.get(source) ?? (medium === 'ai-assistant'
    ? { key: 'other_ai', name: source || '(not set)', vendor: 'AI Assistant' }
    : undefined)
}

function emptyMetrics() {
  return { sessions: 0, engagedSessions: 0, newUsers: 0, keyEvents: 0, durationTotal: 0, durationSessions: 0 }
}

type Metrics = ReturnType<typeof emptyMetrics>

function addMetrics(metrics: Metrics, row: Ga4DimensionRow) {
  metrics.sessions += row.sessions
  metrics.engagedSessions += row.engaged_sessions
  metrics.newUsers += row.new_users
  metrics.keyEvents += row.key_events
  const durationSessions = row.duration_sessions ?? row.sessions
  if (row.avg_session_duration != null && durationSessions > 0) {
    metrics.durationTotal += row.avg_session_duration * durationSessions
    metrics.durationSessions += durationSessions
  }
}

function percentage(numerator: number, denominator: number) {
  return denominator > 0 ? Number((numerator / denominator * 100).toFixed(2)) : null
}

function describeMetrics(metrics: Metrics) {
  const { sessions, engagedSessions, keyEvents } = metrics
  return { sessions, engagedSessions, engagementRate: percentage(engagedSessions, sessions), keyEvents }
}

function averageDuration({ durationTotal, durationSessions }: Metrics) {
  return durationSessions > 0 ? Number((durationTotal / durationSessions).toFixed(1)) : null
}

function addDimension(groups: Map<string, Metrics>, row: Ga4DimensionRow) {
  const metrics = groups.get(row.dimension_value) ?? emptyMetrics()
  addMetrics(metrics, row)
  groups.set(row.dimension_value, metrics)
}

export function buildGa4ReportDimensions(rows: readonly Ga4DimensionRow[]) {
  const assistantGroups = new Map<string, { assistant: Assistant, metrics: Metrics, sources: Set<string> }>()
  const deviceGroups = new Map<string, Metrics>()
  const landingPageGroups = new Map<string, Metrics>()
  const aiTotals = emptyMetrics()

  for (const row of rows) {
    switch (row.dimension_type) {
      case 'sourceMedium': {
        const assistant = identifyAssistant(row.dimension_value)
        if (!assistant) break
        const group = assistantGroups.get(assistant.key) ?? { assistant, metrics: emptyMetrics(), sources: new Set<string>() }
        // Other tagged sources share one bucket. Pick its label independently of row order.
        if (assistant.name < group.assistant.name) group.assistant = assistant
        group.sources.add(row.dimension_value)
        addMetrics(group.metrics, row)
        addMetrics(aiTotals, row)
        assistantGroups.set(assistant.key, group)
        break
      }
      case 'device':
        addDimension(deviceGroups, row)
        break
      case 'landingPage':
        addDimension(landingPageGroups, row)
        break
    }
  }

  const assistants = Array.from(assistantGroups.values(), ({ assistant, metrics, sources }) => ({
    ...assistant,
    ...describeMetrics(metrics),
    sharePct: percentage(metrics.sessions, aiTotals.sessions),
    avgSessionDuration: averageDuration(metrics),
    newUsers: metrics.newUsers,
    sources: Array.from(sources).sort()
  })).sort((a, b) => b.sessions - a.sessions || b.engagedSessions - a.engagedSessions || a.name.localeCompare(b.name))

  const deviceSessions = Array.from(deviceGroups.values()).reduce((sum, metrics) => sum + metrics.sessions, 0)
  const devices = Array.from(deviceGroups, ([device, metrics]) => ({
    device,
    ...describeMetrics(metrics),
    sharePct: percentage(metrics.sessions, deviceSessions)
  })).sort((a, b) => b.sessions - a.sessions || a.device.localeCompare(b.device))

  const topLandingPages = Array.from(landingPageGroups, ([path, metrics]) => ({
    path,
    ...describeMetrics(metrics),
    avgSessionDuration: averageDuration(metrics)
  })).sort((a, b) => b.sessions - a.sessions || a.path.localeCompare(b.path)).slice(0, 8)

  return {
    aiAssistants: {
      totalSessions: aiTotals.sessions,
      engagedSessions: aiTotals.engagedSessions,
      engagementRate: percentage(aiTotals.engagedSessions, aiTotals.sessions),
      keyEvents: aiTotals.keyEvents,
      assistants
    },
    devices,
    topLandingPages
  }
}
